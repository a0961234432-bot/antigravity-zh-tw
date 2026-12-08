"""Read-only UI string extractor for Antigravity 2.0 (app.asar + language_server.exe)."""

import argparse
import gzip
import json
import os
import re
import struct
from pathlib import Path

DEFAULT_ASAR = Path(os.path.expandvars(r"%LOCALAPPDATA%\Programs\antigravity\resources\app.asar"))
DEFAULT_LS = Path(os.path.expandvars(r"%LOCALAPPDATA%\Programs\antigravity\resources\bin\language_server.exe"))
DEFAULT_CACHE_DIR = Path(os.path.expandvars(r"%APPDATA%\Antigravity\Cache\Cache_Data"))

ASAR_UI_FILES = [
    "dist/menu.js",
    "dist/tray.js",
    "dist/main.js",
    "dist/updater.js",
    "dist/computer/computerTray.js",
    "dist/computer/desktopTrayController.js",
    "dist/computer/permissionGuide.js",
    "dist/utils.js",
]

UI_KEYWORDS = (
    "New Conversation",
    "Scheduled Tasks",
    "Non-Workspace File Access",
    "Tool Execution Policy",
    "Permission Grants",
    "Command Allowlist",
    "Command Denylist",
    "Browser Allowlist",
    "Terminal Sandbox",
    "Model Selection",
    "Internet Access Policy",
)


def read_asar_entries(asar_path: Path, targets: list[str]) -> dict[str, str]:
    with asar_path.open("rb") as f:
        _, h_size, _, s_size = struct.unpack("<IIII", f.read(16))
        hdr = json.loads(f.read(s_size).decode("utf-8"))
        base = 8 + h_size
        out: dict[str, str] = {}
        for rel in targets:
            cur = hdr
            ok = True
            for part in rel.split("/"):
                files = cur.get("files")
                if not files or part not in files:
                    ok = False
                    break
                cur = files[part]
            if not ok or cur.get("unpacked"):
                continue
            f.seek(base + int(cur["offset"]))
            out[rel] = f.read(int(cur["size"])).decode("utf-8", errors="replace")
        return out


def extract_asar_labels(asar_path: Path) -> list[str]:
    entries = read_asar_entries(asar_path, ASAR_UI_FILES)
    found: set[str] = set()
    patterns = [
        re.compile(r"""(?:label|sublabel|toolTip|title|message|detail)\s*:\s*['"]([^'"\r\n]{2,120})['"]"""),
        re.compile(r"""`([^`\r\n${}]{2,80})`"""),
    ]
    for content in entries.values():
        for pat in patterns:
            for m in pat.finditer(content):
                s = m.group(1).strip()
                if any(c.isalpha() for c in s) and not s.startswith(("http", "/", "./", "dist/")):
                    found.add(s)
    return sorted(found)


def _decompress_gzip_chunks(data: bytes) -> list[bytes]:
    chunks: list[bytes] = []
    pos = 0
    while True:
        idx = data.find(b"\x1f\x8b\x08", pos)
        if idx == -1:
            break
        try:
            # Try decompressing a window starting at idx
            dec = gzip.decompress(data[idx : idx + 20_000_000])
            if len(dec) > 128:
                chunks.append(dec)
        except Exception:
            pass
        pos = idx + 3
    return chunks


def extract_ls_ui_strings(ls_path: Path) -> dict[str, list[str]]:
    data = ls_path.read_bytes()
    html_idx = data.lower().find(b"<!doctype html>")
    # Also locate embedded JS bundle strings around known UI keywords
    regions: list[bytes] = []
    if html_idx != -1:
        start = max(0, html_idx - 200_000)
        end = min(len(data), html_idx + 12_000_000)
        regions.append(data[start:end])
    for kw in UI_KEYWORDS[:4]:
        kidx = data.find(kw.encode("utf-8"))
        if kidx != -1:
            regions.append(data[max(0, kidx - 500_000) : min(len(data), kidx + 2_000_000)])

    for chunk in _decompress_gzip_chunks(data):
        if any(kw.encode("utf-8") in chunk for kw in UI_KEYWORDS):
            regions.append(chunk)

    # Extract quoted UI-like English phrases
    # Looks for human-readable phrases starting with Uppercase or common symbols, or containing spaces
    phrase_re = re.compile(rb'''["']([A-Z][A-Za-z0-9 ,./:&+()\-!?'"%]{2,90})["']''')
    placeholder_re = re.compile(rb'''(?:placeholder|aria-label|title|label)\s*[:=]\s*["']([^"'\r\n]{2,90})["']''')

    phrases: set[str] = set()
    attrs: set[str] = set()

    for reg in regions:
        for m in phrase_re.finditer(reg):
            s = m.group(1).decode("utf-8", errors="ignore").strip()
            if _looks_like_ui_phrase(s):
                phrases.add(s)
        for m in placeholder_re.finditer(reg):
            s = m.group(1).decode("utf-8", errors="ignore").strip()
            if _looks_like_ui_phrase(s):
                attrs.add(s)

    return {"phrases": sorted(phrases), "attrs": sorted(attrs)}


