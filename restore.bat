@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === 還原 Antigravity 2.0 原廠英文介面 ===
python patcher.py --restore
if errorlevel 1 (
    echo.
    echo [失敗] 無法還原 app.asar，請確認已完全關閉 Antigravity.exe。
    pause
    exit /b 1
)
echo.
set /p RESTORE_LNK="是否同時還原 Antigravity 捷徑？[y/N]: "
if /i "%RESTORE_LNK%"=="y" (
    python patcher.py --restore-shortcut
)
echo [完成] 已還原。
pause
