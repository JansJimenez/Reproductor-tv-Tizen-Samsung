"""
base.py - Contrato uniforme para adaptadores modulares de proveedores (TizenStream TV v10.1)
Todos los adaptadores (Internet Archive, PeerTube, Sepia Search, NASA, IPTV,
Jellyfin, Emby, Plex, Xtream, M3U VOD, JSON) heredan este contrato uniforme.
"""

from typing import Any, Dict, List, Optional


class ProviderAdapter:
    adapter_type: str = "generic"
    requires_user_auth: bool = False
    license_model: str = "authorized_or_public"

    async def check_availability(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        """Comprueba si el proveedor esta configurado y alcanzable."""
        url = str(provider.get("url") or "").strip()
        return {
            "ok": bool(url),
            "adapter": self.adapter_type,
            "provider_id": provider.get("id") or "",
            "requires_user_auth": self.requires_user_auth,
        }

    async def get_catalog(self, provider: Dict[str, Any], limit: int = 50, offset: int = 0) -> Dict[str, Any]:
        """Obtiene catalogo paginado desde el proveedor (por defecto delega en sync)."""
        res = await self.sync(provider)
        return {"ok": bool(res.get("ok", True)), "adapter": self.adapter_type, "limit": limit, "offset": offset, "result": res}

    async def search(self, provider: Dict[str, Any], query: str, limit: int = 20) -> List[Dict[str, Any]]:
        """Busca contenido dentro del proveedor."""
        return []

    async def get_details(self, provider: Dict[str, Any], item_id: str) -> Optional[Dict[str, Any]]:
        """Obtiene ficha detallada de un contenido por identificador original."""
        return None

    async def get_seasons(self, provider: Dict[str, Any], series_id: str) -> List[Dict[str, Any]]:
        """Consulta temporadas de una serie."""
        return []

    async def get_episodes(self, provider: Dict[str, Any], series_id: str, season: Optional[int] = None) -> List[Dict[str, Any]]:
        """Consulta episodios de una serie o temporada."""
        return []

    async def resolve_sources(self, provider: Dict[str, Any], item_id: str) -> List[Dict[str, Any]]:
        """Resuelve fuentes de reproduccion autorizadas para un identificador interno."""
        return []

    async def validate_media(self, url: str) -> Dict[str, Any]:
        """Valida disponibilidad multimedia de una fuente."""
        return {"ok": bool(url), "url": url}

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        """Sincroniza cambios incrementales hacia SQLite."""
        raise NotImplementedError("Cada adaptador debe implementar sync(provider)")
