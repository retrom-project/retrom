"""Validate the runtime's indexed distribution transport without interpreting core behavior."""
from __future__ import annotations

import base64
import hashlib
import json
import re
from typing import Any
from urllib.parse import quote

try:
    from .runtime_provider_bundle import INSTALL_RECORD_KEYS, _media_type, install_record
except ImportError:
    from runtime_provider_bundle import INSTALL_RECORD_KEYS, _media_type, install_record

REPOSITORY = "https://github.com/retrom-project/retrom-runtime"
DIGEST = re.compile(r"[0-9a-f]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")
VERSION = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?")
TAG = re.compile(r"v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-rc\.[1-9][0-9]*)?")
FILE_KEYS = {"path", "sizeBytes", "sha256", "mediaType", "artifactId", "member"}
MAX_INTEGER = 9_007_199_254_740_991


def _match(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _integer(value, minimum=0):
    return type(value) is int and minimum <= value <= MAX_INTEGER


def _exact(value, keys):
    if not isinstance(value, dict) or set(value) != set(keys):
        _invalid()


def safe_path(value):
    if not isinstance(value, str) or not value or any(char in value for char in "\\:?#") or \
            any(ord(char) < 32 or ord(char) == 127 for char in value) or \
            any(part in {"", ".", ".."} for part in value.split("/")):
        return False
    try:
        value.encode("utf-8", errors="strict")
    except UnicodeEncodeError:
        return False
    return True


def artifact_url(artifact, release):
    source = artifact["source"]
    if source["kind"] == "runtime":
        if release is None:
            raise ValueError("RUNTIME_INPUT_TRANSPORT_REQUIRED")
        source = {**release, "asset": source["asset"]}
    if source.get("kind") == "npm":
        name = source["package"].split("/")[-1]
        return f'https://registry.npmjs.org/{source["package"]}/-/{name}-{source["version"]}.tgz'
    return source["repository"] + "/releases/download/" + quote(source["tag"], safe="") + "/" + quote(source["asset"], safe="")


def _source(source):
    if not isinstance(source, dict):
        _invalid()
    kind = source.get("kind")
    if kind in {"runtime", "github-release"}:
        _exact(source, {"kind", "asset"} if kind == "runtime" else {"kind", "asset", "repository", "tag", "commit"})
        if not safe_path(source["asset"]) or "/" in source["asset"]:
            _invalid()
        if kind == "github-release" and (not _match(re.compile(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+"), source["repository"]) or
                source["repository"].endswith(".git") or not _match(COMMIT, source["commit"]) or
                not _match(re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*"), source["tag"]) or
                source["tag"].lower() in {"latest", "stable", "main", "master", "head", "develop", "canary"}):
            _invalid()
        return
    _exact(source, {"kind", "package", "version", "integrity"})
    if kind != "npm" or not _match(re.compile(r"(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*"), source["package"]) or \
            not _match(VERSION, source["version"]) or not _match(re.compile(r"sha512-[A-Za-z0-9+/]{86}=="), source["integrity"]):
        _invalid()
    decoded = base64.b64decode(source["integrity"][7:], validate=True)
    if len(decoded) != 64 or base64.b64encode(decoded).decode() != source["integrity"][7:]:
        _invalid()


def _artifacts(values, release):
    if not isinstance(values, list) or not values:
        _invalid()
    result, locations = {}, set()
    for artifact in values:
        _exact(artifact, {"id", "source", "format", "sizeBytes", "sha256"})
        identifier = artifact["id"]
        if not _match(re.compile(r"[A-Za-z0-9][A-Za-z0-9._:@/-]*"), identifier) or identifier in result or \
                not _integer(artifact["sizeBytes"], 1) or not _match(DIGEST, artifact["sha256"]) or \
                artifact["format"] not in {"raw", "zip", "7z", "tar.gz"}:
            _invalid()
        _source(artifact["source"])
        kind = artifact["source"]["kind"]
        if kind in {"runtime", "npm"} and artifact["format"] != "tar.gz":
            _invalid()
        location = "runtime:" + artifact["source"]["asset"] if kind == "runtime" else artifact_url(artifact, release)
        if location in locations:
            _invalid()
        locations.add(location)
        result[identifier] = artifact
    return result


def _files(values, artifacts, used, members):
    if not isinstance(values, list) or not values:
        _invalid()
    result = {}
    for file in values:
        _exact(file, FILE_KEYS)
        path = file["path"]
        if not safe_path(path) or path in result or not _match(DIGEST, file["sha256"]) or \
                not _integer(file["sizeBytes"]) or file["mediaType"] != _media_type(path):
            _invalid()
        artifact = artifacts.get(file["artifactId"])
        if artifact is None:
            _invalid()
        if artifact["format"] == "raw":
            if file["member"] is not None or file["sizeBytes"] != artifact["sizeBytes"] or file["sha256"] != artifact["sha256"]:
                _invalid()
        elif not safe_path(file["member"]):
            _invalid()
        identity = file["sha256"], file["sizeBytes"]
        member = file["artifactId"], file["member"]
        if member in members and members[member] != identity:
            _invalid()
        members[member] = identity
        used.add(artifact["id"])
        result[path] = file
    return result


def _provider(provider, artifacts, used, members, tool_id, release):
    _exact(provider, INSTALL_RECORD_KEYS | {"moduleSha256", "files"})
    install_record(provider)
    if not _match(DIGEST, provider["moduleSha256"]) or release and provider["providerVersion"] != release["tag"][1:]:
        _invalid()
    files = _files(provider["files"], artifacts, used, members)
    required = {"client.mjs", "provider.json", "integrity.json", "provenance.json", "runtime-fingerprints.json"}
    if not required <= files.keys():
        _invalid()
    own_ids = {file["artifactId"] for file in files.values() if artifacts[file["artifactId"]]["source"]["kind"] == "runtime"}
    if len(own_ids) != 1 or tool_id in own_ids:
        _invalid()
    own_id = next(iter(own_ids))
    for path, file in files.items():
        if file["artifactId"] == own_id and file["member"] != path or \
                not path.startswith(("assets/", "licenses/")) and file["artifactId"] != own_id:
            _invalid()
    integrity = {"schemaVersion": 1, "files": [
        {"path": path, "sizeBytes": file["sizeBytes"], "sha256": file["sha256"], "mediaType": file["mediaType"]}
        for path, file in sorted(files.items(), key=lambda entry: entry[0].encode()) if path != "integrity.json"]}
    raw = (json.dumps(integrity, ensure_ascii=False, indent=2) + "\n").encode()
    identity = hashlib.sha256(raw).hexdigest()
    if provider["bundleSha256"] != identity or files["integrity.json"]["sha256"] != identity or \
            files["integrity.json"]["sizeBytes"] != len(raw) or files["provider.json"]["sha256"] != provider["manifestSha256"] or \
            files["client.mjs"]["sha256"] != provider["moduleSha256"] or provider["fileCount"] != len(files) or \
            provider["unpackedSizeBytes"] != sum(file["sizeBytes"] for file in files.values()):
        _invalid()
    return own_id


def _validate_distribution_manifest(value: Any):
    _exact(value, {"schemaVersion", "repository", "sourceTreeSha256", "release", "tool", "providers", "artifacts"})
    if type(value["schemaVersion"]) is not int or value["schemaVersion"] != 2 or value["repository"] != REPOSITORY or \
            not _match(DIGEST, value["sourceTreeSha256"]):
        _invalid()
    release = value["release"]
    if release is not None:
        _exact(release, {"repository", "tag", "commit"})
        if release["repository"] != REPOSITORY or not _match(TAG, release["tag"]) or not _match(COMMIT, release["commit"]):
            _invalid()
    artifacts = _artifacts(value["artifacts"], release)
    _exact(value["tool"], {"artifactId"})
    tool_id = value["tool"]["artifactId"]
    tool = artifacts.get(tool_id)
    if not tool or tool["format"] != "tar.gz" or tool["source"]["kind"] != "runtime" or \
            sum(artifact["source"]["kind"] == "runtime" for artifact in artifacts.values()) != 3:
        _invalid()
    providers = value["providers"]
    if not isinstance(providers, list) or len(providers) != 2 or \
            sorted(provider.get("providerId", "") for provider in providers if isinstance(provider, dict)) != ["emulatorjs", "retrom-runtime"]:
        _invalid()
    used, members, owners = {tool_id}, {}, set()
    for provider in providers:
        owner = _provider(provider, artifacts, used, members, tool_id, release)
        if owner in owners:
            _invalid()
        owners.add(owner)
    if len({provider["providerVersion"] for provider in providers}) != 1 or set(artifacts) != used:
        _invalid()
    return value


def validate_distribution_manifest(value: Any):
    try:
        return _validate_distribution_manifest(value)
    except (KeyError, TypeError, ValueError, UnicodeError) as error:
        raise ValueError("RUNTIME_INPUT_DISTRIBUTION_INVALID") from error


def _invalid():
    raise ValueError("RUNTIME_INPUT_DISTRIBUTION_INVALID")
