"""Validate compact component references without fetching core descriptors or archives."""
from __future__ import annotations

import re
from typing import Any

try:
    from .runtime_distribution_manifest import COMMIT, DIGEST, REPOSITORY, TAG, _artifacts, _exact, _integer, _match, _source
    from .runtime_provider_bundle import INSTALL_RECORD_KEYS, install_record
except ImportError:
    from runtime_distribution_manifest import COMMIT, DIGEST, REPOSITORY, TAG, _artifacts, _exact, _integer, _match, _source
    from runtime_provider_bundle import INSTALL_RECORD_KEYS, install_record

FORMATS = {"emulatorjs-component-v1", "retrom-release-assets-v1", "retrom-release-assets-v2", "retrom-release-files-v1"}
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:@/-]*")
MAX_METADATA = 16 * 1024 * 1024


def _validate(value):
    _exact(value, {"schemaVersion", "repository", "sourceTreeSha256", "release", "tool", "components", "providers"})
    if type(value["schemaVersion"]) is not int or value["schemaVersion"] != 3 or \
            value["repository"] != REPOSITORY or not _match(DIGEST, value["sourceTreeSha256"]):
        _invalid()
    release = value["release"]
    if release is not None:
        _exact(release, {"repository", "tag", "commit"})
        if release["repository"] != REPOSITORY or not _match(TAG, release["tag"]) or not _match(COMMIT, release["commit"]):
            _invalid()
    components = value["components"]
    if not isinstance(components, list) or not components:
        _invalid()
    identifiers = set()
    for component in components:
        _exact(component, {"id", "version", "descriptor"})
        identifier, descriptor = component["id"], component["descriptor"]
        _exact(descriptor, {"source", "format", "sizeBytes", "sha256"})
        _source(descriptor["source"])
        if not _match(IDENTIFIER, identifier) or identifier in identifiers or \
                descriptor["source"]["kind"] != "github-release" or component["version"] != descriptor["source"]["tag"] or \
                descriptor["format"] not in FORMATS or not _integer(descriptor["sizeBytes"], 1) or \
                descriptor["sizeBytes"] > MAX_METADATA or not _match(DIGEST, descriptor["sha256"]):
            _invalid()
        identifiers.add(identifier)
    providers = value["providers"]
    if not isinstance(providers, list) or len(providers) != 2 or \
            sorted(provider.get("providerId", "") for provider in providers if isinstance(provider, dict)) != ["emulatorjs", "retrom-runtime"]:
        _invalid()
    used = set()
    for provider in providers:
        _exact(provider, INSTALL_RECORD_KEYS | {"moduleSha256", "package", "components"})
        install_record(provider)
        selected = provider["components"]
        if not _match(DIGEST, provider["moduleSha256"]) or release and provider["providerVersion"] != release["tag"][1:] or \
                not isinstance(selected, list) or not selected or any(not isinstance(item, str) for item in selected) or \
                len(set(selected)) != len(selected) or not set(selected) <= identifiers:
            _invalid()
        used.update(selected)
    artifacts = _artifacts([value["tool"], *(provider["package"] for provider in providers)], release)
    if any(artifact["source"]["kind"] != "runtime" for artifact in artifacts.values()) or \
            len({provider["providerVersion"] for provider in providers}) != 1 or used != identifiers:
        _invalid()
    return value


def validate_component_manifest(value: Any):
    try:
        return _validate(value)
    except (KeyError, TypeError, ValueError, UnicodeError) as error:
        raise ValueError("RUNTIME_INPUT_COMPONENT_INVALID") from error


def _invalid():
    raise ValueError("RUNTIME_INPUT_COMPONENT_INVALID")
