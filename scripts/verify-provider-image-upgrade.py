#!/usr/bin/env python3
"""Verify cold, offline and incremental Provider installation with two small scratch images.

Inputs are explicit V2 manifests, a statically built cmd/retrom-providers binary and
a loopback SHA-addressed artifact mirror. Full application deployment is checked by
verify-backend-image.sh; this command isolates the image's installation lifecycle.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from urllib.parse import urlsplit
import uuid

from runtime_input_manifest import load_manifest
from runtime_inputs import file_digest, verify_provider


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError("PROVIDER_IMAGE_VERIFICATION_FAILED:" + message)


def provider_artifacts(manifest: dict) -> dict[str, dict]:
    referenced = {file["artifactId"] for provider in manifest["providers"] for file in provider["files"]}
    return {artifact["sha256"]: artifact for artifact in manifest["artifacts"] if artifact["id"] in referenced}


def execute(command: list[str], log: Path, timeout: int, *, succeeds: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(command, text=True, capture_output=True, timeout=timeout, check=False)
    log.write_text(result.stdout + result.stderr)
    require((result.returncode == 0) == succeeds, f"command status {result.returncode}; see {log}")
    return result


def build_image(arguments, pin: Path, tag: str, context: Path, evidence: Path) -> None:
    context.mkdir()
    shutil.copyfile(arguments.binary, context / "retrom-providers")
    (context / "retrom-providers").chmod(0o555)
    shutil.copyfile(pin, context / "runtime-inputs.json")
    (context / "runtime-inputs.json").chmod(0o444)
    entry = ["/retrom-providers", "sync", "--inputs", "/runtime-inputs.json", "--root", "/providers", "--mode", "production"]
    (context / "Dockerfile").write_text("FROM scratch\nCOPY retrom-providers /retrom-providers\n"
                                        "COPY runtime-inputs.json /runtime-inputs.json\n"
                                        "USER 1000:1000\nENTRYPOINT " + json.dumps(entry) + "\n")
    execute([arguments.docker, "build", "--pull=false", "--network", "none", "--quiet", "--tag", tag, str(context)],
            evidence / (context.name + "-build.log"), arguments.timeout)


def run_image(arguments, tag: str, name: str, data: Path, phase: str, *, online: bool, succeeds: bool = True) -> dict:
    command = [arguments.docker, "run", "--rm", "--name", name, "--network", "host" if online else "none",
               "--user", f"{os.getuid()}:{os.getgid()}", "--mount", f"type=bind,source={data},target=/providers",
               tag, "--source", arguments.source]
    started = time.monotonic()
    result = execute(command, arguments.evidence / (phase + ".log"), arguments.timeout, succeeds=succeeds)
    value = json.loads(result.stdout) if succeeds else {"expectedFailure": True, "exitCode": result.returncode}
    value["elapsedSeconds"] = round(time.monotonic() - started, 3)
    (arguments.evidence / (phase + ".json")).write_text(json.dumps(value, indent=2) + "\n")
    return value


def active_paths(data: Path) -> set[str]:
    return {provider["installationPath"] for provider in json.loads((data / "active.json").read_text())["providers"]}


def verify_installation(data: Path, manifest: dict) -> None:
    active = json.loads((data / "active.json").read_text())
    actual = {provider["providerId"]: provider["bundleSha256"] for provider in active["providers"]}
    expected = {provider["providerId"]: provider["bundleSha256"] for provider in manifest["providers"]}
    require(actual == expected, "active Provider bundle identities")
    for provider in manifest["providers"]:
        verify_provider(data, provider, manifest)


def cache_stat(data: Path, hashes: set[str]) -> dict[str, tuple[int, int, int, int]]:
    values = {}
    for sha in hashes:
        directory = (data / "artifacts" / sha).stat()
        archive = (data / "artifacts" / sha / "archive").stat()
        values[sha] = (directory.st_ino, directory.st_mtime_ns, archive.st_ino, archive.st_mtime_ns)
    return values


def check_downloads(result: dict, artifacts: dict[str, dict]) -> None:
    require(result["DownloadedArtifacts"] == len(artifacts), "downloaded artifact count")
    require(result["DownloadedBytes"] == sum(artifact["sizeBytes"] for artifact in artifacts.values()), "downloaded byte count")


def verify_lifecycle(arguments, before: dict, after: dict, tags: list[str], names: list[str], data: Path) -> dict:
    previous, current = provider_artifacts(before), provider_artifacts(after)
    old, new = set(previous), set(current)
    changed, retired, retained = new - old, old - new, old & new
    require(bool(changed) and bool(retired) and bool(retained), "upgrade must change and retain real artifacts")
    cold = run_image(arguments, tags[0], names[0], data, "cold", online=True)
    check_downloads(cold, previous)
    verify_installation(data, before)
    initial_active = (data / "active.json").read_bytes()
    initial_paths = active_paths(data)
    stable = cache_stat(data, retained)
    warm = run_image(arguments, tags[0], names[1], data, "warm-offline", online=False)
    require(warm["Reused"] is True, "same image completion marker reuse")
    check_downloads(warm, {})
    verify_installation(data, before)
    failure = run_image(arguments, tags[1], names[2], data, "upgrade-offline-failure", online=False, succeeds=False)
    require((data / "active.json").read_bytes() == initial_active, "failed upgrade changed active Providers")
    require(all((data / "artifacts" / sha).is_dir() for sha in old), "failed upgrade removed current artifacts")
    require(all((data / "installed" / path).is_dir() for path in initial_paths), "failed upgrade removed current bundles")
    verify_installation(data, before)
    upgraded = run_image(arguments, tags[1], names[3], data, "upgrade", online=True)
    check_downloads(upgraded, {sha: current[sha] for sha in changed})
    verify_installation(data, after)
    require(cache_stat(data, retained) == stable, "unchanged artifact cache was rewritten")
    (arguments.evidence / "retained-cache.json").write_text(json.dumps({"before": stable, "after": cache_stat(data, retained)}, indent=2) + "\n")
    require(all(not (data / "artifacts" / sha).exists() for sha in retired), "retired artifacts remain after activation")
    require(all(not (data / "installed" / path).exists() for path in initial_paths - active_paths(data)), "retired bundles remain after activation")
    return {"status": "PASS", "cold": cold, "warm": warm, "failedUpgrade": failure, "upgrade": upgraded,
            "retainedArtifacts": len(retained), "newArtifacts": sorted(changed), "retiredArtifacts": sorted(retired),
            "runtimeUser": f"{os.getuid()}:{os.getgid()}", "retiredArtifactsRemoved": True,
            "retainedArtifactInodesAndMtimesUnchanged": True}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--binary", type=Path, required=True, help="CGO_ENABLED=0 Go build of ./cmd/retrom-providers")
    parser.add_argument("--source", required=True, help="loopback HTTP mirror serving /<artifact-sha256>")
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--timeout", type=int, default=300, help="hard timeout for each Docker operation")
    parser.add_argument("--docker", default="docker")
    arguments = parser.parse_args()
    source = urlsplit(arguments.source)
    require(source.scheme == "http" and source.hostname in {"localhost", "127.0.0.1", "::1"} and
            not source.username and not source.password and not source.query and not source.fragment, "loopback mirror required")
    require(arguments.timeout > 0 and os.getuid() != 0, "positive timeout and non-root caller required")
    before, after = load_manifest(arguments.before), load_manifest(arguments.after)
    require(before["schemaVersion"] == after["schemaVersion"] == 2, "V2 image manifests required")
    require(arguments.binary.is_file() and not arguments.binary.is_symlink(), "static Provider binary required")
    arguments.evidence = arguments.evidence.resolve()
    arguments.evidence.mkdir(parents=True, exist_ok=False)
    identity = uuid.uuid4().hex[:16]
    tags = ["retrom-provider-verify:" + identity + "-" + version for version in ["before", "after"]]
    names = ["retrom-provider-verify-" + identity + "-" + phase for phase in ["cold", "warm", "failure", "upgrade"]]
    try:
        with tempfile.TemporaryDirectory(prefix="workspace-", dir=arguments.evidence) as directory:
            root = Path(directory)
            data = root / "providers"
            data.mkdir()
            build_image(arguments, arguments.before, tags[0], root / "before", arguments.evidence)
            build_image(arguments, arguments.after, tags[1], root / "after", arguments.evidence)
            report = verify_lifecycle(arguments, before, after, tags, names, data)
            report["images"] = [
                {"tag": tag, "id": execute([arguments.docker, "image", "inspect", "--format", "{{.Id}}", tag],
                                           arguments.evidence / (name + "-image-id.log"), arguments.timeout).stdout.strip()}
                for tag, name in zip(tags, ["before", "after"])
            ]
            report["binarySha256"] = file_digest(arguments.binary)
            report["inputs"] = [
                {"sha256": file_digest(pin), "sourceTreeSha256": manifest["sourceTreeSha256"],
                 "providerVersions": {provider["providerId"]: provider["providerVersion"] for provider in manifest["providers"]}}
                for pin, manifest in [(arguments.before, before), (arguments.after, after)]
            ]
            (arguments.evidence / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report, indent=2))
    finally:
        subprocess.run([arguments.docker, "rm", "--force", *names], capture_output=True, check=False)
        subprocess.run([arguments.docker, "image", "rm", "--force", *tags], capture_output=True, check=False)


if __name__ == "__main__":
    main()
