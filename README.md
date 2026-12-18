# TizenStream TV v10.1 — Plataforma OTT/IPTV para Samsung Smart TV (Tizen 3.0)

Aplicación web empaquetable (`.wgt`) y backend FastAPI/SQLite optimizada específicamente para **Samsung UN50MU6103 (2017 · Tizen OS 3.0 · Chromium 47 · 1920×1080 · Samsung AVPlay)**.

---

## Arquitectura Híbrida de Tres Modos

1. **Modo Autónomo (sin PC encendida):** funciona directamente desde el televisor con el catálogo verificado embebido en `data/autonomous_catalog.json` (`1,891` canales en español, `116` canales 24/7, `85` películas y `53` series/anime en español), actualización opcional desde JSON remoto (GitHub Actions OTA), búsqueda local, favoritos, historial y continuar viendo en `localStorage`.
2. **Modo Servidor Local (FastAPI + SQLite + FFprobe):** cuando la PC está encendida en la red local, habilita sincronización incremental, validación multimedia real con FFprobe, enriquecimiento TMDB (`es-MX` / `PE`), proxy seguro con validación TLS/SSRF y panel administrativo (`/admin`).
3. **Modo Servidor Remoto (HTTPS / Docker / Render):** admite un backend externo desplegado mediante `Dockerfile` y `render.yaml` sin exponer claves en el repositorio ni en el `.wgt`. El modo automático vuelve al modo autónomo sin interrumpir reproducciones directas si ningún servidor responde.

---

## Requisitos y Compatibilidad Estricta

- **Frontend 100% ES5 puro** (`js/*.js`): sin `const`/`let`, arrow functions, `async/await`, `fetch`, template literals ni módulos ES6.
- **CSS 100% compatible con Chromium 47** (`css/styles.css`): sin CSS Grid, sin flex `gap`, sin `var(--*)` y sin `backdrop-filter`.
- **Reproductor híbrido (`js/player.js`):** `webapis.avplay` como motor principal en Samsung TV (con guardas defensivas, `visibilitychange`, watchdog anti-congelamiento y recuperación escalonada en 6 niveles) y fallback `HTML5 + HLS.js 0.14.17 / dash.js 3.2.2` en navegador de escritorio.

---

## Endpoints Principales del Backend (`backend/resolver_server.py`)

### API Versionada (`/api/v1/*`)
- `GET /api/v1/movies` — Catálogo paginado de películas reproducibles (`page`, `page_size`, `genre`, `year`, `lang`, `sort`, `ETag`/`304`).
- `GET /api/v1/series` — Catálogo paginado de series/anime reproducibles (`ETag`/`304`).
- `GET /api/v1/content/{content_id}` — Detalles unificados y fuentes activas por identificador interno.
- `GET /api/v1/series/{series_id}/seasons` y `/episodes` — Estructura jerárquica de temporadas y episodios.
- `GET /api/v1/search?q=...` — Búsqueda unificada sin tildes ni mayúsculas (detección FTS5 + fallback normalizado) agrupada por tipo.
- `GET /api/v1/play/{content_id}` — Resolución segura de fuentes autorizadas por identificador interno (no acepta URLs arbitrarias).
- `GET /api/v1/providers` — Estado de proveedores y 13 adaptadores modulares registrados (`backend/adapters/`).
- `GET /api/v1/diagnostics` — Diagnóstico técnico seguro sin secretos ni credenciales.

### Endpoints de Compatibilidad Existentes
- `/api/health`, `/api/system/health`, `/api/client-config`, `/api/channels`, `/api/247/channels`, `/api/collections/dragon-ball`, `/api/export/autonomous-catalog`, `/api/playback-error`, `/api/stream-error`, `/api/proxy` (validación TLS estricta `verify=True` y comprobación SSRF en cada redirección), `/admin`.

---

## Ejecución Local del Backend

```powershell
python -m pip install -r backend/requirements.txt
# Configurar variables en .env (ver .env.example: ADMIN_PASSWORD, TMDB_API_KEY)
uvicorn backend.resolver_server:app --host 0.0.0.0 --port 8000
```

## Pruebas Automatizadas

```powershell
# 1. Auditoria ES5 + Chrome 47 CSS (0 errores)
# 2. Pruebas de regresion y seguridad del backend (34 pruebas)
python backend/test_suite.py

# 3. Pruebas automatizadas de frontend en navegador 1920x1080 (6 pruebas)
python scripts/test_frontend_suite.py
```

## Despliegue Remoto (Docker / Render / GitHub Actions)

- **Docker:** `docker build -t tizenstream-backend .` y `docker run -p 8000:8000 -e ADMIN_PASSWORD=... -e TMDB_API_KEY=... tizenstream-backend`.
- **Render:** importar el repositorio usando `render.yaml` y definir `ADMIN_PASSWORD` y `TMDB_API_KEY` como variables secretas en el panel.
- **GitHub Actions OTA:** `.github/workflows/update-remote-catalog.yml` actualiza y publica `data/autonomous_catalog.json` cada 6 horas usando únicamente `${{ secrets.TMDB_API_KEY }}`.

## Compilación, Firma e Instalación en Samsung UN50MU6103

