@echo off
rem The sessionhub command line tool for PowerShell and cmd.exe. Git Bash runs the file
rem "sessionhub" beside this one.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\sessionhub.exe" "%~dp0..\app\out\main\cli.js" %*
