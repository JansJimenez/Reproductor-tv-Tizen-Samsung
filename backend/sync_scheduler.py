"""
sync_scheduler.py - Programador de Sincronizacion Automatica en Segundo Plano
Frecuencias configurables (en backend/database.py app_settings):
- Canales en vivo: cada 6 horas
- Verificacion de transmisiones por lotes: cada 30 minutos
- Peliculas / Series: cada 24 horas
- Programacion EPG: cada 6 horas
- Metadatos / Logotipos: cada 48 horas
"""

import asyncio
import time
from typing import Any, Dict, Optional

try:
    from backend import database as db, media_validator, source_engine as engine, tmdb_matcher
    from backend.adapters import registry as adapter_registry
except ImportError:
    import database as db  # type: ignore
    import media_validator  # type: ignore
    import source_engine as engine  # type: ignore
    import tmdb_matcher  # type: ignore
    from adapters import registry as adapter_registry  # type: ignore

_SCHEDULER_TASK: Optional[asyncio.Task] = None
_STOP_EVENT: Optional[asyncio.Event] = None
_LAST_RUN: Dict[str, float] = {
    "live_channels": 0.0,
    "stream_health": 0.0,
    "movies": 0.0,
    "series": 0.0,
    "epg": 0.0,
    "metadata": 0.0,
}


def get_frequencies() -> Dict[str, int]:
    saved = db.get_setting("sync_frequencies", None)
    base = dict(db.DEFAULT_SYNC_FREQUENCIES)
    if isinstance(saved, dict):
        for k in base:
            if k in saved:
                try:
                    base[k] = max(0, int(saved[k]))
                except Exception:
                    pass
    return base


def get_scheduler_status() -> Dict[str, Any]:
    return {
        "running": _SCHEDULER_TASK is not None and not _SCHEDULER_TASK.done(),
        "frequencies": get_frequencies(),
        "last_run": dict(_LAST_RUN),
    }


async def run_job_now(job_type: str) -> Dict[str, Any]:
    """Ejecuta manualmente una tarea usando el registro modular de adaptadores y conservando el ultimo catalogo valido."""
    providers = [p for p in db.list_providers() if p.get("enabled")]
    now = time.time()

    if job_type == "live_channels":
        total_proc = 0
        total_add = 0
        for p in providers:
            if p["type"] in ("m3u", "iptv_org_api"):
                adp = adapter_registry.get_adapter(p["type"])
                if adp:
                    res = await adp.sync(p)
                    total_proc += int(res.get("processed", 0))
                    total_add += int(res.get("added", 0))
        _LAST_RUN["live_channels"] = now
        return {"ok": True, "job": job_type, "processed": total_proc, "added": total_add}

    if job_type == "stream_health":
        res = await media_validator.run_progressive_validation(batch_size=80, concurrency=12)
        _LAST_RUN["stream_health"] = now
        return res

    if job_type in ("movies", "series"):
        total_add = 0
        vod_types = ("archive_api", "nasa_api", "peertube_api", "sepiasearch_api", "jellyfin_api", "emby_api", "plex_api", "xtream_api", "m3u_vod", "json_catalog")
        for p in providers:
            if p["type"] in vod_types:
                sec = (p.get("config") or {}).get("section") or p.get("content_type") or "movies"
                if (job_type == "movies" and sec in ("movies", "mixed")) or (job_type == "series" and sec in ("series", "anime", "mixed")):
                    adp = adapter_registry.get_adapter(p["type"])
                    if adp:
                        res = await adp.sync(p)
                        total_add += int(res.get("added", 0))
        if total_add > 0:
            db.save_catalog_snapshot()
            db.backup_database("sync")
        _LAST_RUN[job_type] = now
        return {"ok": True, "job": job_type, "added": total_add}

    if job_type == "epg":
        total_prog = 0
        for p in providers:
            if p["type"] == "xmltv":
                adp = adapter_registry.get_adapter("xmltv")
                if adp:
                    res = await adp.sync(p)
                    total_prog += int(res.get("programmes", 0))
        _LAST_RUN["epg"] = now
        return {"ok": True, "job": "epg", "programmes": total_prog}

    if job_type == "metadata":
        lang = db.get_setting("preferred_lang", "es-MX")
        res = await tmdb_matcher.enrich_catalog_with_tmdb(max_items=30, language=lang)
        _LAST_RUN["metadata"] = now
        return res

    return {"ok": False, "error": f"Tipo de trabajo no soportado: {job_type}"}


async def _loop() -> None:
    assert _STOP_EVENT is not None
    # Esperar 20 segundos tras el arranque para no interferir con el inicio rapido
    try:
        await asyncio.wait_for(_STOP_EVENT.wait(), timeout=20.0)
        return
    except asyncio.TimeoutError:
        pass

    while not _STOP_EVENT.is_set():
        try:
            freqs = get_frequencies()
            now = time.time()

            health_sec = freqs["stream_health_minutes"] * 60
            if health_sec > 0 and (now - _LAST_RUN["stream_health"]) >= health_sec:
                await run_job_now("stream_health")

            live_sec = freqs["live_channels_hours"] * 3600
            if live_sec > 0 and _LAST_RUN["live_channels"] > 0 and (now - _LAST_RUN["live_channels"]) >= live_sec:
                await run_job_now("live_channels")

            mov_sec = freqs["movies_hours"] * 3600
            if mov_sec > 0 and _LAST_RUN["movies"] > 0 and (now - _LAST_RUN["movies"]) >= mov_sec:
                await run_job_now("movies")

            ser_sec = freqs["series_hours"] * 3600
            if ser_sec > 0 and _LAST_RUN["series"] > 0 and (now - _LAST_RUN["series"]) >= ser_sec:
                await run_job_now("series")
        except Exception as exc:
            db.log_sync("scheduler_tick", "error", message=str(exc)[:300])

        try:
            await asyncio.wait_for(_STOP_EVENT.wait(), timeout=60.0)
            return
        except asyncio.TimeoutError:
            continue


def start_scheduler() -> None:
    global _SCHEDULER_TASK, _STOP_EVENT
    if _SCHEDULER_TASK is not None and not _SCHEDULER_TASK.done():
        return
    _STOP_EVENT = asyncio.Event()
    _SCHEDULER_TASK = asyncio.create_task(_loop())


async def stop_scheduler() -> None:
    global _SCHEDULER_TASK, _STOP_EVENT
    if _STOP_EVENT is not None:
        _STOP_EVENT.set()
    if _SCHEDULER_TASK is not None:
        try:
            await asyncio.wait_for(_SCHEDULER_TASK, timeout=3.0)
        except Exception:
            _SCHEDULER_TASK.cancel()
        _SCHEDULER_TASK = None
