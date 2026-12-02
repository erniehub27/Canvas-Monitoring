@echo off
REM Builds the Windows installer: dist\USLS Secure Exam Browser Setup 1.0.0.exe   (needs Node.js 20+ from nodejs.org)
call npm install || goto :err
call npm run dist:win || goto :err
echo Done. The installer is in the dist folder.
exit /b 0
:err
echo BUILD FAILED
exit /b 1
