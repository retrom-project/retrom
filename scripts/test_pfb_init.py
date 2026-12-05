"""PFB core extension keeps the established runtime and data identity."""

import argparse
import contextlib
import copy
import io
import json
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from scripts.pfb import cli, spec as pfb_spec
from scripts.pfb.errors import PFBError


class PFBInitTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.spec = {
            "schemaVersion": 1, "name": "fixture", "id": "fixture-000000000000",
            "hostMode": "LOCALHOST_SHARED_GATEWAY_V1",
            "retrom": {"root": "/fixture/retrom", "branch": "feat/fixture"},
            "runtime": {"root": "/fixture/runtime", "branch": "feat/fixture", "mode": "branch"},
            "cores": [{"id": "easyrpg", "root": "/fixture/Player", "branch": "fix/fixture", "mode": "branch"}],
        }
        (self.root / ".pfb/workspace/data").mkdir(parents=True)
        (self.root / ".pfb/spec.json").write_text(json.dumps(self.spec), encoding="utf-8")
        (self.root / ".pfb/workspace/data/sentinel").write_text("keep", encoding="utf-8")
        self.args = argparse.Namespace(pfb="fixture", runtime_root=None, core_roots=None)

    def invoke(self, requested, running):
        with mock.patch.object(cli, "create_spec", return_value=requested), \
             mock.patch.object(cli, "app_container_running", return_value=running), \
             mock.patch.object(cli, "locked_registry", return_value=contextlib.nullcontext(({}, self.root / "registry"))), \
             mock.patch.object(cli, "register_spec"), mock.patch.object(cli, "save_registry"), \
             contextlib.redirect_stdout(io.StringIO()):
            return cli.command_init(self.root, self.args)

    def test_adds_an_explicit_core_only_when_stopped_without_touching_data(self):
        requested = copy.deepcopy(self.spec)
        requested["cores"].append({"id": "mkxp", "root": "/fixture/mkxp", "branch": "fix/fixture", "mode": "branch"})
        self.assertEqual(self.invoke(requested, False), 0)
        self.assertEqual(json.loads((self.root / ".pfb/spec.json").read_text()), requested)
        self.assertEqual((self.root / ".pfb/workspace/data/sentinel").read_text(), "keep")

    def test_rejects_running_extension_or_changes_to_existing_source_identity(self):
        candidates = []
        for field in ("retrom", "runtime"):
            value = copy.deepcopy(self.spec)
            value[field]["branch"] = "feat/other"
            candidates.append(value)
        value = copy.deepcopy(self.spec)
        value["cores"] = []
        candidates.append(value)
        value = copy.deepcopy(self.spec)
        value["cores"][0]["root"] = "/elsewhere/Player"
        candidates.append(value)
        for requested in candidates:
            with self.subTest(requested=requested), self.assertRaises(PFBError):
                self.invoke(requested, False)
        requested = copy.deepcopy(self.spec)
        requested["cores"].append({"id": "mkxp", "root": "/fixture/mkxp", "branch": "fix/fixture", "mode": "branch"})
        with self.assertRaises(PFBError):
            self.invoke(requested, True)
        self.assertEqual(json.loads((self.root / ".pfb/spec.json").read_text()), self.spec)


class PFBMultiCoreBuildTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)

    def _init_repo(self, name: str, branch: str) -> Path:
        repo = self.base / name
        repo.mkdir(parents=True)
        for cmd in (
            ["init", "-b", branch],
            ["config", "user.email", "test@example.invalid"],
            ["config", "user.name", "PFB Test"],
        ):
            subprocess.run(["git", "-C", str(repo), *cmd], check=True, capture_output=True)
        (repo / "README.md").write_text(f"{name}\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(repo), "commit", "-m", "initial"], check=True, capture_output=True)
        return repo

    def _write_builder(self, repo: Path, reported_core_id: str, marker: str) -> None:
        wrapper = repo / ".github/rpg-runtime/build-candidate.sh"
        wrapper.parent.mkdir(parents=True, exist_ok=True)
        wrapper.write_text(
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            "out=\"$1\"\n"
            f"printf '{{\"coreId\":\"{reported_core_id}\"}}\\n' > \"$out/retrom-core-candidate.json\"\n"
            f"printf '{marker}\\n' > \"$out/marker.txt\"\n",
            encoding="utf-8",
        )
        wrapper.chmod(wrapper.stat().st_mode | stat.S_IXUSR)

    def test_multi_core_init_and_isolated_core_builds(self):
        retrom = self._init_repo("retrom", "codex/love-v2")
        runtime = self._init_repo("retrom-runtime", "feat/love-dual-engine")
        love = self._init_repo("retrom-core/love", "feat/love11-pc-compat")
        love12 = self._init_repo("retrom-core/love12", "feat/love12")
        self._write_builder(love, "love", "love-11.5")
        self._write_builder(love12, "love12", "love-12.0")

        # Pass cores unsorted to confirm canonical sorting in spec.json.
        core_roots = json.dumps({"love12": str(love12), "love": str(love)})
        created = pfb_spec.create_spec("lovejs", retrom, runtime, core_roots)
        self.assertEqual([item["id"] for item in created["cores"]], ["love", "love12"])

        with mock.patch.object(cli, "_named_spec", return_value=created), \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.command_core_build(retrom, argparse.Namespace(pfb="lovejs", core="love")), 0)
            self.assertEqual(cli.command_core_build(retrom, argparse.Namespace(pfb="lovejs", core="love12")), 0)

        love_out = retrom / ".pfb/workspace/core-builds/love/current"
        love12_out = retrom / ".pfb/workspace/core-builds/love12/current"
        self.assertEqual(json.loads((love_out / "retrom-core-candidate.json").read_text())["coreId"], "love")
        self.assertEqual((love_out / "marker.txt").read_text().strip(), "love-11.5")
        self.assertEqual(json.loads((love12_out / "retrom-core-candidate.json").read_text())["coreId"], "love12")
        self.assertEqual((love12_out / "marker.txt").read_text().strip(), "love-12.0")

        # A mismatched coreId must fail closed and keep the prior build intact.
        self._write_builder(love12, "love", "wrong-core")
        with mock.patch.object(cli, "_named_spec", return_value=created), \
             self.assertRaisesRegex(PFBError, "PFB_CORE_CANDIDATE_INTERFACE_MISSING"):
            cli.command_core_build(retrom, argparse.Namespace(pfb="lovejs", core="love12"))
        self.assertEqual((love12_out / "marker.txt").read_text().strip(), "love-12.0")


if __name__ == "__main__":
    unittest.main()
