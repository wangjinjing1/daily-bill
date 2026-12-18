@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-apk.ps1" %*
set EXIT_CODE=%ERRORLEVEL%
echo.
if %EXIT_CODE% NEQ 0 (
  echo Build failed with exit code %EXIT_CODE%.
) else (
  echo Build completed. Check "%~dp0output" for the APK.
)
pause
exit /b %EXIT_CODE%
