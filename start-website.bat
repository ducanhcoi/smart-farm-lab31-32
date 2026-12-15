@echo off
cd /d "%~dp0"
echo ================================================
echo SMART FARM + LAB 3.2 - WEBSITE
echo ================================================
if not exist node_modules (
  echo Dang cai dat thu vien lan dau...
  call npm install
  if errorlevel 1 (
    echo.
    echo Cai dat that bai. Hay kiem tra Internet va Node.js.
    pause
    exit /b 1
  )
)
echo.
echo Dang khoi dong website...
call npm start
pause
