@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Antigravity 2.0 繁體中文化補丁 ===
python patcher.py --apply
if errorlevel 1 (
    echo.
    echo [提示] 若顯示 Antigravity.exe 正在執行中，請先從系統匣右鍵 Quit 結束程式後再重試。
    pause
    exit /b 1
)
echo.
echo [完成] 繁體中文化補丁已套用！現在可以開啟 Antigravity。
pause
