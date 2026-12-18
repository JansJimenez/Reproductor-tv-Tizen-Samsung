<#
.SYNOPSIS
    Supervisor (Watchdog) del backend TizenStream TV v6.0 con reinicio automatico ante fallos y rotacion de logs.
.DESCRIPTION
    Mantiene Uvicorn corriendo en 0.0.0.0:8000, captura caidas inesperadas y reinicia el proceso tras 5 segundos.
    NOTA: La PC debe permanecer encendida para que el televisor Samsung acceda al backend local.
#>
param(
    [int]$Port = 8000,
    [int]$RestartDelaySeconds = 5
)

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot
$LogsDir = Join-Path $ProjectRoot "backend\logs"
if (-not (Test-Path $LogsDir)) { New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null }
$WatchdogLog = Join-Path $LogsDir "watchdog.log"

function Write-WLog([string]$Msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Msg"
    Write-Host $line
    Add-Content -Path $WatchdogLog -Value $line -ErrorAction SilentlyContinue
    # Rotacion simple si supera 2 MB
    if ((Test-Path $WatchdogLog) -and ((Get-Item $WatchdogLog).Length -gt 2MB)) {
        Move-Item -Path $WatchdogLog -Destination "$WatchdogLog.1" -Force -ErrorAction SilentlyContinue
    }
}

$PythonCmd = $null
foreach ($c in @("python", "py")) {
    $found = Get-Command $c -ErrorAction SilentlyContinue
    if ($found) { $PythonCmd = $found.Source; break }
}
if (-not $PythonCmd) {
    $fb = "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"
    if (Test-Path $fb) { $PythonCmd = $fb }
}
if (-not $PythonCmd) {
    Write-WLog "[ERROR] Python no encontrado."
    exit 1
}

Write-WLog "[START] Watchdog iniciado para TizenStream TV v6.0 en puerto $Port (Python: $PythonCmd)"
while ($true) {
    $proc = Start-Process -FilePath $PythonCmd -ArgumentList "-m", "uvicorn", "backend.resolver_server:app", "--host", "0.0.0.0", "--port", "$Port" -WorkingDirectory $ProjectRoot -NoNewWindow -PassThru -Wait
    $exitCode = $proc.ExitCode
    Write-WLog "[WARN] Backend finalizo con codigo $exitCode. Reiniciando en $RestartDelaySeconds segundos..."
    Start-Sleep -Seconds $RestartDelaySeconds
}