def _looks_like_ui_phrase(s: str) -> bool:
    if len(s) < 2 or len(s) > 90:
        return False
    if any(bad in s for bad in ("http://", "https://", "function(", "=>", "SELECT ", "CREATE ", "xmlns", "className", "protobuf", ".tsx", ".ts", ".js", ".css", "googleapis", "google.internal")):
        return False
    if s.startswith(("/", ".", "_")) or "::" in s or "==" in s:
        return False
    # Filter camelCase / PascalCase code identifiers without spaces unless common single words
    if " " not in s:
        if len(s) > 22:
            return False
        if any(c in s for c in ("_", "$", "/", "\\", "{", "}", "[", "]", "=")):
            return False
        # Skip PascalCase internal identifiers (e.g. "WorkspaceSettings")
        if sum(1 for c in s[1:] if c.isupper()) >= 1 and not s.isupper():
            return False
    return any(c.isalpha() for c in s)


def extract_cache_ui_strings(cache_dir: Path) -> dict[str, list[str]]:
    """Scan Electron HTTP cache for the gzipped React Hub JS bundle and extract UI strings."""
    if not cache_dir.exists():
        return {"props": [], "children": []}
    candidates = sorted(cache_dir.glob("f_*"), key=lambda p: p.stat().st_size, reverse=True)
    js_text = None
    for f in candidates:
        try:
            raw = f.read_bytes()
            if raw[:2] == b"\x1f\x8b":
                dec = gzip.decompress(raw)
                if b"Interface Layout" in dec or b"Global Permissions" in dec or b"Queued messages" in dec:
                    js_text = dec.decode("utf-8", errors="replace")
                    break
        except Exception:
            continue

    if not js_text:
        return {"props": [], "children": []}

    prop_re = re.compile(
        r'(?:label|description|title|subtitle|placeholder|aria-label|displayName|longDescription|shortDescription|heading|buttonText|confirmText|cancelText|emptyMessage|tooltip|header)\s*:\s*"([^"\\\r\n]{2,140})"'
    )
    ce_re = re.compile(
        r'createElement\(\s*"(?:span|div|p|h1|h2|h3|h4|button|label|a|th|td|li|dt|dd|strong|em|small|option)"\s*,\s*(?:null|\{[^()]{0,400}\})\s*,\s*"([^"\\\r\n]{2,140})"'
    )

    props: set[str] = set()
    children: set[str] = set()
    bad_tokens = ("http://", "https://", "px", "rgba", "rgb(", "var(--", "flex ", "grid ", "text-", "bg-", "border-", "/assets/", ".svg", ".png")

    for m in prop_re.finditer(js_text):
        s = m.group(1).strip()
        if any(c.isalpha() for c in s) and not any(b in s for b in bad_tokens):
            props.add(s)
    for m in ce_re.finditer(js_text):
        s = m.group(1).strip()
        if any(c.isalpha() for c in s) and not any(b in s for b in bad_tokens):
            children.add(s)

    return {"props": sorted(props), "children": sorted(children)}


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract UI strings from Antigravity 2.0 (read-only)")
    parser.add_argument("--asar", type=Path, default=DEFAULT_ASAR)
    parser.add_argument("--ls", type=Path, default=DEFAULT_LS)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--dump", action="store_true", help="Print extracted UI strings")
    parser.add_argument("--out", type=Path, default=None, help="Write JSON dump to file")
    args = parser.parse_args()

    asar_labels = extract_asar_labels(args.asar) if args.asar.exists() else []
    ls_data = extract_ls_ui_strings(args.ls) if args.ls.exists() else {"phrases": [], "attrs": []}
    cache_data = extract_cache_ui_strings(args.cache_dir) if args.cache_dir.exists() else {"props": [], "children": []}

    result = {
        "asar_labels": asar_labels,
        "ls_attrs": ls_data["attrs"],
        "ls_phrases": ls_data["phrases"],
        "cache_props": cache_data["props"],
        "cache_children": cache_data["children"],
    }

    if args.out:
        args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Wrote {args.out}")

    if args.dump or not args.out:
        print(f"=== ASAR labels ({len(asar_labels)}) ===")
        for item in asar_labels:
            print(" ", item)
        print(f"\n=== LS attrs ({len(ls_data['attrs'])}) ===")
        for item in ls_data["attrs"][:120]:
            print(" ", item)
        print(f"\n=== LS phrases ({len(ls_data['phrases'])}) ===")
        for item in ls_data["phrases"][:300]:
            print(" ", item)
        print(f"\n=== Cache React props ({len(cache_data['props'])}) ===")
        for item in cache_data["props"][:150]:
            print(" ", item)
        print(f"\n=== Cache React children ({len(cache_data['children'])}) ===")
        for item in cache_data["children"][:150]:
            print(" ", item)


if __name__ == "__main__":
    main()
