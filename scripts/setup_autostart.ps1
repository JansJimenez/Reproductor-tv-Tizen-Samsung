<#
.SYNOPSIS
    Configura (o desinstala) el inicio automatico del backend TizenStream TV v6.0 en Windows (con autorizacion del propietario).
.DESCRIPTION
    Crea una tarea en el Programador de Tareas de Windows al iniciar sesion del usuario actual
    (sin requerir permisos elevados de Administrador) ejecutando scripts\run_backend_watchdog.ps1.
    Use -Remove para eliminar la tarea de inicio automatico.
#>
param(
    [int]$Port = 8000,
    [switch]$Remove
)

$ErrorActionPreference = "Stop"
$TaskName = "TizenStreamTV_Backend_v6"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$WatchdogScript = Join-Path $ProjectRoot "scripts\run_backend_watchdog.ps1"

if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "[OK] Tarea de inicio automatico '$TaskName' eliminada." -ForegroundColor Yellow
    exit 0
}

Write-Host "Configurando inicio automatico del backend TizenStream TV v6.0..." -ForegroundColor Cyan
Write-Host "IMPORTANTE: Esta computadora debera permanecer encendida mientras el televisor Samsung use funciones del backend." -ForegroundColor Yellow

$action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File `"$WatchdogScript`" -Port $Port" `
    -WorkingDirectory $ProjectRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "TizenStream TV v6.0 Backend LAN Watchdog" -Force | Out-Null
Write-Host "[OK] Inicio automatico registrado en Programador de Tareas ('$TaskName')." -ForegroundColor Green
Write-Host "     Para desactivarlo en cualquier momento: .\scripts\setup_autostart.ps1 -Remove" -ForegroundColor Gray
