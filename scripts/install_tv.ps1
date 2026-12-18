<#
.SYNOPSIS
    Conecta por SDB al Samsung Smart TV (UN50MU6103 / Tizen 3.0) e instala o actualiza TizenStream.wgt.
.DESCRIPTION
    Detecta sdb.exe y tizen.bat en PATH o rutas alternativas, conecta al TV en Modo Desarrollador,
    muestra el DUID del televisor y realiza la instalacion del paquete .wgt firmado.
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$TvIp,
    [string]$WgtPath = "",
    [switch]$DuidOnly
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
if (-not $WgtPath) {
    $WgtPath = Join-Path $ProjectRoot "TizenStream.wgt"
}

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  TizenStream TV v5.0 - Instalador Samsung Smart TV (SDB)" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

function Find-Tool([string]$FileName, [string]$SubPath) {
    $cmd = Get-Command $FileName -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $roots = @(
        $env:TIZEN_STUDIO_HOME,
        "C:\tizen-studio",
        "$env:USERPROFILE\tizen-studio",
        "C:\Program Files\tizen-studio",
        "C:\Program Files (x86)\tizen-studio",
        "D:\tizen-studio",
        "E:\tizen-studio"
    )
    foreach ($r in $roots) {
        if (-not $r) { continue }
        $cand = Join-Path $r $SubPath
        if (Test-Path $cand) { return $cand }
    }
    return $null
}

$SdbExe = Find-Tool "sdb.exe" "tools\sdb.exe"
$TizenCli = Find-Tool "tizen.bat" "tools\ide\bin\tizen.bat"

if (-not $SdbExe) {
    Write-Host "[ERROR] No se encontro sdb.exe (Smart Development Bridge). Instala Tizen Studio primero." -ForegroundColor Red
    exit 2
}
Write-Host "[OK] SDB encontrado: $SdbExe" -ForegroundColor Green

# 1. Conectar al televisor
Write-Host "[INFO] Conectando con televisor Samsung en ${TvIp}:26101 ..." -ForegroundColor Cyan
& $SdbExe connect "${TvIp}:26101"
Start-Sleep -Seconds 2

$devices = & $SdbExe devices
Write-Host ($devices | Out-String)

$targetLine = $devices | Where-Object { $_ -match $TvIp } | Select-Object -First 1
if (-not $targetLine) {
    Write-Host "[ERROR] No se pudo conectar al televisor en $TvIp." -ForegroundColor Red
    Write-Host "Verifica en el Samsung UN50MU6103:" -ForegroundColor Yellow
    Write-Host "  1. Abre Apps -> presiona 1, 2, 3, 4, 5 en el control remoto."
    Write-Host "  2. Activa Developer Mode -> ingresa la IP de esta PC -> reinicia el TV."
    Write-Host "  3. Asegura que PC y TV esten en la misma red Wi-Fi / Ethernet."
    exit 3
}

# Obtener DUID (util para crear el certificado Distributor en Tizen Studio)
$parts = ($targetLine.Trim() -split "\s+")
$deviceSerial = $parts[0]
$deviceName = if ($parts.Length -ge 3) { $parts[2] } else { $deviceSerial }
Write-Host "[OK] Televisor conectado: $deviceSerial ($deviceName)" -ForegroundColor Green
$duid = & $SdbExe -s $deviceSerial capability 2>&1 | Select-String -Pattern "duid"
if ($duid) {
    Write-Host "[INFO] $duid" -ForegroundColor Yellow
}

if ($DuidOnly) {
    exit 0
}

if (-not (Test-Path $WgtPath)) {
    Write-Host "[ERROR] No existe el paquete $WgtPath." -ForegroundColor Red
    Write-Host "        Generalo primero con: .\scripts\build_wgt.ps1 -SecurityProfile <TuPerfil>" -ForegroundColor Yellow
    exit 4
}

# 2. Instalar o actualizar paquete .wgt
if ($TizenCli) {
    Write-Host "[INFO] Instalando $WgtPath con tizen install en $deviceName ..." -ForegroundColor Cyan
    $wgtDir = Split-Path -Parent $WgtPath
    $wgtName = Split-Path -Leaf $WgtPath
    & $TizenCli install -n $wgtName -t $deviceName -- "$wgtDir"
} else {
    Write-Host "[INFO] Instalando $WgtPath con sdb install..." -ForegroundColor Cyan
    & $SdbExe -s $deviceSerial install "$WgtPath"
}

if ($LASTEXITCODE -ne 0) {
    Write-Error "Fallo la instalacion en el televisor (codigo $LASTEXITCODE). Revisa que el DUID del TV este incluido en tu certificado Distributor."
    exit $LASTEXITCODE
}

Write-Host "[EXITO] TizenStream TV v5.0 instalado/actualizado correctamente en $TvIp." -ForegroundColor Green
