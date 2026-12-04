"""Compact references use core-owned JSON and the same Go installer as production."""
import copy
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch

import runtime_inputs
from runtime_input_manifest import artifact_records, provider_cache, validate_manifest
from runtime_input_transport import transport_base
from runtime_provider_cache_import import import_provider_cache
from test_runtime_inputs_v2 import counted_server, digest, distribution_fixture, encoded, tar_bytes
from test_runtime_providers import media_type


def compact_fixture(root, **options):
    pin, archives, value = distribution_fixture(root, **options)
    artifacts = {entry["id"]: entry for entry in value.pop("artifacts")}
    value["tool"] = artifacts[value["tool"]["artifactId"]]
    value["schemaVersion"], value["components"] = 3, []
    for provider in value["providers"]:
        core = artifacts[provider["providerId"] + "-core"]
        source = core["source"]
        metadata = {"schemaVersion": 1, "repository": source["repository"], "tag": source["tag"], "commit": source["commit"],
                    "assets": [{"filename": source["asset"], "sizeBytes": core["sizeBytes"], "observedSha256": core["sha256"]}]}
        raw = encoded(metadata)
        descriptor = {"source": {**source, "asset": provider["providerId"] + "-release.json"},
                      "format": "retrom-release-assets-v1", "sizeBytes": len(raw), "sha256": digest(raw)}
        value["components"].append({"id": core["id"], "version": source["tag"], "descriptor": descriptor})
        (archives / descriptor["sha256"]).write_bytes(raw)
        own = artifacts[provider["providerId"] + "-own"]
        with tarfile.open(fileobj=io.BytesIO((archives / own["sha256"]).read_bytes()), mode="r:gz") as archive:
            files = {item.name: archive.extractfile(item).read() for item in archive.getmembers()}
        files["component-profiles.json"] = encoded({"schemaVersion": 1, "providerId": provider["providerId"], "components": [
            {"id": core["id"], "assets": [{"asset": source["asset"], "format": "raw", "path": "assets/core.wasm"}]}]})
        final_files = {**files, "assets/core.wasm": (archives / core["sha256"]).read_bytes()}
        files["integrity.json"] = encoded({"schemaVersion": 1, "files": [
            {"path": path, "sizeBytes": len(data), "sha256": digest(data), "mediaType": media_type(path)}
            for path, data in sorted(final_files.items()) if path != "integrity.json"]})
        raw = tar_bytes(files)
        own.update(sha256=digest(raw), sizeBytes=len(raw))
        (archives / own["sha256"]).write_bytes(raw)
        provider.pop("files")
        provider.update(package=own, components=[core["id"]], bundleSha256=digest(files["integrity.json"]),
                        fileCount=len(files) + 1, unpackedSizeBytes=sum(map(len, files.values())) + core["sizeBytes"])
    pin.write_bytes(encoded(value))
    return pin, archives, value


class CompactInputsTests(unittest.TestCase):
    def test_root_is_compact_and_rejects_expanded_or_floating_component_fields(self):
        with tempfile.TemporaryDirectory() as directory:
            _, _, manifest = compact_fixture(Path(directory))
            self.assertIs(validate_manifest(manifest), manifest)
            self.assertNotIn("artifacts", manifest)
            self.assertTrue(all("files" not in provider for provider in manifest["providers"]))
            mutations = []
            changed = copy.deepcopy(manifest)
            changed["providers"][0]["files"] = []
            mutations.append(changed)
            for key, value in (("version", "latest"), ("id", "missing")):
                changed = copy.deepcopy(manifest)
                changed["components"][0][key] = value
                mutations.append(changed)
            changed = copy.deepcopy(manifest)
            changed["components"][0]["descriptor"]["source"]["tag"] = "latest"
            mutations.append(changed)
            for changed in mutations:
                with self.subTest(changed=changed), self.assertRaises(ValueError):
                    validate_manifest(changed)

    def test_image_tool_preparation_never_fetches_core_descriptors(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pin, archives, manifest = compact_fixture(root, formal=False)
            tool = artifact_records(manifest)[0]
            fetch = Mock(return_value=(archives / tool["sha256"]).read_bytes())
            with patch("runtime_inputs.sync_providers", side_effect=AssertionError("no Provider preparation in image")):
                prepared = runtime_inputs.prepare_tool(pin, root / "output", root / "shared", base_url="https://mirror.example", fetch=fetch)
                runtime_inputs.verify_prepared_tool(prepared, manifest)
            self.assertEqual(fetch.call_count, 1)
            self.assertEqual(fetch.call_args.args[0], "https://mirror.example/" + tool["sha256"])
            self.assertFalse((prepared / "providers").exists())
            self.assertEqual(transport_base(manifest, ""), "")
            self.assertEqual(provider_cache(root / "shared", manifest), root / "shared/artifacts")

    def test_cold_warm_peer_incremental_and_last_reference_gc(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first, _, original = compact_fixture(root / "one")
            second, _, updated = compact_fixture(root / "two", version="1.1.0", changed_core=True)
            with counted_server(root) as (base, requests):
                prepared = runtime_inputs.prepare(first, root / "output", root / "cache", base_url=base + "/one/artifacts")
                runtime_inputs.verify_prepared(prepared, original)
                self.assertEqual(len(requests), 7)
                cold = list(requests)
                self.assertEqual(runtime_inputs.prepare(first, root / "output", root / "cache", base_url=base + "/offline"), prepared)
                peer = runtime_inputs.prepare(first, root / "peer", root / "cache", base_url=base + "/offline")
                self.assertEqual(requests, cold, "warm and another PFB request neither descriptors nor archives")
                newer = runtime_inputs.prepare(second, root / "output", root / "cache", base_url=base + "/two/artifacts")
                runtime_inputs.verify_prepared(newer, updated)
                self.assertEqual(len(requests) - len(cold), 5)
                old_descriptor = original["components"][0]["descriptor"]["sha256"]
                old_core = json.loads((root / "one/artifacts" / old_descriptor).read_text())["assets"][0]["observedSha256"]
                shared = root / "cache/artifacts"
                self.assertTrue((shared / old_descriptor).exists(), "peer still holds the old descriptor")
                self.assertTrue((shared / old_core).exists(), "peer still holds the old core")
                old_input_sha = json.loads((peer / "providers/ready.json").read_text())["inputsSha256"]
                old_plan = shared / "resolved" / (old_input_sha + ".json")
                self.assertTrue(old_plan.exists())
                self.assertFalse(prepared.exists())
                runtime_inputs.prepare(second, root / "peer", root / "cache", base_url=base + "/offline")
                self.assertFalse(peer.exists())
                self.assertFalse((shared / old_descriptor).exists(), "retired plan cannot keep an old descriptor alive")
                self.assertFalse((shared / old_core).exists(), "the final old root has retired")
                self.assertFalse(old_plan.exists(), "retired plans do not keep old artifacts alive")

    def test_verified_prepared_snapshot_imports_without_metadata_or_binary_network(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pin, archives, manifest = compact_fixture(root / "release", formal=False)
            prepared = runtime_inputs.prepare(pin, root / "output", root / "source-cache", archive_root=archives)
            result = import_provider_cache(prepared, root / "imported-cache")
            self.assertEqual(result["inputSets"], 1)
            runtime_inputs.verify_prepared(prepared, manifest)
            with patch("runtime_inputs._fetch_bytes", side_effect=AssertionError("offline")):
                imported = runtime_inputs.prepare(pin, root / "other", root / "imported-cache", base_url="http://127.0.0.1:1/offline")
            runtime_inputs.verify_prepared(imported, manifest)


if __name__ == "__main__":
    unittest.main()
