"""
registry.py - Registro modular de adaptadores de proveedores (TizenStream TV v6.0)
Soporta 12 tipos de adaptadores modulares sin modificar el nucleo de la aplicacion:
  m3u, iptv_org_api, xmltv, archive_api, nasa_api, peertube_api, sepiasearch_api,
  jellyfin_api, emby_api, plex_api, xtream_api, m3u_vod, json_catalog.
"""

from typing import Any, Dict, Optional

try:
    from backend.adapters.archive_adapter import ArchiveAdapter
    from backend.adapters.base import ProviderAdapter
    from backend.adapters.iptv_adapter import IptvOrgApiAdapter, M3uAdapter, XmltvAdapter
    from backend.adapters.media_servers import (
        EmbyAdapter,
        JellyfinAdapter,
        JsonCatalogAdapter,
        M3uVodAdapter,
        PlexAdapter,
        XtreamAdapter,
    )
    from backend.adapters.nasa_adapter import NasaAdapter
    from backend.adapters.peertube_adapter import PeerTubeAdapter
    from backend.adapters.sepiasearch_adapter import SepiaSearchAdapter
    from backend.adapters.xuper_portal_adapter import XuperPortalAdapter
except ImportError:
    from adapters.archive_adapter import ArchiveAdapter  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore
    from adapters.iptv_adapter import IptvOrgApiAdapter, M3uAdapter, XmltvAdapter  # type: ignore
    from adapters.media_servers import (  # type: ignore
        EmbyAdapter,
        JellyfinAdapter,
        JsonCatalogAdapter,
        M3uVodAdapter,
        PlexAdapter,
        XtreamAdapter,
    )
    from adapters.nasa_adapter import NasaAdapter  # type: ignore
    from adapters.peertube_adapter import PeerTubeAdapter  # type: ignore
    from adapters.sepiasearch_adapter import SepiaSearchAdapter  # type: ignore
    from adapters.xuper_portal_adapter import XuperPortalAdapter  # type: ignore

_ADAPTERS: Dict[str, ProviderAdapter] = {
    "m3u": M3uAdapter(),
    "iptv_org_api": IptvOrgApiAdapter(),
    "xmltv": XmltvAdapter(),
    "archive_api": ArchiveAdapter(),
    "nasa_api": NasaAdapter(),
    "peertube_api": PeerTubeAdapter(),
    "sepiasearch_api": SepiaSearchAdapter(),
    "jellyfin_api": JellyfinAdapter(),
    "emby_api": EmbyAdapter(),
    "plex_api": PlexAdapter(),
    "xtream_api": XtreamAdapter(),
    "m3u_vod": M3uVodAdapter(),
    "json_catalog": JsonCatalogAdapter(),
    "xuper_portal": XuperPortalAdapter(),
}


def register_adapter(adapter: ProviderAdapter) -> None:
    _ADAPTERS[adapter.adapter_type] = adapter


def get_adapter(provider_type: str) -> Optional[ProviderAdapter]:
    return _ADAPTERS.get((provider_type or "").strip().lower())


def list_registered_types() -> list:
    return sorted(_ADAPTERS.keys())


async def sync_provider_with_adapter(provider: Dict[str, Any]) -> Dict[str, Any]:
    adapter = get_adapter(provider.get("type", ""))
    if not adapter:
        return {"ok": False, "error": f"Adaptador no registrado para tipo: {provider.get('type')}"}
    try:
        return await adapter.sync(provider)
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:240]}
