"""Publish prepared Provider roots and retire this consumer's old snapshot under the Go cache lock."""
from __future__ import annotations

from contextlib import contextmanager
import fcntl
from pathlib import Path
import re
import shutil

try:
    from .runtime_provider_io import _load_json, _write_json_atomic
    from .runtime_provider_sync import collect_artifact_cache
except ImportError:
    from runtime_provider_io import _load_json, _write_json_atomic
    from runtime_provider_sync import collect_artifact_cache


@contextmanager
def artifact_cache_lock(cache: Path):
    cache.mkdir(parents=True, exist_ok=True)
    with (cache / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def register_root_locked(cache: Path, root: Path, *, remove: bool = False) -> None:
    """Caller holds artifact_cache_lock; this is the same registry owned by Go Sync/GC."""
    registry = cache / "roots.json"
    values = _load_json(registry, "RUNTIME_INPUT_CACHE_ROOTS_INVALID") if registry.exists() else []
    if not isinstance(values, list) or any(not isinstance(value, str) or not Path(value).is_absolute() for value in values):
        raise ValueError("RUNTIME_INPUT_CACHE_ROOTS_INVALID")
    roots = set()
    for value in values:
        try:
            Path(value).stat()
        except FileNotFoundError:
            continue
        roots.add(value)
    path = str(root.resolve())
    if remove:
        roots.discard(path)
    else:
        roots.add(path)
    _write_json_atomic(registry, sorted(roots))


def publish_prepared(staging: Path, destination: Path, output_root: Path, cache_root: Path) -> None:
    """Rename and register atomically so another PFB's GC cannot miss the in-flight root."""
    cache = cache_root / "artifacts"
    with artifact_cache_lock(cache):
        staging.rename(destination)
        register_root_locked(cache, destination / "providers")
        _retire_previous(output_root, destination, cache)
    collect_artifact_cache(cache)


def _retire_previous(output_root: Path, destination: Path, cache: Path) -> None:
    marker = output_root / ".current-prepared.json"
    previous = _load_json(marker, "RUNTIME_INPUT_PREPARED_CURRENT_INVALID") if marker.exists() else None
    if previous is not None and (not isinstance(previous, dict) or set(previous) != {"schemaVersion", "directory"} or
            previous["schemaVersion"] != 1 or not isinstance(previous["directory"], str) or
            re.fullmatch(r"[a-f0-9]{64}", previous["directory"]) is None):
        raise ValueError("RUNTIME_INPUT_PREPARED_CURRENT_INVALID")
    _write_json_atomic(marker, {"schemaVersion": 1, "directory": destination.name})
    if previous is None or previous["directory"] == destination.name:
        return
    retired = output_root / previous["directory"]
    if retired.is_symlink():
        raise ValueError("RUNTIME_INPUT_SYMLINK_OR_SPECIAL_FILE")
    if retired.is_dir():
        shutil.rmtree(retired)
    register_root_locked(cache, retired / "providers", remove=True)
