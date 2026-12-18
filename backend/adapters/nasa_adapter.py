"""
nasa_adapter.py - Adaptador paginado multi-tema para NASA Image & Video Library (HD MP4)
"""

import asyncio
import re
import time
from typing import Any, Dict, List

try:
    from backend import database as db, source_engine as eng
    from backend.adapters.base import ProviderAdapter
except ImportError:
    import database as db  # type: ignore
    import source_engine as eng  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore


class NasaAdapter(ProviderAdapter):
    adapter_type = "nasa_api"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        cfg = provider.get("config") or {}
        max_items = max(15, min(int(cfg.get("max_items", 35)), 60))
        res = await eng.sync_nasa_provider(provider, max_items=max_items)
        if res.get("ok"):
            db.mark_provider_sync(provider["id"], "ok", "", items_count=int(res.get("added", 0)))
        return res
