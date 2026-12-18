# TizenStream TV v7.0 — Plataforma Autónoma Híbrida (Samsung UN50MU6103 / Tizen 3.0)

Plataforma OTT/IPTV de nivel producción optimizada para **Samsung Smart TV (UN50MU6103, 2017 — Tizen 3.0 / Chromium 47)** a `1920x1080px` en **100% JavaScript ES5 puro** y **CSS Chrome 47** (sin Grid, sin `gap`, sin `var(--*)`), con arquitectura híbrida de **3 modos operativos** para funcionar **sin depender permanentemente de tu computadora**.

---

## 1. Arquitectura Híbrida de 3 Modos (Independencia de la PC)

Configurable en **Ajustes → Backend / Modo** (por defecto en **Automático**):

1. **Modo Autónomo (Sin PC encendida):**
   - El paquete `TizenStream.wgt` incluye [data/autonomous_catalog.json](data/autonomous_catalog.json) con canales, películas completas y series multi-episodio **previamente verificados** (cero claves privadas dentro del `.wgt`).
   - Reproduce directamente mediante **Samsung `webapis.avplay`** (sin CORS en Tizen 3.0), guarda favoritos, historial, progreso, último canal visto y numeración en `localStorage`, y permite importar actualizaciones desde una URL JSON estática remota (`remoteCatalogJsonUrl`).
2. **Modo Servidor Local (PC LAN — ej. `http://192.168.1.42:8000`):**
   - Cuando la PC está encendida, el TV sincroniza incrementalmente (`/api/export/autonomous-catalog?since=...`), refresca su caché local y habilita el panel `/admin`, validación FFprobe, proxy HLS/DASH y TMDB protegido.
   - Si apagas la PC, el televisor cae automáticamente al **Modo Autónomo** y reconecta cada 45 segundos cuando la PC vuelva a encenderse.
3. **Modo Remoto (Backend en la Nube — Opcional):**
   - Permite conectar una instancia desplegada con [Dockerfile](Dockerfile) o [render.yaml](render.yaml) (ej. `https://tu-backend.onrender.com`) ingresándola en **Ajustes → URL Backend Remoto**.

### ¿Qué funciona sin servidor y qué requiere backend?

| Funcionalidad | Modo Autónomo (TV solo) | Servidor Local o Nube |
| :--- | :---: | :---: |
| Reproducción directa HLS/DASH/MP4 vía Samsung AVPlay | **Sí** | **Sí** |
| Catálogo verificado incluido + URL JSON remota + caché local | **Sí** | **Sí** |
| Favoritos, Historial, Continuar viendo, Último canal, Control Parental | **Sí** | **Sí** |
| Zapping rápido, numeración personalizada, búsqueda local | **Sí** | **Sí** |
| Proxy HLS/MP4 para señales con cabeceras estrictas o pruebas en PC | No | **Sí** |
| Validación masiva con FFprobe 9.0.2 y Scheduler 24/7 | No | **Sí** |
| Clave TMDB protegida en servidor y enriquecimiento automático | No (o clave manual) | **Sí** |
| Panel Administrativo Web (`/admin`), backups SQLite, logs TV | No | **Sí** |

### Evaluación de Alternativas Gratuitas para Backend Remoto (Python / Catálogo)

| Proveedor | Plan Gratuito | Almacenamiento / Transferencia | Suspensión por Inactividad | Compatibilidad Python/Docker |
| :--- | :--- | :--- | :--- | :--- |
| **Oracle Cloud Always Free** | VM ARM/AMD permanente | 200 GB disco / 10 TB mes | **Ninguna (24/7)** | **Completa** (Python + FFprobe + SQLite persistente) |
| **Render.com (Free)** | Web Service Docker (`render.yaml`) | Disco efímero / 100 GB mes | **Sí** (tras 15 min; despierta en ~30–50s) | **Completa** (usa `Dockerfile` incluido) |
| **Hugging Face Spaces** | Docker Space (2 vCPU, 16 GB RAM) | Efímero / generosa | **Sí** (tras 48h sin tráfico) | **Completa** (Docker puerto 7860/8000) |
| **Fly.io** | Pay-as-you-go (pequeña cuota gratis legacy) | Volúmenes pequeños | Auto-stop configurable | **Completa** (Docker) |
| **GitHub Pages / Raw** | 100% gratuito (solo JSON estático) | 1 GB / 100 GB mes | **Ninguna** | Solo sirve `autonomous_catalog.json` para Modo Autónomo |

> No se ha contratado ningún servicio ni publicado ningún dato privado.

---

## 2. Compilar, Actualizar e Instalar en Samsung UN50MU6103

### Actualización en 1 comando (exporta catálogo autónomo + firma `.wgt` + instala por SDB):
```powershell
# Exportar catalogo autonomo verificado y firmar TizenStream.wgt (perfil SamsungTV)
.\scripts\update_app.ps1

# Mismo proceso + instalacion directa al televisor Samsung:
.\scripts\update_app.ps1 -TvIp <IP_DEL_TV_SAMSUNG>
```

### Pasos exactos para conectar el Samsung UN50MU6103 vía SDB:
1. Conecta el televisor Samsung y esta PC a la **misma red Wi-Fi o Ethernet**.
2. En el televisor abre **Apps**, presiona `1`, `2`, `3`, `4`, `5` en el control remoto.
3. Activa **Developer Mode**, ingresa la IP de esta PC (**`192.168.1.42`**) y **reinicia el televisor**.
4. Consulta la IP del televisor en *Configuración → Red → Estado de red* y ejecuta:
   ```powershell
   .\scripts\install_tv.ps1 -TvIp <IP_DEL_TV_SAMSUNG>
   ```

---

## 3. Operación del Backend Local (Opcional)

- **Inicio manual:** `.\scripts\start_backend.bat` o `.\scripts\start_backend.ps1`
- **Supervisor Watchdog:** `.\scripts\run_backend_watchdog.ps1`
- **Auto-arranque Windows (opcional):** `.\scripts\setup_autostart.ps1` (desactivar con `-Remove`)
- **Pruebas automatizadas (21 pruebas):** `python backend\test_suite.py`
- **Panel Admin:** `http://192.168.1.42:8000/admin` (clave en `ADMIN_PASSWORD` o `backend/.admin_initial_password.txt`).
