"""No-console smart launcher for Antigravity 2.0 (auto-repatches zh-TW & Aurora FX + launches Window Halo)."""

from __future__ import annotations

import importlib.util
import logging
import subprocess
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent
if str(PROJECT_DIR) not in sys.path:
    sys.path.insert(0, str(PROJECT_DIR))

import patcher  # noqa: E402

AURORA_FX_DIR = Path(r"A:\Gemini antigravity\antigravity-aurora-fx")
AURORA_HALO_EXE = AURORA_FX_DIR / "window-halo" / "AuroraWindowHalo.exe"
LOG_FILE = PROJECT_DIR / "launcher.log"


def _setup_logger() -> logging.Logger:
    logger = logging.getLogger("antigravity_zh_tw_launcher")
    logger.setLevel(logging.INFO)
    if not logger.handlers:
        handler = RotatingFileHandler(LOG_FILE, maxBytes=256 * 1024, backupCount=1, encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
        logger.addHandler(handler)
    return logger


def _load_aurora_patcher():
    """Load antigravity-aurora-fx patcher in isolation so asar_tool never collides."""
    asar_spec = importlib.util.spec_from_file_location(
        "aurora_asar_tool", AURORA_FX_DIR / "asar_tool.py"
    )
    patcher_spec = importlib.util.spec_from_file_location(
        "aurora_fx_patcher", AURORA_FX_DIR / "patcher.py"
    )
    if asar_spec is None or asar_spec.loader is None or patcher_spec is None or patcher_spec.loader is None:
        return None

    aurora_asar = importlib.util.module_from_spec(asar_spec)
    asar_spec.loader.exec_module(aurora_asar)

    prev_asar = sys.modules.get("asar_tool")
    sys.modules["asar_tool"] = aurora_asar
    try:
        aurora_patcher = importlib.util.module_from_spec(patcher_spec)
        patcher_spec.loader.exec_module(aurora_patcher)
        aurora_patcher.asar_tool = aurora_asar
        return aurora_patcher
    finally:
        if prev_asar is not None:
            sys.modules["asar_tool"] = prev_asar
        else:
            sys.modules.pop("asar_tool", None)


def _ensure_aurora_halo(logger: logging.Logger) -> None:
    if not AURORA_HALO_EXE.exists():
        return
    try:
        subprocess.Popen(
            [str(AURORA_HALO_EXE)],
            cwd=str(AURORA_HALO_EXE.parent),
            close_fds=True,
        )
        logger.info("Launched AuroraWindowHalo.exe (single-instance Mutex guarded).")
    except Exception as exc:
        logger.exception("Failed to launch AuroraWindowHalo.exe (fail-open): %s", exc)


def main() -> int:
    logger = _setup_logger()
    try:
        if not patcher.is_patch_up_to_date(patcher.DEFAULT_TARGET):
            if patcher.is_antigravity_running():
                logger.info("app.asar needs patching/upgrade, but Antigravity.exe is already running; skipping.")
            else:
                logger.info("app.asar is unpatched or outdated; applying zh-TW v%s patch...", patcher.PATCH_VERSION)
                res = patcher.apply_patch(patcher.DEFAULT_TARGET)
                logger.info("Patch result: %s", res.get("status"))
        else:
            logger.debug("app.asar already patched; launching directly.")
    except Exception as exc:
        logger.exception("Auto-patch failed (fail-open launching Antigravity anyway): %s", exc)

    if AURORA_FX_DIR.exists():
        try:
            aurora_patcher = _load_aurora_patcher()
            if aurora_patcher is not None:
                st = aurora_patcher.status(patcher.DEFAULT_TARGET)
                needs_aurora = (not st.get("auroraPatched")) or (
                    st.get("auroraVersion") != aurora_patcher.PATCH_VERSION
                )
                if needs_aurora:
                    if patcher.is_antigravity_running():
                        logger.info("Aurora FX needs patching, but Antigravity.exe is already running; skipping.")
                    else:
                        logger.info("Applying Aurora FX v%s patch...", aurora_patcher.PATCH_VERSION)
                        res = aurora_patcher.apply(patcher.DEFAULT_TARGET)
                        logger.info("Aurora FX result: %s", res.get("status"))
        except Exception as exc:
            logger.exception("Aurora FX auto-patch failed (fail-open launching anyway): %s", exc)

    exe = patcher.ANTIGRAVITY_EXE
    if not exe.exists():
        logger.error("Antigravity.exe not found at %s", exe)
        return 1

    subprocess.Popen(
        [str(exe), *sys.argv[1:]],
        cwd=str(exe.parent),
        close_fds=True,
    )
    _ensure_aurora_halo(logger)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
