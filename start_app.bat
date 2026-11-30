@echo off
chcp 65001 >nul
cd /d "%~dp0"

python --version >nul 2>nul
if %errorlevel%==0 (
    python "%~dp0server.py"
    goto :end
)

py --version >nul 2>nul
if %errorlevel%==0 (
    py "%~dp0server.py"
    goto :end
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_server.ps1"

:end
pause
