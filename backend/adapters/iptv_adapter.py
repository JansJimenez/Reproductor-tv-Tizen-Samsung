"""
iptv_adapter.py - Adaptadores modulares para M3U/M3U8 y iptv-org API
"""

import gzip
import hashlib
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List

import httpx

try:
    from backend import database as db, source_engine as eng
    from backend.adapters.base import ProviderAdapter
except ImportError:
    import database as db  # type: ignore
    import source_engine as eng  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore


def _parse_xmltv_dt_ms(raw: str) -> int:
    s = (raw or "").strip()
    m = re.match(r"^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?", s)
    if not m:
        return 0
    dt = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5)), int(m.group(6)))
    tz_s = m.group(7)
    if tz_s:
        sign = 1 if tz_s[0] == "+" else -1
        tz = timezone(timedelta(hours=sign * int(tz_s[1:3]), minutes=sign * int(tz_s[3:5])))
        dt = dt.replace(tzinfo=tz)
    else:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


class M3uAdapter(ProviderAdapter):
    adapter_type = "m3u"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        cfg = provider.get("config") or {}
        max_items = int(cfg.get("max_items", 800))
        res = await eng.sync_m3u_provider(provider, max_items=max_items)
        if res.get("ok"):
            db.mark_provider_sync(provider["id"], "ok", "", items_count=int(res.get("processed", 0)))
        return res


class IptvOrgApiAdapter(ProviderAdapter):
    adapter_type = "iptv_org_api"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        cfg = provider.get("config") or {}
        max_streams = int(cfg.get("max_streams", 2500))
        res = await eng.sync_iptv_org_api(provider, max_streams=max_streams)
        if res.get("ok"):
            db.mark_provider_sync(provider["id"], "ok", "", items_count=int(res.get("processed", 0)))
        return res


class XmltvAdapter(ProviderAdapter):
    adapter_type = "xmltv"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        pid = provider["id"]
        url = (provider.get("url") or "").strip()
        ok_u, err_u = eng.validate_url(url, allow_private_lan=False)
        if not ok_u:
            db.mark_provider_sync(pid, "error", err_u)
            return {"ok": False, "error": err_u}

        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=25.0, verify=False) as client:
                resp = await client.get(url, headers={"User-Agent": eng.DEFAULT_UA})
                resp.raise_for_status()
                raw = resp.content
        except Exception as exc:
            err = f"Error descargando XMLTV: {exc}"[:240]
            db.mark_provider_sync(pid, "error", err)
            return {"ok": False, "error": err}

        if raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)

        try:
            root = ET.fromstring(raw)
        except Exception as exc:
            err = f"XMLTV invalido: {exc}"[:240]
            db.mark_provider_sync(pid, "error", err)
            return {"ok": False, "error": err}

        ch_names: Dict[str, str] = {}
        for ch in root.findall("channel"):
            cid = (ch.attrib.get("id") or "").strip()
            dn = ch.findtext("display-name") or cid
            if cid:
                ch_names[cid] = dn.strip()

        now_ms = int(time.time() * 1000)
        win_start = now_ms - 6 * 3600 * 1000
        win_end = now_ms + 36 * 3600 * 1000
        rows: List[Dict[str, Any]] = []
        for pr in root.findall("programme"):
            ch_id = (pr.attrib.get("channel") or "").strip()
            st_ms = _parse_xmltv_dt_ms(pr.attrib.get("start") or "")
            sp_ms = _parse_xmltv_dt_ms(pr.attrib.get("stop") or "")
            if not ch_id or sp_ms < win_start or st_ms > win_end:
                continue
            title = (pr.findtext("title") or "").strip()
            if not title:
                continue
            desc = (pr.findtext("desc") or "").strip()
            cat = (pr.findtext("category") or "").strip()
            ckey = re.sub(r"[^a-z0-9]+", "", (ch_names.get(ch_id) or ch_id).lower())
            uid = hashlib.sha1(f"{ckey}|{st_ms}|{title}".encode("utf-8")).hexdigest()[:24]
            rows.append(
                {
                    "id": uid,
                    "channel_key": ckey,
                    "channel_name": ch_names.get(ch_id) or ch_id,
                    "start_ms": st_ms,
                    "stop_ms": sp_ms,
                    "title": title,
                    "description": desc,
                    "category": cat,
                }
            )
            if len(rows) >= 6000:
                break

        saved = db.replace_epg_programmes(rows)
        dur = int((time.time() - t0) * 1000)
        db.mark_provider_sync(pid, "ok", "", items_count=saved)
        db.log_sync("xmltv_sync", "ok", provider_id=pid, processed=len(rows), added=saved, duration_ms=dur, message=f"EPG XMLTV: {saved} programas ({len(ch_names)} canales)")
        return {"ok": True, "channels": len(ch_names), "programmes": saved, "duration_ms": dur}
