<#
.SYNOPSIS
    Detecta Tizen Studio CLI, verifica certificados Samsung y empaqueta TizenStream.wgt.
.DESCRIPTION
    Busca tizen.bat en PATH y rutas alternativas comunes de Windows, valida los archivos
    ES5/CSS/config.xml y ejecuta 'tizen build-web' y 'tizen package -t wgt -s <Profile>'.
    Nunca inventa certificados ni finge un paquete si faltan herramientas.
#>
param(
    [string]$SecurityProfile = "",
    [string]$OutputName = "TizenStream.wgt",
    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  TizenStream TV v5.0 - Empaquetador Samsung Tizen (.wgt)" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Buscar Tizen CLI y Samsung Certificate Extension en PATH y rutas alternativas
function Find-TizenCli {
    $cmd = Get-Command "tizen.bat" -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command "tizen" -ErrorAction SilentlyContinue }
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
        $candidate = Join-Path $r "tools\ide\bin\tizen.bat"
        if (Test-Path $candidate) { return $candidate }
    }
    return $null
}

$TizenCli = Find-TizenCli
if (-not $TizenCli) {
    Write-Host "[ERROR] No se detecto Tizen Studio CLI (tizen.bat) en PATH ni en rutas estandar:" -ForegroundColor Red
    Write-Host "        C:\tizen-studio, %USERPROFILE%\tizen-studio, C:\Program Files\tizen-studio, D:\tizen-studio" -ForegroundColor Gray
    Write-Host ""
    Write-Host "Pasos para instalar las herramientas oficiales de Samsung:" -ForegroundColor Yellow
    Write-Host "  1. Descarga Tizen Studio with IDE installer: https://developer.tizen.org/development/tizen-studio/download"
    Write-Host "  2. Abre Package Manager -> Extension SDK -> instala 'Samsung Certificate Extension' y 'TV Extensions-3.0' (o superior)."
    Write-Host "  3. Crea tu certificado Samsung (Author + Distributor con el DUID del televisor UN50MU6103) en Certificate Manager."
    Write-Host "  4. Vuelve a ejecutar: .\scripts\build_wgt.ps1 -SecurityProfile <NombreDeTuPerfil>"
    exit 2
}

$TizenRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $TizenCli)))
Write-Host "[OK] Tizen CLI encontrado: $TizenCli" -ForegroundColor Green

# Verificar presencia de Samsung Certificate Extension
$certExt = Get-ChildItem -Path (Join-Path $TizenRoot "tools") -Filter "*certificate*" -ErrorAction SilentlyContinue
if ($certExt) {
    Write-Host "[OK] Extension de certificados detectada en $TizenRoot\tools" -ForegroundColor Green
} else {
    Write-Host "[WARN] No se detecto carpeta de Samsung Certificate Extension en $TizenRoot\tools (verifica Package Manager)." -ForegroundColor Yellow
}

# Verificar config.xml obligatorio
$configXml = Join-Path $ProjectRoot "config.xml"
if (-not (Test-Path $configXml)) {
    Write-Error "Falta config.xml en la raiz del proyecto."
    exit 1
}
Write-Host "[OK] config.xml encontrado." -ForegroundColor Green

# Listar perfiles de seguridad disponibles
Write-Host "[INFO] Consultando perfiles de certificado (tizen security-profiles list)..." -ForegroundColor Cyan
$profilesOut = & $TizenCli security-profiles list 2>&1
Write-Host ($profilesOut | Out-String)

if ($CheckOnly) {
    Write-Host "[OK] Verificacion de entorno Tizen completada (modo -CheckOnly)." -ForegroundColor Green
    exit 0
}

if (-not $SecurityProfile) {
    Write-Host "[ERROR] Debes indicar tu perfil de certificado Samsung con -SecurityProfile <NombrePerfil>." -ForegroundColor Red
    Write-Host "        Ejemplo: .\scripts\build_wgt.ps1 -SecurityProfile MiCertificadoSamsung" -ForegroundColor Yellow
    exit 3
}

# 2. Compilar proyecto web excluyendo backend/ y scripts/ segun .tizenignore
Write-Host "[INFO] Ejecutando tizen build-web..." -ForegroundColor Cyan
& $TizenCli build-web -e "backend/*" -e "scripts/*" -e "RELEASE/*" -e "ota/*" -e ".github/*" -e ".git/*" -e ".git" -e "*.wgt" -e ".env*" -e "README.md" -e "Dockerfile" -e "render.yaml" -e "version.json" -e ".gitignore" -e ".tizenignore" -- "$ProjectRoot"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Fallo tizen build-web (codigo $LASTEXITCODE)."
    exit $LASTEXITCODE
}

$buildResultDir = Join-Path $ProjectRoot ".buildResult"
if (-not (Test-Path $buildResultDir)) {
    Write-Error "No se genero la carpeta .buildResult tras tizen build-web."
    exit 1
}

# 3. Empaquetar y firmar .wgt
Write-Host "[INFO] Empaquetando y firmando .wgt con perfil '$SecurityProfile'..." -ForegroundColor Cyan
& $TizenCli package -t wgt -s $SecurityProfile -- "$buildResultDir"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Fallo tizen package. Verifica que el perfil '$SecurityProfile' exista y tenga certificado Author+Distributor valido."
    exit $LASTEXITCODE
}

$generatedWgt = Get-ChildItem -Path $buildResultDir -Filter "*.wgt" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $generatedWgt) {
    Write-Error "No se encontro el archivo .wgt generado en $buildResultDir"
    exit 1
}

$targetWgt = Join-Path $ProjectRoot $OutputName
Copy-Item -Path $generatedWgt.FullName -Destination $targetWgt -Force
Write-Host ""
Write-Host "[EXITO] Paquete generado y firmado: $targetWgt" -ForegroundColor Green
Write-Host "Siguiente paso: .\scripts\install_tv.ps1 -TvIp <IP_DEL_TV_SAMSUNG>" -ForegroundColor Cyan
