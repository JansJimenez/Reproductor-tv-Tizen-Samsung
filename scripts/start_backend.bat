@echo off
title TizenStream TV v5.0 - Backend LAN
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_backend.ps1"
pause