```powershell
# Compilar y firmar preservando ID TizenStr01.TizenStreamTV y perfil SamsungTV
powershell -ExecutionPolicy Bypass -File scripts\build_wgt.ps1 -SecurityProfile SamsungTV -OutputName "RELEASE\TizenStream_UN50MU6103_V8_FINAL.wgt"

# Instalar in-place sin desinstalar (conserva favoritos, historial y configuraciones)
C:\tizen-studio\tools\sdb.exe connect 192.168.1.41:26101
C:\tizen-studio\tools\ide\bin\tizen.bat install -n TizenStream_UN50MU6103_V8_FINAL.wgt -t UN50MU6103 -- "c:\Users\jans7\OneDrive\Documentos\tizen-streaming-tv\RELEASE"
C:\tizen-studio\tools\ide\bin\tizen.bat run -p TizenStr01.TizenStreamTV -t UN50MU6103
```

## Procedimiento de Recuperación de la Versión Anterior

1. **Base de datos SQLite:** restaurar el respaldo automático creado antes de la depuración (`backend/backups/tizenstream_pre_v10_1797201513.db`) copiándolo sobre `backend/tizenstream.db` o mediante `POST /api/admin/backups/restore`.
2. **Reactivación selectiva sin restaurar todo:** la depuración v10.0 es no destructiva (`enabled = 0`); cualquier película o serie puede reactivarse con `UPDATE movies SET enabled = 1 WHERE id = '...'`.


---

## Sistema de Actualizaciones OTA (v10.2.0)

TizenStream TV v10.2.0 incorpora un gestor de actualizaciones Over-The-Air (`js/updater.js`, `window.TizenStream.UpdateManager`) 100% ES5 compatible con Samsung UN50MU6103 (Tizen 3.0 / Chromium 47):

- **Canal de distribución:** GitHub Releases + manifiesto remoto `version.json` sobre HTTPS (`version`, `min_compatible_version`, `release_date`, `changelog`, `update_type`, `download_url`, `download_size_bytes`, `sha256`, `signature`, `components`).
- **Comprobación automática y manual:** verifica al iniciar la aplicación y cada **6 horas** mientras permanezca abierta, sin interrumpir nunca una reproducción activa (si el usuario está viendo un canal o episodio, el aviso se pospone hasta que termina la reproducción). También incluye el botón **"Buscar actualizaciones"** en **Configuración → Diagnóstico** y en **Información del Sistema**.
- **Notificación navegable por control remoto:** muestra el modal `"Hay una actualización pendiente. ¿Deseas actualizar ahora?"` con versión instalada, nueva versión, tamaño, lista de novedades y los botones **`Actualizar ahora`** y **`Más tarde`**.
- **Proceso seguro en 9 pasos:** verificación de red, cuota `localStorage`, descarga con progreso `%`, validación **SHA-256 en ES5 puro** + verificación de firma digital `SHA256-MANIFEST-SIG-V1`, punto de restauración (`ts_ota_backup_v10`), aplicación atómica, **rollback automático** ante cualquier fallo y preservación estricta de favoritos, historial, progreso de episodios y configuración.
- **Limitación técnica de Samsung Tizen 3.0 (documentada honestamente):** las aplicaciones web `.wgt` en Tizen 3.0 no tienen permiso para autoinstalar otro `.wgt` (el privilegio `packagemanager.admin` está reservado a aplicaciones de plataforma firmadas por Samsung). Por ello, la arquitectura OTA híbrida actualiza automáticamente sobre HTTPS el catálogo verificado, configuración remota, estilos CSS y traducciones, mientras que las actualizaciones del paquete base `.wgt` (cambios en JS/AVPlay/config.xml) se instalan mediante el procedimiento autorizado `sdb` / `tizen install`.
- **Workflow CI/CD:** `.github/workflows/release-ota.yml` (`workflow_dispatch`, sin publicación automática no autorizada) audita ES5/CSS, corre pruebas backend, calcula SHA-256 y firma canónica, genera `version.json` y prepara un borrador (`draft`) en GitHub Releases.

---

## Lista de Verificación Física (Samsung UN50MU6103 — AVPlay)

Las pruebas automatizadas de backend (`34/34`), frontend (`6/6`) y OTA (`11/11`) se ejecutaron en entorno controlado. Antes de validar una nueva versión en uso diario, comprueba físicamente en el televisor:

1. **Instalación conservando datos:** instalar `RELEASE/TizenStream_UN50MU6103_V8_FINAL.wgt` sin desinstalar la versión previa y confirmar `v10.2.0` en la esquina inferior izquierda y en **Configuración → Diagnóstico**, verificando que favoritos, historial y progreso siguen intactos.
2. **Reproducción AVPlay HLS en vivo (Perú y Latam):** abrir un canal de Perú y uno de Latinoamérica; comprobar arranque, cambio de canal con `CH+`/`CH-` y tecla `Return`.
3. **Reproducción AVPlay MP4 / VOD:** abrir una película (p. ej. Dragon Ball Z) y un episodio de serie; comprobar avance/retroceso (`Rewind`/`FastForward`), guardado de progreso (`Continuar viendo`) y marca `✓ Visto`.
4. **Control de calidad y pistas de audio/subtítulos:** pulsar `OK` durante la reproducción para abrir el OSD y probar los botones **Calidad** e **Idioma**.
5. **Recuperación ante microcortes:** simular desconexión breve de red y verificar que el watchdog AVPlay reconecta sin congelar el televisor.
6. **Comprobación OTA manual:** ir a **Configuración → Diagnóstico**, pulsar **Buscar actualizaciones** con el control remoto y verificar la respuesta sin errores.
