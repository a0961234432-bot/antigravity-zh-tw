"""Pure Python ASAR reader/writer supporting unpacked entries and atomic patching."""

from __future__ import annotations

import copy
import hashlib
import json
import os
import struct
import tempfile
from pathlib import Path
from typing import Dict, Iterator, Tuple


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def read_asar_header(path: Path) -> Tuple[dict, int]:
    """Return (header_dict, payload_base_offset) from an ASAR archive."""
    with path.open("rb") as f:
        prefix = f.read(16)
        if len(prefix) < 16:
            raise ValueError(f"Invalid ASAR file (too small): {path}")
        size_len, header_pickle_size, header_inner_size, json_len = struct.unpack("<IIII", prefix)
        if size_len != 4:
            raise ValueError(f"Unexpected ASAR pickle header size_len={size_len} in {path}")
        if header_inner_size < 4 + json_len:
            raise ValueError(f"Corrupt ASAR header sizes in {path}")
        raw_json = f.read(json_len)
        if len(raw_json) != json_len:
            raise ValueError(f"Truncated ASAR JSON header in {path}")
        header = json.loads(raw_json.decode("utf-8"))
        payload_base = 8 + header_pickle_size
        return header, payload_base


def _locate_entry(header: dict, rel_path: str) -> dict | None:
    parts = [p for p in rel_path.replace("\\", "/").split("/") if p]
    cur = header
    for part in parts:
        files = cur.get("files")
        if not isinstance(files, dict) or part not in files:
            return None
        cur = files[part]
    return cur


def has_asar_file(path: Path, rel_path: str) -> bool:
    header, _ = read_asar_header(path)
    entry = _locate_entry(header, rel_path)
    return entry is not None and "files" not in entry


def read_asar_file(path: Path, rel_path: str) -> bytes:
    header, base = read_asar_header(path)
    entry = _locate_entry(header, rel_path)
    if entry is None or "files" in entry:
        raise FileNotFoundError(f"{rel_path} not found in {path}")
    if entry.get("unpacked"):
        unpacked_path = Path(str(path) + ".unpacked") / rel_path
        return unpacked_path.read_bytes()
    offset = int(entry["offset"])
    size = int(entry["size"])
    with path.open("rb") as f:
        f.seek(base + offset)
        data = f.read(size)
    if len(data) != size:
        raise IOError(f"Truncated read for {rel_path}: got {len(data)} of {size}")
    return data


def _iter_packed_files(node: dict, prefix: str = "") -> Iterator[Tuple[str, dict]]:
    files = node.get("files", {})
    for name, entry in files.items():
        rel = f"{prefix}/{name}" if prefix else name
        if "files" in entry:
            yield from _iter_packed_files(entry, rel)
        elif not entry.get("unpacked") and "offset" in entry:
            yield rel, entry


def _ensure_parent_dir(header: dict, parts: list[str]) -> dict:
    cur = header
    for part in parts:
        files = cur.setdefault("files", {})
        if part not in files:
            files[part] = {"files": {}}
        cur = files[part]
        if "files" not in cur:
            raise ValueError(f"Path segment '{part}' is a file, not a directory")
    return cur


def _encode_asar_header(header: dict) -> bytes:
    json_bytes = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    json_len = len(json_bytes)
    pad_len = (4 - (json_len % 4)) % 4
    padded_len = json_len + pad_len
    header_inner_size = 4 + padded_len
    header_pickle_size = 4 + header_inner_size
    prefix = struct.pack("<IIII", 4, header_pickle_size, header_inner_size, json_len)
    return prefix + json_bytes + (b"\x00" * pad_len)


def patch_asar_files(src_path: Path, dst_path: Path, updates: Dict[str, bytes]) -> None:
    """Create a patched ASAR at dst_path by streaming src_path and applying updates.

    Preserves unpacked entries verbatim and writes atomically via a temp file.
    """
    norm_updates = {k.replace("\\", "/").lstrip("/"): v for k, v in updates.items()}
    orig_header, orig_base = read_asar_header(src_path)
    new_header = copy.deepcopy(orig_header)

    # Record original offset/size for existing packed files before mutating header offsets
    orig_entries: Dict[str, Tuple[int, int]] = {}
    for rel, entry in _iter_packed_files(orig_header):
        orig_entries[rel] = (int(entry["offset"]), int(entry["size"]))

    # Insert/update paths in new_header
    for rel, content in norm_updates.items():
        parts = [p for p in rel.split("/") if p]
        parent = _ensure_parent_dir(new_header, parts[:-1])
        fname = parts[-1]
        existing = parent["files"].get(fname, {})
        updated_entry: dict = {"size": len(content), "offset": "0"}
        if existing.get("executable"):
            updated_entry["executable"] = True
        parent["files"][fname] = updated_entry

    # Compute sequential offsets for all packed files in traversal order
    ordered_packed: list[Tuple[str, dict]] = []
    running_offset = 0
    for rel, entry in _iter_packed_files(new_header):
        if rel in norm_updates:
            sz = len(norm_updates[rel])
        else:
            sz = int(entry["size"])
        entry["size"] = sz
        entry["offset"] = str(running_offset)
        ordered_packed.append((rel, entry))
        running_offset += sz

    header_bytes = _encode_asar_header(new_header)

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".asar_tmp_", dir=str(dst_path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as out_f, src_path.open("rb") as in_f:
            out_f.write(header_bytes)
            for rel, _entry in ordered_packed:
                if rel in norm_updates:
                    out_f.write(norm_updates[rel])
                else:
                    old_off, old_sz = orig_entries[rel]
                    in_f.seek(orig_base + old_off)
                    remaining = old_sz
                    while remaining > 0:
                        chunk = in_f.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            raise IOError(f"Unexpected EOF reading {rel} from {src_path}")
                        out_f.write(chunk)
                        remaining -= len(chunk)
        os.replace(tmp_path, dst_path)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
