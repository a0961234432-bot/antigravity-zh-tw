"""Dictionary maintenance CLI for antigravity-zh-tw (clean-missing, merge, coverage)."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import extract_ui_strings

PROJECT_DIR = Path(__file__).resolve().parent
DICT_DIR = PROJECT_DIR / "dict"
DEFAULT_DICT = DICT_DIR / "zh-TW.json"
DEFAULT_CUSTOM = DICT_DIR / "custom.json"
DEFAULT_MISSING = DICT_DIR / "missing.json"
DEFAULT_TODO = DICT_DIR / "todo.json"

FILENAME_EXT_RE = re.compile(
    r"^[\w.\-]+\.(py|pyw|js|mjs|cjs|ts|tsx|jsx|json|bat|cmd|ps1|md|log|txt|bak|html|css|scss|yml|yaml|exe|lnk|pdf|png|jpg|jpeg|svg|zip|gz|asar|go|rs|java|cpp|c|h|sh|xml|toml|ini|env)$",
    re.I,
)
SHORTCUT_RE = re.compile(
    r"^(?:Ctrl|Alt|Shift|Cmd|Meta|Esc|Enter|Tab|Space)(?:\+[A-Za-z0-9,./;\[\]\\`\-=]+)*$",
    re.I,
)
REL_PATH_RE = re.compile(r"^[A-Za-z0-9_.\-]+/[A-Za-z0-9_.\-/]+$")
SNAKE_CASE_RE = re.compile(r"^[a-z0-9]+(?:_[a-z0-9]+)+$", re.I)


def _atomic_write_json(path: Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".dict_tmp_", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            json.dump(obj, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.replace(tmp_path, path)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise


def _is_safe_case_fold_key(k: str) -> bool:
    if len(k) < 4:
        return False
    if not any(c.isspace() for c in k):
        return False
    if k == k.upper() and any("A" <= c <= "Z" for c in k):
        return False
    return True


def _norm_ellipsis(s: str) -> str:
    return s.replace("\u2026", "...")


def load_merged_matcher(dict_path: Path, custom_path: Path | None = None) -> dict:
    base = json.loads(dict_path.read_text(encoding="utf-8"))
    custom = {}
    if custom_path and custom_path.exists():
        custom = json.loads(custom_path.read_text(encoding="utf-8"))

    menu = {**base.get("menu", {}), **custom.get("menu", {})}
    exact = {**base.get("exact", {}), **custom.get("exact", {})}
    raw_patterns = [*custom.get("patterns", []), *base.get("patterns", [])]
    compiled_patterns = []
    for p in raw_patterns:
        if isinstance(p, dict) and isinstance(p.get("regex"), str):
            compiled_patterns.append(re.compile(p["regex"]))

    exact_lower: dict[str, str] = {}
    for src in (exact, menu):
        for k, v in src.items():
            if _is_safe_case_fold_key(k) and isinstance(v, str) and v:
                exact_lower.setdefault(_norm_ellipsis(k).lower(), v)

    return {
        "menu": menu,
        "exact": exact,
        "exact_lower": exact_lower,
        "patterns": compiled_patterns,
    }


def is_covered(text: str, matcher: dict) -> bool:
    t = text.strip()
    if not t:
        return True
    if t in matcher["exact"] or t in matcher["menu"]:
        return True
    norm = _norm_ellipsis(t)
    if norm in matcher["exact"] or norm in matcher["menu"]:
        return True
    if len(t) > 2 and t.endswith(":"):
        stem = t[:-1].strip()
        norm_stem = _norm_ellipsis(stem)
        if stem in matcher["exact"] or stem in matcher["menu"] or norm_stem in matcher["exact"] or norm_stem in matcher["menu"]:
            return True
    if _is_safe_case_fold_key(t):
        lk = norm.lower()
        if lk in matcher["exact_lower"]:
            return True
        if len(t) > 2 and t.endswith(":"):
            stem_low = _norm_ellipsis(t[:-1].strip()).lower()
            if _is_safe_case_fold_key(stem_low) and stem_low in matcher["exact_lower"]:
                return True
    for pat in matcher["patterns"]:
        if pat.search(t) or (norm != t and pat.search(norm)):
            return True
    return False


def is_noise_candidate(text: str, context: str = "") -> bool:
    t = text.strip()
    if not t or "\n" in t or len(t) > 100:
        return True
    if context == "A@aria-label" or context in ("CODE", "PRE", "EM"):
        return True
    if t.startswith(("http://", "https://", "file://", "mailto:", "/", "\\", "--")):
        return True
    if re.match(r"^[A-Za-z]:\\", t) or REL_PATH_RE.match(t) or FILENAME_EXT_RE.match(t):
        return True
    if SHORTCUT_RE.match(t) or SNAKE_CASE_RE.match(t):
        return True
    if (t.startswith('"') and t.endswith('"')) or (t.startswith("'") and t.endswith("'")):
        return True
    if re.search(r"[\u4e00-\u9fff。，、：「」『』（）]", t):
        return True
    if re.match(r"^[a-z0-9_.\-]{1,25}$", t):
        return True
    if any(tok in t for tok in ("==", "=>", "{}")) or re.search(r"\b\d+px\b", t):
        return True
    return False


def clean_missing(
    dict_path: Path = DEFAULT_DICT,
    custom_path: Path = DEFAULT_CUSTOM,
    missing_path: Path = DEFAULT_MISSING,
    todo_path: Path = DEFAULT_TODO,
) -> dict:
    matcher = load_merged_matcher(dict_path, custom_path)
    if not missing_path.exists():
        _atomic_write_json(todo_path, {"meta": {"count": 0}, "todo": {}})
        return {"before": 0, "removedCovered": 0, "removedNoise": 0, "remaining": 0, "todoPath": str(todo_path)}

    raw_missing = json.loads(missing_path.read_text(encoding="utf-8"))
    items = raw_missing.get("items", {}) if isinstance(raw_missing, dict) else {}
    before = len(items)
    removed_covered = 0
    removed_noise = 0
    kept: dict[str, dict] = {}

    for key, info in items.items():
        ctx = info.get("context", "") if isinstance(info, dict) else ""
        if is_covered(key, matcher):
            removed_covered += 1
            continue
        if is_noise_candidate(key, ctx):
            removed_noise += 1
            continue
        kept[key] = info

    _atomic_write_json(missing_path, {"items": kept})

    ordered = sorted(
        kept.items(),
        key=lambda kv: (-(kv[1].get("count", 1) if isinstance(kv[1], dict) else 1), kv[0].lower()),
    )
    todo_obj = {
        "meta": {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "count": len(ordered),
            "note": "請在 todo 欄位填入繁體中文譯文（留空者會在 --merge 時自動略過）",
        },
        "todo": {k: "" for k, _v in ordered},
    }
    _atomic_write_json(todo_path, todo_obj)

    return {
        "before": before,
        "removedCovered": removed_covered,
        "removedNoise": removed_noise,
        "remaining": len(kept),
        "todoPath": str(todo_path),
    }


def merge_todo(
    todo_path: Path,
    dict_path: Path = DEFAULT_DICT,
    custom_path: Path = DEFAULT_CUSTOM,
    missing_path: Path = DEFAULT_MISSING,
    into_custom: bool = False,
) -> dict:
    if not todo_path.exists():
        raise FileNotFoundError(f"Todo file not found: {todo_path}")
    todo_data = json.loads(todo_path.read_text(encoding="utf-8"))
    mapping = todo_data.get("todo", todo_data)
    if not isinstance(mapping, dict):
        raise ValueError("Invalid todo JSON: expected object or { 'todo': { ... } }")

    target_path = custom_path if into_custom else dict_path
    target_data = (
        json.loads(target_path.read_text(encoding="utf-8"))
        if target_path.exists()
        else {"meta": {"version": "1.0.0"}, "menu": {}, "exact": {}, "patterns": []}
    )
    target_exact = target_data.setdefault("exact", {})

    merged_keys: list[str] = []
    for k, v in mapping.items():
        if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip():
            target_exact[k.strip()] = v.strip()
            merged_keys.append(k.strip())

    _atomic_write_json(target_path, target_data)

    removed_from_missing = 0
    if merged_keys and missing_path.exists():
        m_data = json.loads(missing_path.read_text(encoding="utf-8"))
        m_items = m_data.get("items", {})
        for mk in merged_keys:
            if mk in m_items:
                del m_items[mk]
                removed_from_missing += 1
        _atomic_write_json(missing_path, {"items": m_items})

    return {
        "target": str(target_path),
        "mergedCount": len(merged_keys),
        "removedFromMissing": removed_from_missing,
    }


def compute_coverage(
    dict_path: Path = DEFAULT_DICT,
    custom_path: Path = DEFAULT_CUSTOM,
    missing_path: Path = DEFAULT_MISSING,
    cache_dir: Path = extract_ui_strings.DEFAULT_CACHE_DIR,
) -> dict:
    matcher = load_merged_matcher(dict_path, custom_path)
    cache_data = extract_ui_strings.extract_cache_ui_strings(cache_dir) if cache_dir.exists() else {"props": [], "children": []}
    cache_raw = sorted(set(cache_data.get("props", [])) | set(cache_data.get("children", [])))
    cache_ui = [s for s in cache_raw if not is_noise_candidate(s)]

    cache_covered = sum(1 for s in cache_ui if is_covered(s, matcher))
    cache_uncovered = [s for s in cache_ui if not is_covered(s, matcher)]

    missing_remaining: list[tuple[int, str]] = []
    if missing_path.exists():
        m_items = json.loads(missing_path.read_text(encoding="utf-8")).get("items", {})
        for k, info in m_items.items():
            ctx = info.get("context", "") if isinstance(info, dict) else ""
            if not is_covered(k, matcher) and not is_noise_candidate(k, ctx):
                cnt = info.get("count", 1) if isinstance(info, dict) else 1
                missing_remaining.append((cnt, k))
    missing_remaining.sort(key=lambda x: (-x[0], x[1].lower()))

    return {
        "dictMenuCount": len(matcher["menu"]),
        "dictExactCount": len(matcher["exact"]),
        "dictPatternCount": len(matcher["patterns"]),
        "cacheUiTotal": len(cache_ui),
        "cacheUiCovered": cache_covered,
        "cacheCoveragePct": round((cache_covered / len(cache_ui) * 100.0), 1) if cache_ui else 0.0,
        "missingCleanRemaining": len(missing_remaining),
        "topMissing": [{"count": c, "text": t} for c, t in missing_remaining[:30]],
        "sampleUncoveredCache": cache_uncovered[:30],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Antigravity 2.0 詞典維護與覆蓋率工具")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--clean-missing", action="store_true", help="去噪 missing.json 並輸出待翻譯 todo.json")
    group.add_argument("--merge", type=Path, metavar="TODO_JSON", help="將已填寫的 todo.json 合併回詞典")
    group.add_argument("--coverage", action="store_true", help="顯示詞典覆蓋率與熱門漏字報告")
    parser.add_argument("--custom", action="store_true", help="搭配 --merge 使用，合併進 dict/custom.json")
    parser.add_argument("--dict", type=Path, default=DEFAULT_DICT)
    parser.add_argument("--custom-dict", type=Path, default=DEFAULT_CUSTOM)
    parser.add_argument("--missing", type=Path, default=DEFAULT_MISSING)
    parser.add_argument("--todo", type=Path, default=DEFAULT_TODO)
    args = parser.parse_args()

    if args.clean_missing:
        res = clean_missing(args.dict, args.custom_dict, args.missing, args.todo)
    elif args.merge:
        res = merge_todo(args.merge, args.dict, args.custom_dict, args.missing, into_custom=args.custom)
    else:
        res = compute_coverage(args.dict, args.custom_dict, args.missing)

    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
