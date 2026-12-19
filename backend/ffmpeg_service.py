"""
ffmpeg_service.py - Servicio remoto de remuxeo y transcodificacion bajo demanda
para adaptar formatos incompatibles (MPEG-TS, MKV, AC3/DTS, HEVC) a HLS H.264/AAC
compatible con Samsung UN50MU6103 (Tizen 3.0 / AVPlay).

Seguridad y limites:
- Proteccion SSRF obligatoria sobre la URL fuente (se delega al validador del backend).
- Concurrencia maxima estricta (MAX_CONCURRENT_JOBS = 2) para evitar saturacion de CPU/RAM.
- Limpieza automatica de procesos y directorios temporales por inactividad (IDLE_TTL_SEC = 180).
- Sin credenciales en logs ni rutas expuestas fuera del directorio temporal del job.
"""

import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from typing import Any, Callable, Dict, Optional

MAX_CONCURRENT_JOBS = 2
IDLE_TTL_SEC = 180
_JOBS_LOCK = threading.Lock()
_JOBS: Dict[str, Dict[str, Any]] = {}
_BASE_TMP_DIR = os.path.join(tempfile.gettempdir(), "tizenstream_remux")


def find_ffmpeg() -> Optional[str]:
    found = shutil.which("ffmpeg")
    if found:
        return found
    for cand in (
        r"C:\Users\jans7\AppData\Local\Microsoft\WinGet\Links\ffmpeg.exe",
        r"C:\ffmpeg\bin\ffmpeg.exe",
        "/usr/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
    ):
        if os.path.exists(cand):
            return cand
    return None


def _cleanup_job_locked(job_id: str) -> None:
    job = _JOBS.pop(job_id, None)
    if not job:
        return
    proc = job.get("proc")
    if proc is not None:
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except Exception:
                    proc.kill()
        except Exception:
            pass
    jdir = job.get("dir")
    if jdir and os.path.isdir(jdir):
        shutil.rmtree(jdir, ignore_errors=True)


def cleanup_expired_jobs() -> int:
    now = time.time()
    removed = 0
    with _JOBS_LOCK:
        for jid in list(_JOBS.keys()):
            job = _JOBS.get(jid)
            if not job:
                continue
            idle = now - float(job.get("last_access", job.get("created_at", now)))
            proc = job.get("proc")
            exited_long_ago = (proc is not None and proc.poll() is not None and idle > 60)
            if idle > IDLE_TTL_SEC or exited_long_ago:
                _cleanup_job_locked(jid)
                removed += 1
    return removed


def get_capabilities() -> Dict[str, Any]:
    cleanup_expired_jobs()
    ff = find_ffmpeg()
    with _JOBS_LOCK:
        active = len(_JOBS)
    return {
        "ffmpeg_available": bool(ff),
        "max_concurrent_jobs": MAX_CONCURRENT_JOBS,
        "active_jobs": active,
        "free_slots": max(0, MAX_CONCURRENT_JOBS - active),
        "supported_input_formats": ["HLS", "DASH", "MP4", "MPEG-TS", "MKV"],
        "supported_modes": ["copy", "transcode_h264"],
        "target_profile": "Samsung UN50MU6103 (Tizen 3.0 AVPlay: H.264 High@4.1 + AAC-LC HLS)",
    }


def start_remux_job(
    source_url: str,
    mode: str = "copy",
    ssrf_validator: Optional[Callable[[str], bool]] = None,
) -> Dict[str, Any]:
    cleanup_expired_jobs()
    ff = find_ffmpeg()
    if not ff:
        return {"ok": False, "status_code": 503, "error": "FFmpeg no esta instalado en el servidor remoto."}

    url = str(source_url or "").strip()
    if not re.match(r"^https?://", url, re.I):
        return {"ok": False, "status_code": 400, "error": "URL de origen invalida (requiere http/https)."}

    if ssrf_validator is not None and not ssrf_validator(url):
        return {"ok": False, "status_code": 403, "error": "URL bloqueada por proteccion SSRF."}

    norm_mode = "transcode_h264" if mode == "transcode_h264" else "copy"

    with _JOBS_LOCK:
        if len(_JOBS) >= MAX_CONCURRENT_JOBS:
            # Reciclar el job mas antiguo inactivo si existe
            oldest = min(_JOBS.items(), key=lambda kv: kv[1].get("last_access", 0))
            if (time.time() - oldest[1].get("last_access", 0)) > 30:
                _cleanup_job_locked(oldest[0])
            else:
                return {"ok": False, "status_code": 429, "error": "Limite de sesiones FFmpeg simultaneas alcanzado."}

        job_id = uuid.uuid4().hex[:12]
        job_dir = os.path.join(_BASE_TMP_DIR, job_id)
        os.makedirs(job_dir, exist_ok=True)
        out_m3u8 = os.path.join(job_dir, "index.m3u8")

        cmd = [
            ff,
            "-hide_banner",
            "-loglevel", "error",
            "-reconnect", "1",
            "-reconnect_streamed", "1",
            "-reconnect_delay_max", "4",
            "-i", url,
        ]
        if norm_mode == "transcode_h264":
            cmd += [
                "-c:v", "libx264",
                "-preset", "veryfast",
                "-profile:v", "high",
                "-level", "4.1",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac",
                "-b:a", "128k",
                "-ac", "2",
            ]
        else:
            cmd += ["-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-ac", "2"]

        cmd += [
            "-f", "hls",
            "-hls_time", "4",
            "-hls_list_size", "6",
            "-hls_flags", "delete_segments+append_list",
            out_m3u8,
        ]

        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        except Exception as exc:
            shutil.rmtree(job_dir, ignore_errors=True)
            return {"ok": False, "status_code": 500, "error": f"No se pudo iniciar FFmpeg: {exc}"}

        now = time.time()
        _JOBS[job_id] = {
            "id": job_id,
            "mode": norm_mode,
            "dir": job_dir,
            "proc": proc,
            "created_at": now,
            "last_access": now,
        }

    return {
        "ok": True,
        "job_id": job_id,
        "mode": norm_mode,
        "playlist_path": f"/api/v1/remux/{job_id}/index.m3u8",
    }


def resolve_job_file(job_id: str, filename: str) -> Optional[str]:
    if not re.match(r"^[0-9a-f]{12}$", str(job_id or "")):
        return None
    if not re.match(r"^[a-zA-Z0-9_.-]+\.(m3u8|ts|m4s)$", str(filename or "")):
        return None
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            return None
        job["last_access"] = time.time()
        jdir = job["dir"]
    candidate = os.path.abspath(os.path.join(jdir, filename))
    if not candidate.startswith(os.path.abspath(jdir)):
        return None
    return candidate if os.path.isfile(candidate) else None


def stop_job(job_id: str) -> bool:
    with _JOBS_LOCK:
        if job_id in _JOBS:
            _cleanup_job_locked(job_id)
            return True
    return False
