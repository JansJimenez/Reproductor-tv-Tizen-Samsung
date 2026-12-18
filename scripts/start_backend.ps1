<#
.SYNOPSIS
    Inicia el backend de TizenStream TV v5.0 en la red local (0.0.0.0:8000) y verifica dependencias.
.DESCRIPTION
    Comprueba Python, paquetes requeridos (requirements.txt), detecta IPs LAN reales para el
    televisor Samsung Tizen 3.0 y levanta FastAPI/Uvicorn sin usar localhost en el televisor.
#>
param(
    [int]$Port = 8000,
    [switch]$InstallDeps
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  TizenStream TV v5.0 - Inicio de Servidor Backend LAN" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Detectar Python
$PythonCmd = $null
foreach ($candidate in @("python", "py")) {
    $found = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($found) {
        $PythonCmd = $found.Source
        break
    }
}
if (-not $PythonCmd) {
    $fallbackPy = "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"
    if (Test-Path $fallbackPy) { $PythonCmd = $fallbackPy }
}
if (-not $PythonCmd) {
    Write-Error "Python 3.10+ no encontrado en el sistema. Instala Python desde https://www.python.org/"
    exit 1
}
Write-Host "[OK] Python detectado: $PythonCmd" -ForegroundColor Green

# 2. Verificar o instalar dependencias
if ($InstallDeps) {
    Write-Host "[INFO] Instalando dependencias desde backend\requirements.txt..." -ForegroundColor Yellow
    & $PythonCmd -m pip install -r "$ProjectRoot\backend\requirements.txt"
}

$checkCode = "import fastapi, uvicorn, httpx, bs4; print('DEPS_OK')"
$depCheck = & $PythonCmd -c $checkCode 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "[WARN] Faltan dependencias Python. Instalando automaticamente..." -ForegroundColor Yellow
    & $PythonCmd -m pip install -r "$ProjectRoot\backend\requirements.txt"
    if ($LASTEXITCODE -ne 0) {
        Write-Error "No se pudieron instalar las dependencias de backend\requirements.txt"
        exit 1
    }
}
Write-Host "[OK] Dependencias Python verificadas (fastapi, uvicorn, httpx, beautifulsoup4)." -ForegroundColor Green

# 3. Detectar IPs LAN reales (para configurar en Samsung Smart TV)
$lanIps = @()
try {
    $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
        $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" -and $_.InterfaceAlias -notlike "*Loopback*"
    }
    foreach ($ip in $ips) {
        if ($lanIps -notcontains $ip.IPAddress) { $lanIps += $ip.IPAddress }
    }
} catch {}

Write-Host ""
Write-Host "Direcciones para configurar en el Televisor Samsung (Ajustes -> Conexion Backend LAN):" -ForegroundColor White
if ($lanIps.Count -gt 0) {
    foreach ($ip in $lanIps) {
        Write-Host "  -> TV Samsung:    http://${ip}:${Port}" -ForegroundColor Green
        Write-Host "  -> Panel Admin:   http://${ip}:${Port}/admin" -ForegroundColor Yellow
    }
} else {
    Write-Host "  -> Ejecuta 'ipconfig' para ver tu IPv4 LAN y usa http://<TU_IP>:${Port}" -ForegroundColor Yellow
}
Write-Host "  -> Local PC:      http://127.0.0.1:${Port}/admin" -ForegroundColor Gray

# 4. Mostrar aviso sobre contrasena inicial del panel admin
$initPassFile = Join-Path $ProjectRoot "backend\.admin_initial_password.txt"
if (Test-Path $initPassFile) {
    Write-Host ""
    Write-Host "[SEGURIDAD] La contrasena generada del Panel Admin esta en: backend\.admin_initial_password.txt" -ForegroundColor Magenta
    Write-Host "            Cambiala en /admin o define ADMIN_PASSWORD en .env y borra ese archivo." -ForegroundColor Magenta
}

Write-Host ""
Write-Host "[INFO] Iniciando Uvicorn en 0.0.0.0:${Port} (Ctrl+C para detener)..." -ForegroundColor Cyan
& $PythonCmd -m uvicorn backend.resolver_server:app --host 0.0.0.0 --port $Port
