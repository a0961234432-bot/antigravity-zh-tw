@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Antigravity 2.0 中文化覆蓋率報告 ===
python dict_tool.py --coverage
pause
