"""
xuper_portal_adapter.py - Adaptador modular para portales JSON estilo XUPER
(esquema roots/items con categorias pelicula, serie, anime, novelas, infantil, live).

Reglas estrictas de seguridad y derechos:
- Solo procesa URLs HTTPS/HTTP autorizadas configuradas por el propietario.
- Proteccion SSRF estricta sobre la URL del portal y cada streamUrl.
- Rechaza automaticamente items con streamUrl vacio (solo metadatos).
- Soporta deduplicacion, pistas de audio/subtitulos y temporadas/episodios.
"""

import hashlib
import re
from typing import Any, Dict, List

import httpx

try:
    from backend import database as db
    from backend.adapters.base import ProviderAdapter
    from backend.source_engine import validate_url
except ImportError:
    import database as db  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore
    from source_engine import validate_url  # type: ignore


def is_safe_public_url(url: str) -> bool:
    ok, _ = validate_url(url, allow_private_lan=False)
    return bool(ok)


def _norm_kind(item: Dict[str, Any]) -> str:
    raw = (
        str(item.get("type") or "")
        + " "
        + str(item.get("kind") or "")
        + " "
        + str(item.get("category") or "")
    ).lower()
    if "live" in raw or "canal" in raw or "tv" in raw:
        return "live"
    if "anime" in raw:
        return "anime"
    if "serie" in raw or "teleplay" in raw or "novela" in raw:
        return "series"
    return "movie"


def _normalize_item(item: Dict[str, Any], provider_id: str) -> Dict[str, Any]:
    title = str(item.get("title") or "").strip()
    stream_url = str(item.get("streamUrl") or item.get("url") or "").strip()
    kind = _norm_kind(item)
    genres = item.get("genres") or []
    if isinstance(genres, list):
        category = ", ".join([str(g) for g in genres[:3] if g]) or str(item.get("category") or "General")
    else:
        category = str(genres or item.get("category") or "General")
    raw_id = str(item.get("id") or "")
    if not raw_id:
        raw_id = hashlib.md5((provider_id + "|" + title + "|" + stream_url).encode("utf-8")).hexdigest()[:16]
    return {
        "id": f"xp_{raw_id}",
        "title": title,
        "kind": kind,
        "year": str(item.get("year") or "").replace("—", "").strip(),
        "category": category,
        "language": str(item.get("language") or "Español Latino"),
        "poster": str(item.get("poster") or "").strip(),
        "backdrop": str(item.get("backdrop") or item.get("landscape") or item.get("poster") or "").strip(),
        "description": str(item.get("synopsis") or item.get("description") or "").strip(),
        "rating": float(item.get("score") or 0) if str(item.get("score") or "").replace(".", "", 1).isdigit() else 0.0,
        "stream_url": stream_url,
        "seasons": item.get("seasons") if isinstance(item.get("seasons"), list) else [],
        "audio_tracks": item.get("audioTracks") if isinstance(item.get("audioTracks"), list) else [],
        "subtitles": item.get("subtitles") if isinstance(item.get("subtitles"), list) else [],
    }


def parse_xuper_portal_payload(payload: Dict[str, Any], provider_id: str = "xuper_portal") -> Dict[str, Any]:
    """Filtra y normaliza un payload estilo XUPER descartando estrictamente items sin streamUrl reproducible."""
    items = payload.get("items") if isinstance(payload, dict) else []
    if not isinstance(items, list):
        items = []
    playable_movies: List[Dict[str, Any]] = []
    playable_series: List[Dict[str, Any]] = []
    playable_live: List[Dict[str, Any]] = []
    skipped_metadata_only = 0
    skipped_unsafe = 0

    for raw in items:
        if not isinstance(raw, dict):
            continue
        norm = _normalize_item(raw, provider_id)
        if not norm["title"]:
            continue
        if norm["kind"] in ("series", "anime") and norm["seasons"]:
            # Verificar que exista al menos un episodio con URL segura
            valid_seasons = []
            for s in norm["seasons"]:
                eps = [
                    ep for ep in (s.get("episodes") or [])
                    if isinstance(ep, dict) and str(ep.get("url") or ep.get("streamUrl") or "").strip()
                ]
                safe_eps = [ep for ep in eps if is_safe_public_url(str(ep.get("url") or ep.get("streamUrl")))]
                if safe_eps:
                    valid_seasons.append({"season": s.get("season", 1), "episodes": safe_eps})
            if not valid_seasons:
                skipped_metadata_only += 1
                continue
            norm["seasons"] = valid_seasons
            playable_series.append(norm)
            continue

        if not norm["stream_url"] or not re.match(r"^https?://", norm["stream_url"], re.I):
            skipped_metadata_only += 1
            continue
        if not is_safe_public_url(norm["stream_url"]):
            skipped_unsafe += 1
            continue

        if norm["kind"] == "live":
            playable_live.append(norm)
        else:
            playable_movies.append(norm)

    return {
        "movies": playable_movies,
        "series": playable_series,
        "live": playable_live,
        "skipped_metadata_only": skipped_metadata_only,
        "skipped_unsafe": skipped_unsafe,
    }


class XuperPortalAdapter(ProviderAdapter):
    adapter_type = "xuper_portal"
    requires_user_auth = False
    license_model = "authorized_portal_json"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        url = str(provider.get("url") or "").strip()
        pid = str(provider.get("id") or "xuper_portal")
        if not url or not is_safe_public_url(url):
            return {"ok": False, "error": "URL del portal invalida o bloqueada por SSRF."}

        async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
            resp = await client.get(url)
            if resp.status_code >= 400:
                return {"ok": False, "error": f"HTTP {resp.status_code} al consultar portal"}
            payload = resp.json()

        parsed = parse_xuper_portal_payload(payload, pid)
        imported = 0
        for mv in parsed["movies"]:
            db.upsert_movie({
                "id": mv["id"],
                "title": mv["title"],
                "year": mv["year"],
                "category": mv["category"],
                "language": mv["language"],
                "poster": mv["poster"],
                "backdrop": mv["backdrop"],
                "description": mv["description"],
                "rating": mv["rating"],
                "stream_url": mv["stream_url"],
                "source_provider": pid,
                "license": "Autorizado",
            })
            imported += 1

        return {
            "ok": True,
            "adapter": self.adapter_type,
            "imported_movies": imported,
            "playable_live": len(parsed["live"]),
            "playable_series": len(parsed["series"]),
            "skipped_metadata_only": parsed["skipped_metadata_only"],
            "skipped_unsafe": parsed["skipped_unsafe"],
        }
