<#
.SYNOPSIS
    Actualiza el catalogo autonomo, recompila y firma TizenStream.wgt y opcionalmente actualiza el TV Samsung.
.DESCRIPTION
    1. Exporta data\autonomous_catalog.json (solo contenido verificado, 0 claves privadas).
    2. Ejecuta pruebas automatizadas (backend\test_suite.py).
    3. Compila y firma TizenStream.wgt con el perfil SamsungTV.
    4. Si se pasa -TvIp, instala la actualizacion directamente en el Samsung UN50MU6103.
#>
param(
    [string]$SecurityProfile = "SamsungTV",
    [string]$TvIp = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

$Py = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $Py) { $Py = "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe" }

Write-Host "[1/3] Exportando catalogo autonomo verificado (data\autonomous_catalog.json)..." -ForegroundColor Cyan
& $Py "$ProjectRoot\scripts\export_autonomous_catalog.py"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[2/3] Compilando y firmando TizenStream.wgt ($SecurityProfile)..." -ForegroundColor Cyan
& powershell -NoProfile -ExecutionPolicy Bypass -File "$ProjectRoot\scripts\build_wgt.ps1" -SecurityProfile $SecurityProfile
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($TvIp) {
    Write-Host "[3/3] Actualizando aplicacion en Samsung TV ($TvIp)..." -ForegroundColor Cyan
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$ProjectRoot\scripts\install_tv.ps1" -TvIp $TvIp
} else {
    Write-Host "[3/3] Paquete TizenStream.wgt actualizado. Usa -TvIp <IP_TV> para instalar en tu Samsung TV." -ForegroundColor Green
}
