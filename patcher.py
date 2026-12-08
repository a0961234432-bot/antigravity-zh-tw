"""Patcher CLI for Antigravity 2.0 Traditional Chinese localization."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import asar_tool

PROJECT_DIR = Path(__file__).resolve().parent
RUNTIME_DIR = PROJECT_DIR / "runtime"
DICT_DIR = PROJECT_DIR / "dict"
DEFAULT_CONFIG_PATH = DICT_DIR / "config.json"
STATE_FILE = PROJECT_DIR / "state.json"
SHORTCUT_BACKUP_FILE = PROJECT_DIR / "shortcut_backup.json"

DEFAULT_TARGET = Path(os.path.expandvars(r"%LOCALAPPDATA%\Programs\antigravity\resources\app.asar"))
ANTIGRAVITY_EXE = Path(os.path.expandvars(r"%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe"))
DESKTOP_DIR = Path.home() / "Desktop"
START_MENU_DIR = Path(os.path.expandvars(r"%APPDATA%\Microsoft\Windows\Start Menu\Programs"))
TASKBAR_DIR = Path(
    os.path.expandvars(r"%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar")
)

PATCH_VERSION = "2.2.0"


class AntigravityRunningError(RuntimeError):
    """Raised when attempting to modify live app.asar while Antigravity.exe is running."""
MARKER_REL_PATH = "dist/i18n/zh-tw-marker.json"
MAIN_I18N_REL_PATH = "dist/i18n/mainI18n.js"

MAIN_BEGIN = "/* ANTIGRAVITY_ZH_TW_MAIN_BEGIN */"
MAIN_END = "/* ANTIGRAVITY_ZH_TW_MAIN_END */"
PRELOAD_BEGIN = "/* ANTIGRAVITY_ZH_TW_BEGIN */"
PRELOAD_END = "/* ANTIGRAVITY_ZH_TW_END */"


def _creation_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def is_antigravity_running() -> bool:
    if os.name != "nt":
        return False
    try:
        res = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq Antigravity.exe", "/NH"],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=_creation_flags(),
        )
        return "antigravity.exe" in (res.stdout or "").lower()
    except Exception:
        return False


def get_pythonw_path() -> Path:
    cand = Path(sys.executable).with_name("pythonw.exe")
    if cand.exists():
        return cand
    found = shutil.which("pythonw.exe")
    if found:
        return Path(found)
    return Path(sys.executable)


def read_marker(asar_path: Path) -> dict | None:
    if not asar_path.exists():
        return None
    try:
        if not asar_tool.has_asar_file(asar_path, MARKER_REL_PATH):
            return None
        raw = asar_tool.read_asar_file(asar_path, MARKER_REL_PATH).decode("utf-8")
        return json.loads(raw)
    except Exception:
        return None


def is_patched(asar_path: Path = DEFAULT_TARGET) -> bool:
    marker = read_marker(asar_path)
    return bool(marker and marker.get("tool") == "antigravity-zh-tw")


def compute_runtime_sha256(config_path: Path = DEFAULT_CONFIG_PATH) -> str:
    main_i18n_bytes = _build_main_i18n_js(config_path)
    preload_i18n_bytes = (RUNTIME_DIR / "preloadI18n.js").read_bytes()
    return hashlib.sha256(main_i18n_bytes + preload_i18n_bytes).hexdigest()


def is_patch_up_to_date(
    asar_path: Path = DEFAULT_TARGET,
    config_path: Path = DEFAULT_CONFIG_PATH,
) -> bool:
    marker = read_marker(asar_path)
    if not marker or marker.get("tool") != "antigravity-zh-tw":
        return False
    if marker.get("version") != PATCH_VERSION:
        return False
    expected_rt = compute_runtime_sha256(config_path)
    return marker.get("runtimeSha256") == expected_rt


def _strip_block(text: str, begin_marker: str, end_marker: str) -> str:
    pattern = re.compile(
        r"\r?\n?" + re.escape(begin_marker) + r".*?" + re.escape(end_marker) + r"\r?\n?",
        re.DOTALL,
    )
    return pattern.sub("\n", text).rstrip("\r\n")


def _inject_main_js(orig_main: str) -> str:
    cleaned = _strip_block(orig_main, MAIN_BEGIN, MAIN_END)
    hook = (
        f"{MAIN_BEGIN}\n"
        f'try {{ require("./i18n/mainI18n").initMainI18n(); }} catch (_agI18nErr) {{}}\n'
        f"{MAIN_END}\n"
    )
    m = re.search(r"""(['"]use strict['"];?\s*\r?\n)""", cleaned)
    if m:
        idx = m.end()
        return cleaned[:idx] + hook + cleaned[idx:]
    return hook + cleaned


def _build_main_i18n_js(config_path: Path) -> bytes:
    src = (RUNTIME_DIR / "mainI18n.js").read_text(encoding="utf-8")
    escaped = str(config_path).replace("\\", "\\\\").replace('"', '\\"')
    out = src.replace("__ANTIGRAVITY_I18N_CONFIG_PATH__", escaped)
    return out.encode("utf-8")


def _build_preload_js(orig_preload: str) -> bytes:
    cleaned = _strip_block(orig_preload, PRELOAD_BEGIN, PRELOAD_END)
    preload_i18n = (RUNTIME_DIR / "preloadI18n.js").read_text(encoding="utf-8").strip()
    combined = cleaned.rstrip() + "\n\n" + preload_i18n + "\n"
    return combined.encode("utf-8")


def _validate_js_syntax(files: dict[str, bytes]) -> None:
    node = shutil.which("node")
    if not node:
        return
    with tempfile.TemporaryDirectory(prefix="ag_i18n_check_") as td:
        for name, content in files.items():
            p = Path(td) / Path(name).name
            p.write_bytes(content)
            res = subprocess.run(
                [node, "--check", str(p)],
                capture_output=True,
                text=True,
                timeout=10,
                creationflags=_creation_flags(),
            )
            if res.returncode != 0:
                raise SyntaxError(f"node --check failed for {name}: {res.stderr.strip()}")


def _get_app_version(asar_path: Path) -> str:
    try:
        pkg = json.loads(asar_tool.read_asar_file(asar_path, "package.json").decode("utf-8"))
        return str(pkg.get("version", "unknown"))
    except Exception:
        return "unknown"


def _backup_path_for(target: Path) -> Path:
    return Path(str(target) + ".orig.bak")


def apply_patch(
    target: Path = DEFAULT_TARGET,
    config_path: Path = DEFAULT_CONFIG_PATH,
    dry_run: bool = False,
) -> dict:
    if not target.exists():
        raise FileNotFoundError(f"Target ASAR not found: {target}")
    if not dry_run and target.resolve() == DEFAULT_TARGET.resolve() and is_antigravity_running():
        raise AntigravityRunningError(
            "Antigravity.exe 目前正在執行中，app.asar 會被系統鎖定。請先完全關閉 Antigravity 再套用補丁。"
        )

    bak_path = _backup_path_for(target)
    currently_patched = is_patched(target)
    source_asar = target

    if not currently_patched:
        # Target is fresh or overwritten by official auto-update -> refresh backup.
        if not dry_run:
            shutil.copy2(target, bak_path)
    else:
        # Already patched: if backup exists and belongs to the same app version, build cleanly from backup.
        if bak_path.exists() and _get_app_version(bak_path) == _get_app_version(target):
            source_asar = bak_path

    orig_main = asar_tool.read_asar_file(source_asar, "dist/main.js").decode("utf-8")
    orig_preload = asar_tool.read_asar_file(source_asar, "dist/preload.js").decode("utf-8")

    new_main_bytes = _inject_main_js(orig_main).encode("utf-8")
    new_main_i18n_bytes = _build_main_i18n_js(config_path)
    new_preload_bytes = _build_preload_js(orig_preload)

    payload_digest = hashlib.sha256(new_main_bytes + new_main_i18n_bytes + new_preload_bytes).hexdigest()
    runtime_digest = compute_runtime_sha256(config_path)
    marker_obj = {
        "tool": "antigravity-zh-tw",
        "version": PATCH_VERSION,
        "appVersion": _get_app_version(source_asar),
        "configPath": str(config_path),
        "payloadSha256": payload_digest,
        "runtimeSha256": runtime_digest,
        "appliedAt": datetime.now(timezone.utc).isoformat(),
    }

    if currently_patched:
        old_marker = read_marker(target) or {}
        if (
            old_marker.get("version") == PATCH_VERSION
            and old_marker.get("payloadSha256") == payload_digest
            and old_marker.get("configPath") == str(config_path)
        ):
            return {
                "status": "already_patched",
                "target": str(target),
                "appVersion": old_marker.get("appVersion"),
            }

    updates = {
        "dist/main.js": new_main_bytes,
        MAIN_I18N_REL_PATH: new_main_i18n_bytes,
        "dist/preload.js": new_preload_bytes,
        MARKER_REL_PATH: (json.dumps(marker_obj, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
    }

    _validate_js_syntax(
        {
            "dist/main.js": new_main_bytes,
            MAIN_I18N_REL_PATH: new_main_i18n_bytes,
            "dist/preload.js": new_preload_bytes,
        }
    )

    if dry_run:
        return {
            "status": "dry_run_ok",
            "target": str(target),
            "appVersion": marker_obj["appVersion"],
            "payloadSha256": payload_digest,
        }

    orig_sha = asar_tool.sha256_file(bak_path if bak_path.exists() else source_asar)
    asar_tool.patch_asar_files(source_asar, target, updates)
    patched_sha = asar_tool.sha256_file(target)

    if target.resolve() == DEFAULT_TARGET.resolve():
        STATE_FILE.write_text(
            json.dumps(
                {
                    "target": str(target),
                    "backup": str(bak_path),
                    "appVersion": marker_obj["appVersion"],
                    "origSha256": orig_sha,
                    "patchedSha256": patched_sha,
                    "updatedAt": marker_obj["appliedAt"],
                },
                ensure_ascii=False,
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )

    return {
        "status": "patched",
        "target": str(target),
        "backup": str(bak_path),
        "appVersion": marker_obj["appVersion"],
        "origSha256": orig_sha,
        "patchedSha256": patched_sha,
    }


def restore_patch(target: Path = DEFAULT_TARGET) -> dict:
    bak_path = _backup_path_for(target)
    if not bak_path.exists():
        raise FileNotFoundError(f"Backup not found: {bak_path}")
    if target.resolve() == DEFAULT_TARGET.resolve() and is_antigravity_running():
        raise AntigravityRunningError(
            "Antigravity.exe 目前正在執行中，請先完全關閉 Antigravity 再還原。"
        )

    expected_sha = asar_tool.sha256_file(bak_path)
    fd, tmp_name = tempfile.mkstemp(prefix=".asar_restore_", dir=str(target.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        shutil.copy2(bak_path, tmp_path)
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise

    restored_sha = asar_tool.sha256_file(target)
    if restored_sha != expected_sha:
        raise IOError(f"SHA-256 mismatch after restore: {restored_sha} != {expected_sha}")

    return {
        "status": "restored",
        "target": str(target),
        "sha256": restored_sha,
    }


def _is_target_antigravity_shortcut(info: dict, launcher_path: Path) -> bool:
    target = os.path.normcase(os.path.normpath(info.get("TargetPath", "")))
    expected_exe = os.path.normcase(os.path.normpath(str(ANTIGRAVITY_EXE)))
    if target == expected_exe:
        return True
    args = info.get("Arguments", "")
    if launcher_path.name.lower() in args.lower():
        return True
    return False


def _scan_shortcut_candidates() -> list[tuple[str, Path]]:
    candidates: list[tuple[str, Path]] = []
    if DESKTOP_DIR.exists():
        for p in sorted(DESKTOP_DIR.glob("*Antigravity*.lnk")):
            candidates.append(("desktop", p))
        for sub in sorted(DESKTOP_DIR.iterdir()):
            if sub.is_dir():
                for p in sorted(sub.glob("*Antigravity*.lnk")):
                    candidates.append(("desktop", p))
    if START_MENU_DIR.exists():
        for p in sorted(START_MENU_DIR.rglob("*Antigravity*.lnk")):
            candidates.append(("startMenu", p))
    if TASKBAR_DIR.exists():
        for p in sorted(TASKBAR_DIR.glob("*Antigravity*.lnk")):
            candidates.append(("taskbar", p))
    return candidates


def discover_antigravity_shortcuts(candidates: list[tuple[str, Path]] | None = None) -> dict[str, Path]:
    """Discover Desktop (depth<=2), Start Menu, and Taskbar shortcuts targeting Antigravity 2.0."""
    launcher = PROJECT_DIR / "launcher.pyw"
    raw_list = candidates if candidates is not None else _scan_shortcut_candidates()
    discovered: dict[str, Path] = {}
    seen_paths: set[str] = set()

    for base_key, lnk_path in raw_list:
        norm_p = os.path.normcase(os.path.normpath(str(lnk_path)))
        if norm_p in seen_paths or not lnk_path.exists():
            continue
        seen_paths.add(norm_p)
        try:
            info = _read_shortcut_info(lnk_path)
        except Exception:
            continue
        if not _is_target_antigravity_shortcut(info, launcher):
            continue
        key = base_key
        if key in discovered:
            idx = 2
            while f"{base_key}_{idx}" in discovered:
                idx += 1
            key = f"{base_key}_{idx}"
        discovered[key] = lnk_path
    return discovered


def get_status(target: Path = DEFAULT_TARGET) -> dict:
    bak_path = _backup_path_for(target)
    marker = read_marker(target)
    backups = _load_shortcut_backups().get("shortcuts", {}) if SHORTCUT_BACKUP_FILE.exists() else {}
    return {
        "target": str(target),
        "exists": target.exists(),
        "appVersion": _get_app_version(target) if target.exists() else None,
        "patched": bool(marker and marker.get("tool") == "antigravity-zh-tw"),
        "patchVersion": marker.get("version") if marker else None,
        "expectedVersion": PATCH_VERSION,
        "upToDate": is_patch_up_to_date(target),
        "marker": marker,
        "backupExists": bak_path.exists(),
        "backupPath": str(bak_path),
        "currentSha256": asar_tool.sha256_file(target) if target.exists() else None,
        "antigravityRunning": is_antigravity_running(),
        "managedShortcuts": {k: {"path": v.get("path")} for k, v in backups.items()},
        "shortcutBackedUp": SHORTCUT_BACKUP_FILE.exists(),
    }


def _ps_quote(val: str) -> str:
    return "'" + val.replace("'", "''") + "'"


def _run_ps(script: str) -> str:
    res = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
        capture_output=True,
        text=True,
        timeout=15,
        creationflags=_creation_flags(),
    )
    if res.returncode != 0:
        raise RuntimeError(f"PowerShell error: {res.stderr.strip() or res.stdout.strip()}")
    return (res.stdout or "").strip()


def _read_shortcut_info(shortcut_path: Path) -> dict:
    read_cmd = (
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut("
        + _ps_quote(str(shortcut_path))
        + "); [PSCustomObject]@{TargetPath=$s.TargetPath;Arguments=$s.Arguments;"
        + "WorkingDirectory=$s.WorkingDirectory;IconLocation=$s.IconLocation;"
        + "Description=$s.Description} | ConvertTo-Json -Compress"
    )
    raw = _run_ps(read_cmd)
    return json.loads(raw) if raw else {}


def _write_shortcut(shortcut_path: Path, info: dict) -> None:
    write_cmd = (
        "$sh = New-Object -ComObject WScript.Shell; "
        f"$lnk = $sh.CreateShortcut({_ps_quote(str(shortcut_path))}); "
        f"$lnk.TargetPath = {_ps_quote(info.get('TargetPath', str(ANTIGRAVITY_EXE)))}; "
        f"$lnk.Arguments = {_ps_quote(info.get('Arguments', ''))}; "
        f"$lnk.WorkingDirectory = {_ps_quote(info.get('WorkingDirectory', str(ANTIGRAVITY_EXE.parent)))}; "
        f"$lnk.IconLocation = {_ps_quote(info.get('IconLocation', f'{ANTIGRAVITY_EXE},0'))}; "
        f"$lnk.Description = {_ps_quote(info.get('Description', ''))}; "
        "$lnk.Save()"
    )
    _run_ps(write_cmd)


def _load_shortcut_backups() -> dict:
    if not SHORTCUT_BACKUP_FILE.exists():
        return {"shortcuts": {}}
    raw = json.loads(SHORTCUT_BACKUP_FILE.read_text(encoding="utf-8"))
    if isinstance(raw, dict) and "shortcuts" in raw and isinstance(raw["shortcuts"], dict):
        return raw
    if isinstance(raw, dict) and "TargetPath" in raw:
        return {"shortcuts": {"desktop": raw}}
    return {"shortcuts": {}}


def install_shortcut(shortcut_path: Path | None = None) -> dict:
    targets = {"custom": shortcut_path} if shortcut_path is not None else discover_antigravity_shortcuts()
    backups = _load_shortcut_backups()
    pythonw = get_pythonw_path()
    launcher = PROJECT_DIR / "launcher.pyw"
    icon_loc = f"{ANTIGRAVITY_EXE},0"
    desc = "Antigravity - Agentic Desktop Application (繁體中文智慧啟動器)"

    updated: list[str] = []
    for key, lnk_path in targets.items():
        if not lnk_path.exists():
            if shortcut_path is not None:
                raise FileNotFoundError(f"Shortcut not found: {lnk_path}")
            continue

        # Match existing backup by path if key shifted across runs
        existing_match = any(
            os.path.normcase(os.path.normpath(v.get("path", ""))) == os.path.normcase(os.path.normpath(str(lnk_path)))
            for v in backups["shortcuts"].values()
        )
        if key not in backups["shortcuts"] and not existing_match:
            info = _read_shortcut_info(lnk_path)
            if info:
                backups["shortcuts"][key] = {**info, "path": str(lnk_path)}

        _write_shortcut(
            lnk_path,
            {
                "TargetPath": str(pythonw),
                "Arguments": f'"{launcher}"',
                "WorkingDirectory": str(PROJECT_DIR),
                "IconLocation": icon_loc,
                "Description": desc,
            },
        )
        updated.append(str(lnk_path))

    SHORTCUT_BACKUP_FILE.write_text(
        json.dumps(backups, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    return {
        "status": "shortcut_installed",
        "updated": updated,
        "targetPath": str(pythonw),
        "arguments": f'"{launcher}"',
        "iconLocation": icon_loc,
        "backupFile": str(SHORTCUT_BACKUP_FILE),
    }


def restore_shortcut(shortcut_path: Path | None = None) -> dict:
    if not SHORTCUT_BACKUP_FILE.exists():
        raise FileNotFoundError(f"Shortcut backup not found: {SHORTCUT_BACKUP_FILE}")
    backups = _load_shortcut_backups()["shortcuts"]
    restored: list[str] = []
    if shortcut_path is not None:
        info = next(
            (
                v
                for v in backups.values()
                if os.path.normcase(os.path.normpath(v.get("path", "")))
                == os.path.normcase(os.path.normpath(str(shortcut_path)))
            ),
            next(iter(backups.values()), None) if len(backups) == 1 else None,
        )
        if info and shortcut_path.parent.exists():
            _write_shortcut(shortcut_path, info)
            restored.append(str(shortcut_path))
        return {"status": "shortcut_restored", "restored": restored}

    for info in backups.values():
        p_str = info.get("path")
        if not p_str:
            continue
        lnk_path = Path(p_str)
        if lnk_path.parent.exists():
            _write_shortcut(lnk_path, info)
            restored.append(str(lnk_path))
    return {"status": "shortcut_restored", "restored": restored}


def main() -> int:
    parser = argparse.ArgumentParser(description="Antigravity 2.0 繁體中文化補丁工具")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--apply", action="store_true", help="套用繁體中文化補丁")
    group.add_argument("--restore", action="store_true", help="還原原廠 app.asar")
    group.add_argument("--status", action="store_true", help="檢視目前補丁狀態")
    group.add_argument("--install-shortcut", action="store_true", help="更新桌面捷徑為智慧啟動器")
    group.add_argument("--restore-shortcut", action="store_true", help="還原桌面原廠捷徑")
    parser.add_argument("--target", type=Path, default=DEFAULT_TARGET, help="指定目標 app.asar 路徑")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH, help="指定 config.json 路徑")
    parser.add_argument("--dry-run", action="store_true", help="僅檢查並驗證語法，不寫入檔案")
    args = parser.parse_args()

    try:
        if args.status:
            res = get_status(args.target)
        elif args.apply:
            res = apply_patch(args.target, config_path=args.config, dry_run=args.dry_run)
        elif args.restore:
            res = restore_patch(args.target)
        elif args.install_shortcut:
            res = install_shortcut()
        elif args.restore_shortcut:
            res = restore_shortcut()
        else:
            return 1
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0
    except AntigravityRunningError as exc:
        print(json.dumps({"status": "blocked_running", "message": str(exc)}, ensure_ascii=False, indent=2))
        return 2
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
