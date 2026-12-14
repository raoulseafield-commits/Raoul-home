@echo off
title Update Mi TV
set "D=%LOCALAPPDATA%\MiTV"
if not exist "%D%" mkdir "%D%"
if exist "%~dp0box_ip.txt" if not exist "%D%\box_ip.txt" copy "%~dp0box_ip.txt" "%D%\box_ip.txt" >nul
if not exist "%D%\box_ip.txt" echo 192.168.3.2> "%D%\box_ip.txt"
echo Getting the newest installer...
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol='Tls12'; Invoke-WebRequest 'https://raw.githubusercontent.com/raoulseafield-commits/Raoul-home/main/installer/install_home.ps1' -OutFile '%D%\install_home.ps1'"
powershell -NoProfile -ExecutionPolicy Bypass -File "%D%\install_home.ps1"
echo.
echo ---- finished. You can keep this one file and double click it for every update ----
pause
