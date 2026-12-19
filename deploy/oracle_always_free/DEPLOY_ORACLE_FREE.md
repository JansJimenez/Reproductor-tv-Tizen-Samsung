# Despliegue Remoto Gratuito en Oracle Cloud Always Free (FastAPI + FFmpeg + HTTPS)

Esta guía despliega el backend **FastAPI + SQLite + FFmpeg** de TizenStream TV en una VM **Always Free (Ampere ARM — 2 OCPU / 12 GB RAM / 200 GB disco / 10 TB tráfico mensual gratis)** para que tu Samsung UN50MU6103 funcione 24/7 con tu laptop apagada y sin generar cargos.

## 1. Crear la VM Always Free (0 cargos)
1. Crea tu cuenta en https://www.oracle.com/cloud/free/ (no contrates instancias fuera de la etiqueta **Always Free Eligible**).
2. Crea una instancia **Compute → Instances → Create Instance**:
   - **Image:** Ubuntu 22.04 / 24.04 Minimal (aarch64).
   - **Shape:** `VM.Standard.A1.Flex` (`Always Free-eligible`), **2 OCPU, 12 GB RAM**.
   - **Boot Volume:** 50 GB (dentro de los 200 GB gratuitos).
3. En **Networking → Virtual Cloud Networks → Security List**, abre puertos TCP `80` y `443` (además de `22` para SSH).

## 2. Instalar Docker y Clonar el Repositorio
Conéctate por SSH a la VM:
```bash
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 git ufw
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw --force enable
git clone https://github.com/JansJimenez/Reproductor-tv-Tizen-Samsung.git
cd Reproductor-tv-Tizen-Samsung/deploy/oracle_always_free
```

## 3. Configurar Variables Seguras (Fuera de Git)
Crea un archivo `.env` local en `deploy/oracle_always_free/.env`:
```env
DOMAIN=tu-subdominio.duckdns.org
ADMIN_PASSWORD=TuPasswordFuerteUnico2026!
TMDB_API_KEY=tu_clave_tmdb_v3_opcional
```
> *Tip gratuito:* puedes usar un subdominio gratuito de **DuckDNS** (`https://www.duckdns.org`) apuntando a la IP pública de tu VM Oracle para que Caddy emita automáticamente el certificado HTTPS **TLS 1.2+** aceptado por Samsung Tizen 3.0.

## 4. Levantar FastAPI + FFmpeg + Caddy HTTPS
```bash
sudo docker compose up -d --build
curl -s https://tu-subdominio.duckdns.org/api/v1/remux/capabilities
```
Debes recibir `{"ok": true, "ffmpeg_available": true, ...}`.

## 5. Conectar desde tu Samsung UN50MU6103 (Sin Laptop)
1. En el televisor, abre **Configuración → Resolver / Proxy**.
2. Selecciona modo **`Remoto`** e ingresa `https://tu-subdominio.duckdns.org` en **Backend Remoto**.
3. Pulsa **Probar Conexión** y guarda. A partir de ese momento el televisor usará FastAPI + FFmpeg + sincronización incremental 24/7 con tu laptop apagada.
