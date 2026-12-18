"""
verify_inventory.py - Verificacion en vivo de canales de Peru, VOD (peliculas/episodios),
TVmaze y EPG XMLTV (.xml.gz), generando el reporte real exacto desde SQLite.
"""

import asyncio
import json
import os
import sys
import time

import httpx

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend import database as db, resolver_server as srv, source_engine as eng  # noqa: E402


async def verify_all() -> None:
    # 1. Eliminar los 5 proveedores 404 de i.mjh.nz y asegurar los nuevos activos
    for dead_id in ("prov-pluto-mx", "prov-pluto-es", "prov-plex-mx", "prov-samsung-mx", "prov-samsung-es"):
        db.delete_provider(dead_id)
    db.init_db()

    # 2. Sincronizar los nuevos proveedores activos (spa.m3u y FreeCastHub Education)
    provs = {p["id"]: p for p in db.list_providers()}
    for pid in ("prov-iptv-org-spa", "prov-freecasthub-edu"):
        if pid in provs:
            r = await eng.sync_m3u_provider(provs[pid], max_items=600)
            print("SYNC", pid, r, flush=True)

    # 3. Verificar en vivo streams de Peru (hasta 140) y VOD (hasta 100)
    conn = db.get_conn()
    pe_rows = conn.execute(
        "SELECT s.id, s.url, s.entity_id FROM streams s JOIN channels c ON c.id=s.entity_id "
        "WHERE s.entity_type='channel' AND c.country_code='PE' LIMIT 140"
    ).fetchall()
    vod_rows = conn.execute(
        "SELECT id, url, entity_type, entity_id FROM streams WHERE entity_type IN ('movie','episode') LIMIT 100"
    ).fetchall()
    conn.close()

    sem = asyncio.Semaphore(14)

    async def probe_list(rows):
        ok_ids = []
        bad_ids = []
        async with httpx.AsyncClient(follow_redirects=True, timeout=6.0, verify=False) as client:
            async def one(r):
                async with sem:
                    try:
                        req = client.build_request("GET", r["url"], headers={"User-Agent": eng.DEFAULT_UA})
                        resp = await client.send(req, stream=True)
                        st = resp.status_code
                        ct = (resp.headers.get("content-type") or "").lower()
                        await resp.aclose()
                        if 200 <= st < 400 and "text/html" not in ct:
                            ok_ids.append(r["id"])
                        else:
                            bad_ids.append((r["id"], f"HTTP {st} {ct[:24]}"))
                    except Exception as ex:
                        bad_ids.append((r["id"], str(ex)[:60]))

            await asyncio.gather(*(one(r) for r in rows))
        return ok_ids, bad_ids

    pe_ok, pe_bad = await probe_list(pe_rows)
    vod_ok, vod_bad = await probe_list(vod_rows)

    now = int(time.time())
    with db._DB_LOCK:
        c = db.get_conn()
        for sid in pe_ok + vod_ok:
            c.execute("UPDATE streams SET status='active', last_checked_at=?, last_error='' WHERE id=?", (now, sid))
        for sid, err in pe_bad + vod_bad:
            c.execute(
                "UPDATE streams SET status='offline', consecutive_fails=2, fail_count=fail_count+1, "
                "next_retry_at=?, last_checked_at=?, last_error=? WHERE id=?",
                (now + 3600, now, err, sid),
            )
        c.commit()
        c.close()

    # 4. Probar TVmaze en vivo
    tvmaze_ok = 0
    try:
        tvs = await eng.fetch_tvmaze_shows(page=0)
        tvmaze_ok = len(tvs)
    except Exception as e:
        print("TVMAZE_ERR:", e, flush=True)

    # 5. Probar EPG TDTChannels XMLTV (.xml.gz) en vivo
    epg_res = {"ok": False}
    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=20.0, verify=False) as client:
            er = await client.get("https://www.tdtchannels.com/epg/TV.xml.gz", headers={"User-Agent": eng.DEFAULT_UA})
            if er.status_code == 200:
                parsed = srv._parse_xmltv_bytes(er.content)
                epg_res = {"ok": True, "channels": parsed["channels"], "programmes": parsed["programmes"]}
    except Exception as e:
        epg_res = {"ok": False, "error": str(e)}

    # 6. Extraer metricas finales exactas desde SQLite
    c = db.get_conn()
    stats = db.get_db_stats()
    countries_with_ch = c.execute("SELECT COUNT(DISTINCT country_code) FROM channels WHERE enabled=1").fetchone()[0]
    pe_verified_alive = c.execute(
        "SELECT COUNT(DISTINCT c.id) FROM channels c JOIN streams s ON s.entity_type='channel' AND s.entity_id=c.id "
        "WHERE c.country_code='PE' AND s.status='active' AND s.last_checked_at > 0"
    ).fetchone()[0]
    pe_total_active = c.execute(
        "SELECT COUNT(DISTINCT c.id) FROM channels c JOIN streams s ON s.entity_type='channel' AND s.entity_id=c.id "
        "WHERE c.country_code='PE' AND s.status='active'"
    ).fetchone()[0]
    intl_active = c.execute(
        "SELECT COUNT(DISTINCT c.id) FROM channels c JOIN streams s ON s.entity_type='channel' AND s.entity_id=c.id "
        "WHERE c.country_code!='PE' AND s.status='active'"
    ).fetchone()[0]
    spa_channels = c.execute(
        "SELECT COUNT(DISTINCT c.id) FROM channels c JOIN streams s ON s.entity_type='channel' AND s.entity_id=c.id "
        "WHERE c.language_code='spa' AND s.status='active'"
    ).fetchone()[0]
    spa_movies = c.execute(
        "SELECT COUNT(*) FROM movies WHERE is_playable=1 AND (languages_json LIKE '%Latino%' OR languages_json LIKE '%Espana%' OR license LIKE '%ES%')"
    ).fetchone()[0]
    ep_playable = c.execute("SELECT COUNT(*) FROM episodes WHERE is_playable=1").fetchone()[0]
    c.close()

    inv = db.get_inventory_report()
    print("=== METRICAS FINALES VERIFICADAS ===", flush=True)
    print(
        json.dumps(
            {
                "pe_streams_probed": len(pe_rows),
                "pe_streams_alive_verified": len(pe_ok),
                "pe_streams_failed_probed": len(pe_bad),
                "pe_unique_channels_verified_alive": pe_verified_alive,
                "pe_unique_channels_active_pool": pe_total_active,
                "intl_unique_channels_active_pool": intl_active,
                "countries_with_channels": countries_with_ch,
                "movies_playable": stats["movies_playable"],
                "series_playable": stats["series_playable"],
                "episodes_playable": ep_playable,
                "vod_streams_probed": len(vod_rows),
                "vod_streams_alive_verified": len(vod_ok),
                "vod_streams_failed_probed": len(vod_bad),
                "spanish_channels_active": spa_channels,
                "spanish_movies_playable": spa_movies,
                "tvmaze_shows_live": tvmaze_ok,
                "epg_tdt_live": epg_res,
                "providers": inv["by_provider"],
                "top_countries": inv["by_country"][:22],
                "by_language": inv["by_language"][:10],
            },
            ensure_ascii=False,
            indent=2,
        ),
        flush=True,
    )


if __name__ == "__main__":
    asyncio.run(verify_all())
