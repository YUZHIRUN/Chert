@echo off
start "" /D "%~dp0." "%~dp0target\debug\zed.exe" --user-data-dir "%~dp0target\chert-dev-profile" %*
