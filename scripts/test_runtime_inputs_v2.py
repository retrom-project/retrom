"""The complete distribution snapshot drives tool preparation and shared Provider installation."""
import contextlib
import copy
import functools
import hashlib
import http.server
import io
import json
import multiprocessing
import os
from pathlib import Path
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

import runtime_inputs
from runtime_input_manifest import REPOSITORY, artifact_records, validate_manifest
from runtime_input_transport import artifact, transport_base
from runtime_provider_cache_import import import_provider_cache
from runtime_provider_sync import retrom_binary
from pfb.docker import import_provider_base
from pfb.errors import PFBError
from runtime_providers import check_active_providers, verify_provider_upgrade
from test_runtime_providers import fixture_bundle, media_type


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def tar_bytes(files, prefix=""):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as stream:
        for path, data in sorted(files.items()):
            entry = tarfile.TarInfo(prefix + path)
            entry.size, entry.mode, entry.mtime = len(data), 0o644, 0
            stream.addfile(entry, io.BytesIO(data))
    return buffer.getvalue()


def distribution_fixture(root, *, version="1.0.0", changed_core=False, formal=True):
    archives = root / "artifacts"
    archives.mkdir(parents=True)
    source = "c" * 64
    artifacts, providers = [], []
    for provider_id in ("emulatorjs", "retrom-runtime"):
        changed = changed_core and provider_id == "emulatorjs"
        core = (provider_id + ("-changed" if changed else "-original")).encode()
        files, record = fixture_bundle(provider_id=provider_id, version=version, runtime_source=source, core=core)
        files["integrity.json"] = encoded({"schemaVersion": 1, "files": [
            {"path": path, "sizeBytes": len(data), "sha256": digest(data), "mediaType": media_type(path)}
            for path, data in sorted(files.items()) if path != "integrity.json"]})
        record.update(bundleSha256=digest(files["integrity.json"]), fileCount=len(files),
                      unpackedSizeBytes=sum(map(len, files.values())), moduleSha256=digest(files["client.mjs"]))
        core_id, own_id = provider_id + "-core", provider_id + "-own"
        artifact_core = {"id": core_id, "source": {"kind": "github-release", "repository": "https://github.com/retrom-project/fixture-core",
            "tag": "retrom-core-1-r2" if changed else "retrom-core-1-r1", "commit": ("f" if changed else "e") * 40,
            "asset": provider_id + ".wasm"}, "format": "raw", "sizeBytes": len(core), "sha256": digest(core)}
        own = tar_bytes({path: data for path, data in files.items() if path != "assets/core.wasm"})
        artifact_own = {"id": own_id, "source": {"kind": "runtime", "asset": f"{provider_id}-own-{version}.tar.gz"},
                        "format": "tar.gz", "sizeBytes": len(own), "sha256": digest(own)}
        artifacts.extend((artifact_core, artifact_own))
        for item, data in ((artifact_core, core), (artifact_own, own)):
            (archives / item["sha256"]).write_bytes(data)
        record["files"] = [{"path": path, "sizeBytes": len(data), "sha256": digest(data), "mediaType": media_type(path),
                            "artifactId": core_id if path == "assets/core.wasm" else own_id,
                            "member": None if path == "assets/core.wasm" else path} for path, data in sorted(files.items())]
        providers.append(record)
    tool = tar_bytes({"host-tool.json": encoded({"schemaVersion": 1, "version": version, "sourceTreeSha256": source}),
        "package.json": b'{"dependencies":{"fixture":"1.0.0"}}', "node_modules/fixture/index.js": b"export{}",
        "dist/runtime/index.js": b"export{}", "scripts/runtime-cli.mjs": b"console.log('{}')"}, "package/")
    tool_record = {"id": "host-tool", "source": {"kind": "runtime", "asset": f"retrom-runtime-host-tool-{version}.tar.gz"},
                   "format": "tar.gz", "sizeBytes": len(tool), "sha256": digest(tool)}
    artifacts.append(tool_record)
    (archives / tool_record["sha256"]).write_bytes(tool)
    manifest = {"schemaVersion": 2, "repository": REPOSITORY, "sourceTreeSha256": source,
                "release": {"repository": REPOSITORY, "tag": "v" + version, "commit": "a" * 40} if formal else None,
                "tool": {"artifactId": "host-tool"}, "artifacts": artifacts, "providers": providers}
    pin = root / "runtime-inputs.json"
    pin.write_bytes(encoded(manifest))
    return pin, archives, manifest


