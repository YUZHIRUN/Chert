@echo off
setlocal
cd /d "%~dp0"
for /f "delims=" %%N in ('where node.exe') do (
  "%%N" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||a===22&&b>=12?0:1)" >nul 2>&1
  if not errorlevel 1 (
    set "PATH=%%~dpN;%PATH%"
    goto :ready
  )
)
if exist "node_modules\electron\dist\electron.exe" if exist "target\debug\chert-core.exe" if exist "dist-shell\main.cjs" if exist "dist\index.html" (
  start "" /D "%~dp0." "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." %*
  exit /b 0
)
echo Node.js 22.12+ is required to build Chert.
pause
exit /b 1
:ready
if not exist node_modules\electron\package.json (
  call npm ci
  if errorlevel 1 goto :failed
)
call npm start -- %*
if not errorlevel 1 exit /b 0
:failed
pause
exit /b 1
