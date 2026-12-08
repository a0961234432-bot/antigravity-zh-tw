"""No-console smart launcher for Antigravity 2.0 (auto-repatches after updates)."""

from __future__ import annotations

import logging
import subprocess
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent
if str(PROJECT_DIR) not in sys.path:
    sys.path.insert(0, str(PROJECT_DIR))

import patcher  # noqa: E402

LOG_FILE = PROJECT_DIR / "launcher.log"


def _setup_logger() -> logging.Logger:
    logger = logging.getLogger("antigravity_zh_tw_launcher")
    logger.setLevel(logging.INFO)
    if not logger.handlers:
        handler = RotatingFileHandler(LOG_FILE, maxBytes=256 * 1024, backupCount=1, encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
        logger.addHandler(handler)
    return logger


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

    exe = patcher.ANTIGRAVITY_EXE
    if not exe.exists():
        logger.error("Antigravity.exe not found at %s", exe)
        return 1

    subprocess.Popen(
        [str(exe), *sys.argv[1:]],
        cwd=str(exe.parent),
        close_fds=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