@contextlib.contextmanager
def counted_server(root):
    requests = []

    class Handler(http.server.SimpleHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 - http.server API
            requests.append(self.path)
            super().do_GET()

        def log_message(self, *_args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(root)))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", requests
    finally:
        server.shutdown()
        server.server_close()
        thread.join(5)


def prepare_process(pin, output, shared, source, barrier):
    barrier.wait(timeout=10)
    runtime_inputs.prepare(Path(pin), Path(output), Path(shared), base_url=source)


class DistributionInputsTests(unittest.TestCase):
    def test_complete_snapshot_rejects_changed_identity_paths_owners_and_unused_sources(self):
        with tempfile.TemporaryDirectory() as directory:
            _, _, manifest = distribution_fixture(Path(directory))
            self.assertIs(validate_manifest(manifest), manifest)
            mutations = []
            for key, value in (("path", "../escape"), ("sha256", "0" * 64), ("artifactId", "unknown"), ("member", "bad")):
                changed = copy.deepcopy(manifest)
                changed["providers"][0]["files"][0][key] = value
                mutations.append(changed)
            changed = copy.deepcopy(manifest)
            changed["artifacts"].append({**changed["artifacts"][0], "id": "unused"})
            mutations.append(changed)
            changed = copy.deepcopy(manifest)
            changed["providers"][0]["files"][-1]["artifactId"] = "retrom-runtime-own"
            mutations.append(changed)
            for changed in mutations:
                with self.subTest(changed=changed), self.assertRaises(ValueError):
                    validate_manifest(changed)

    def test_tool_only_preparation_has_no_provider_install_or_core_download(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pin, archives, manifest = distribution_fixture(root, formal=False)
            with patch("runtime_inputs.sync_providers", side_effect=AssertionError("image preparation must not install cores")):
                prepared = runtime_inputs.prepare_tool(pin, root / "output", root / "cache", archive_root=archives)
                runtime_inputs.verify_prepared_tool(prepared, manifest)
                self.assertFalse((prepared / "providers").exists())
                self.assertEqual(len(list((root / "cache/runtime-inputs").glob("*/*.tar.gz"))), 1)
                offline = Mock(side_effect=AssertionError("already prepared"))
                self.assertEqual(runtime_inputs.prepare_tool(pin, root / "output", root / "cache", fetch=offline), prepared)
                offline.assert_not_called()

    def test_transport_derives_official_tool_url_and_uses_sha_for_explicit_mirror(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _, archives, manifest = distribution_fixture(root)
            record = artifact_records(manifest)[0]
            data = (archives / record["sha256"]).read_bytes()
            fetch = Mock(return_value=data)
            self.assertEqual(transport_base(manifest, ""), "")
            artifact(record, root / "official", None, "", fetch)
            self.assertEqual(fetch.call_args.args[0], REPOSITORY + "/releases/download/v1.0.0/retrom-runtime-host-tool-1.0.0.tar.gz")
            artifact(record, root / "mirror", None, "https://mirror.example/pool", fetch)
            self.assertEqual(fetch.call_args.args[0], "https://mirror.example/pool/" + record["sha256"])

    def test_cold_warm_and_updated_snapshot_only_downloads_the_changed_core(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first, _, manifest = distribution_fixture(root / "one")
            newer, _, updated = distribution_fixture(root / "two", version="1.1.0", changed_core=True)
            with counted_server(root) as (base, requests):
                prepared = runtime_inputs.prepare(first, root / "output", root / "shared", base_url=base + "/one/artifacts")
                cold = list(requests)
                self.assertEqual(len(cold), 5)
                self.assertEqual(runtime_inputs.prepare(first, root / "output", root / "shared", base_url=base + "/one/artifacts"), prepared)
                peer = runtime_inputs.prepare(first, root / "another", root / "shared", base_url=base + "/one/artifacts")
                self.assertEqual(requests, cold)
                next_prepared = runtime_inputs.prepare(newer, root / "output", root / "shared", base_url=base + "/two/artifacts")
                runtime_inputs.verify_prepared(next_prepared, updated)
                self.assertEqual(len(requests) - len(cold), 4)  # Tool, own packages and one changed core.
                old_cores = {artifact["sha256"] for artifact in manifest["artifacts"] if artifact["format"] == "raw"}
                self.assertFalse(old_cores & {Path(path).name for path in requests[len(cold):]})
                old_core = next(item for item in manifest["artifacts"] if item["id"] == "emulatorjs-core")["sha256"]
                cache = root / "shared/artifacts"
                self.assertFalse(prepared.exists(), "only this consumer's retired prepared snapshot is removed")
                self.assertTrue((cache / old_core).is_dir(), "the peer consumer still uses this core")
                runtime_inputs.prepare(newer, root / "another", root / "shared", base_url=base + "/two/artifacts")
                self.assertFalse(peer.exists())
                self.assertFalse((cache / old_core).exists(), "the last old reference has retired")

    def test_real_tool_mirror_fetches_once_across_manifests_with_the_same_tool(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first, archives, old = distribution_fixture(root / "one", formal=False)
            next_pin, next_archives, newer = distribution_fixture(root / "two", changed_core=True, formal=False)
            tool = next(item for item in old["artifacts"] if item["id"] == "host-tool")
            newer["artifacts"] = [tool if item["id"] == "host-tool" else item for item in newer["artifacts"]]
            next_pin.write_bytes(encoded(newer))
            (next_archives / tool["sha256"]).write_bytes((archives / tool["sha256"]).read_bytes())
            with counted_server(root) as (base, requests), patch("runtime_inputs.sync_providers", side_effect=AssertionError("no Go for image tools")):
                prepared = runtime_inputs.prepare_tool(first, root / "output", root / "shared", base_url=base + "/one/artifacts")
                self.assertEqual(requests, ["/one/artifacts/" + tool["sha256"]])
                self.assertEqual(runtime_inputs.prepare_tool(first, root / "output", root / "shared", base_url=base + "/one/artifacts"), prepared)
                other = runtime_inputs.prepare_tool(next_pin, root / "output", root / "shared", base_url=base + "/two/artifacts")
                self.assertNotEqual(other, prepared)
                runtime_inputs.verify_prepared_tool(other, newer)
                self.assertEqual(len(requests), 1)

    def test_failed_update_preserves_current_snapshot_and_its_core(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first, archives, manifest = distribution_fixture(root / "one", formal=False)
            next_pin, next_archives, newer = distribution_fixture(root / "two", version="1.1.0", changed_core=True, formal=False)
            prepared = runtime_inputs.prepare(first, root / "output", root / "shared", archive_root=archives)
            marker = (root / "output/.current-prepared.json").read_bytes()
            old = next(item for item in manifest["artifacts"] if item["id"] == "emulatorjs-core")["sha256"]
            changed = next(item for item in newer["artifacts"] if item["id"] == "emulatorjs-core")["sha256"]
            (next_archives / changed).write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                runtime_inputs.prepare(next_pin, root / "output", root / "shared", archive_root=next_archives)
            self.assertEqual((root / "output/.current-prepared.json").read_bytes(), marker)
            runtime_inputs.verify_prepared(prepared, manifest)
            self.assertTrue((root / "shared/artifacts" / old / "archive").is_file())

    def test_pfb_import_preserves_other_bases_and_cleans_after_the_last_old_core_reference(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first, archives, manifest = distribution_fixture(root / "one", formal=False)
            next_pin, next_archives, _ = distribution_fixture(root / "two", version="1.1.0", changed_core=True, formal=False)
            shared = root / "shared"
            prepared = runtime_inputs.prepare(first, root / "output", shared, archive_root=archives)
            old = next(item for item in manifest["artifacts"] if item["id"] == "emulatorjs-core")["sha256"]
            bases = [root / "pfb", root / "peer-pfb"]
            validate = lambda active, installed: check_active_providers(active, installed, "candidate")
            upgrade = lambda current, incoming: verify_provider_upgrade(current, incoming, [])
            for base in bases:
                base.mkdir()
                import_provider_base(base, prepared / "providers", validate, upgrade, cache_root=shared)
            newer = runtime_inputs.prepare(next_pin, root / "output", shared, archive_root=next_archives)
            self.assertFalse(prepared.exists())
            self.assertTrue((shared / "artifacts" / old).exists(), "both PFB bases still use the retired prepared core")
            before = (bases[0] / ".pfb/workspace/providers/active.json").read_bytes()
            with self.assertRaises(PFBError):
                import_provider_base(bases[0], newer / "providers", validate,
                                     lambda *_args: (_ for _ in ()).throw(ValueError("refuse")), cache_root=shared)
            self.assertEqual((bases[0] / ".pfb/workspace/providers/active.json").read_bytes(), before)
            import_provider_base(bases[0], newer / "providers", validate, upgrade, cache_root=shared)
            self.assertTrue((shared / "artifacts" / old).exists(), "peer PFB is still active on the old core")
            for provider in manifest["providers"]:
                self.assertFalse((bases[0] / ".pfb/workspace/providers/installed" / provider["providerId"] / provider["bundleSha256"]).exists())
            import_provider_base(bases[1], newer / "providers", validate, upgrade, cache_root=shared)
            self.assertFalse((shared / "artifacts" / old).exists())

    def test_indexed_cache_import_seeds_an_offline_consumer_without_touching_the_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pin, archives, manifest = distribution_fixture(root / "source", formal=False)
            prepared = runtime_inputs.prepare(pin, root / "output", root / "original-cache", archive_root=archives)
            before = {path.relative_to(prepared): path.read_bytes() for path in prepared.rglob("*") if path.is_file()}
            first = import_provider_cache(prepared, root / "shared")
            self.assertGreater(first["artifacts"], 0)
            self.assertEqual(import_provider_cache(prepared, root / "shared")["artifacts"], 0)
            offline = Mock(side_effect=AssertionError("must use imported cache"))
            copied = runtime_inputs.prepare(pin, root / "offline", root / "shared", fetch=offline)
            runtime_inputs.verify_prepared(copied, manifest)
            offline.assert_not_called()
            for relative, data in before.items():
                self.assertEqual((prepared / relative).read_bytes(), data)

    def test_two_v2_consumers_concurrently_fetch_each_artifact_only_once(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pin, _, manifest = distribution_fixture(root / "source", formal=False)
            context = multiprocessing.get_context("spawn")
            barrier = context.Barrier(2)
            binary = retrom_binary()
            with counted_server(root) as (base, requests), patch.dict(os.environ, {"RETROM_BINARY": binary}):
                processes = [context.Process(target=prepare_process, args=(str(pin), str(root / consumer),
                    str(root / "shared"), base + "/source/artifacts", barrier)) for consumer in ("one", "two")]
                try:
                    for process in processes:
                        process.start()
                    for process in processes:
                        process.join(30)
                        self.assertEqual(process.exitcode, 0)
                finally:
                    for process in processes:
                        if process.is_alive():
                            process.terminate()
                            process.join(5)
                self.assertEqual(len(requests), 5)
                self.assertEqual(len(set(requests)), 5)
            for consumer in ("one", "two"):
                prepared = next(path for path in (root / consumer).iterdir() if path.is_dir())
                runtime_inputs.verify_prepared(prepared, manifest)

    def test_concurrent_pfb_import_rereads_current_after_a_higher_version_commits(self):
        with tempfile.TemporaryDirectory() as directory:
            root, prepared = Path(directory), {}
            shared = root / "shared"
            for version in ("1.0.0", "1.1.0", "1.2.0"):
                pin, archives, _ = distribution_fixture(root / version, version=version, formal=False)
                prepared[version] = runtime_inputs.prepare(pin, root / ("output-" + version), shared, archive_root=archives)
            base = root / "pfb"
            base.mkdir()
            validate = lambda active, installed: check_active_providers(active, installed, "candidate")
            import_provider_base(base, prepared["1.0.0"] / "providers", validate,
                                 lambda current, incoming: verify_provider_upgrade(current, incoming, []), cache_root=shared)
            high_check, release_high, high_done, low_check = (threading.Event() for _ in range(4))
            errors, seen = {}, {}

            def upgrade_high(current, incoming):
                high_check.set()
                self.assertTrue(release_high.wait(5))
                verify_provider_upgrade(current, incoming, [])

            def upgrade_low(current, incoming):
                seen["lowCurrent"] = current["providers"][0]["providerVersion"]
                low_check.set()
                self.assertTrue(high_done.wait(5))
                verify_provider_upgrade(current, incoming, [])

            def run(name, version, upgrade):
                try:
                    import_provider_base(base, prepared[version] / "providers", validate, upgrade, cache_root=shared)
                except Exception as error:  # Preserve worker exceptions for assertions in the main thread.
                    errors[name] = error
                finally:
                    if name == "high":
                        high_done.set()

            high = threading.Thread(target=run, args=("high", "1.2.0", upgrade_high))
            low = threading.Thread(target=run, args=("low", "1.1.0", upgrade_low))
            high.start()
            self.assertTrue(high_check.wait(5))
            low.start()
            low_check.wait(0.2)
            release_high.set()
            high.join(10)
            low.join(10)
            self.assertFalse(high.is_alive() or low.is_alive())
            self.assertNotIn("high", errors)
            self.assertIsInstance(errors.get("low"), PFBError)
            self.assertEqual(seen["lowCurrent"], "1.2.0")
            current = validate(base / ".pfb/workspace/providers/active.json", base / ".pfb/workspace/providers/installed")
            self.assertEqual(current["providers"][0]["providerVersion"], "1.2.0")


if __name__ == "__main__":
    unittest.main()
