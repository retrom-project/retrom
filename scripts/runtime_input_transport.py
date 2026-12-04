"""Artifact URLs transport bytes; the checked-in manifest owns every digest."""
from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit
import urllib.request

try:
    from .runtime_distribution_manifest import artifact_url
    from .runtime_provider_cache import cached_download
except ImportError:
    from runtime_distribution_manifest import artifact_url
    from runtime_provider_cache import cached_download


def _download_url(url: str, allow_loopback: bool) -> bool:
    value = urlsplit(url)
    return bool(value.netloc) and not value.username and not value.password and (value.scheme == "https" or
        allow_loopback and value.scheme == "http" and value.hostname in {"127.0.0.1", "localhost", "::1"})


class _TransportRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, allow_loopback):
        super().__init__()
        self.allow_loopback = allow_loopback

    def redirect_request(self, request, fp, code, message, headers, newurl):
        if not _download_url(newurl, self.allow_loopback):
            raise ValueError("PROVIDER_DOWNLOAD_INVALID")
        return super().redirect_request(request, fp, code, message, headers, newurl)


def _fetch_bytes(url: str, maximum: int) -> bytes:
    """Keep release traffic HTTPS and allow the explicitly supported loopback test mirror."""
    allow_loopback = urlsplit(url).scheme == "http"
    if not _download_url(url, allow_loopback) or type(maximum) is not int or maximum < 1:
        raise ValueError("PROVIDER_DOWNLOAD_INVALID")
    request = urllib.request.Request(url, headers={"User-Agent": "retrom-runtime-provider"})
    try:
        opener = urllib.request.build_opener(_TransportRedirect(allow_loopback))
        with opener.open(request, timeout=60) as response:  # noqa: S310 -- immutable HTTPS asset or explicit loopback mirror.
            if not _download_url(response.geturl(), allow_loopback):
                raise ValueError("PROVIDER_DOWNLOAD_INVALID")
            contents = response.read(maximum + 1)
    except (OSError, ValueError) as error:
        raise ValueError("PROVIDER_DOWNLOAD_INVALID") from error
    if not contents or len(contents) > maximum:
        raise ValueError("PROVIDER_DOWNLOAD_INVALID")
    return contents


def transport_base(manifest: dict[str, Any], configured: str) -> str:
    if configured:
        value = urlsplit(configured)
        # Plain HTTP is accepted only for a loopback mirror (local candidates and tests).
        loopback = value.scheme == "http" and value.hostname in {"127.0.0.1", "localhost", "::1"}
        if (value.scheme != "https" and not loopback) or not value.netloc or value.username or value.password or \
                value.query or value.fragment:
            raise ValueError("RUNTIME_INPUT_TRANSPORT_INVALID")
        return configured.rstrip("/")
    release = manifest["release"]
    if manifest.get("schemaVersion") in {2, 3}:
        return ""
    if release is not None:
        return f'{manifest["repository"]}/releases/download/{release["tag"]}'
    return ""


def artifact(record: dict[str, Any], cache: Path, archive_root: Path | None, base_url: str,
             fetch: Callable[[str, int], bytes] = _fetch_bytes, *, local_name: str | None = None) -> Path:
    indexed = "source" in record
    # The image's tool is not a Provider dependency. Keep it outside the Go-owned
    # core cache, whose GC follows live Provider roots and must not evict tools.
    destination = cache / "runtime-inputs" / record["sha256"] / record["archive"]
    transport_name = record["sha256"] if indexed else record["archive"]

    def validate(contents: bytes) -> None:
        if len(contents) != record["sizeBytes"] or hashlib.sha256(contents).hexdigest() != record["sha256"]:
            raise ValueError("RUNTIME_INPUT_ARTIFACT_DIGEST_INVALID")

    def download() -> bytes:
        if archive_root is not None:
            source = archive_root / (local_name or transport_name)
            if source.is_symlink() or not source.is_file() or source.stat().st_size != record["sizeBytes"]:
                raise ValueError("RUNTIME_INPUT_ARCHIVE_REQUIRED:" + record["archive"])
            return source.read_bytes()
        if indexed and not base_url:
            return fetch(artifact_url(record, record["release"]), record["sizeBytes"])
        if not base_url:
            raise ValueError("RUNTIME_INPUT_TRANSPORT_REQUIRED: provide an archive directory or HTTPS base for the pinned unpublished artifacts")
        return fetch(base_url + "/" + transport_name, record["sizeBytes"])

    cached_download(destination, download, validate, record["sizeBytes"])
    return destination
