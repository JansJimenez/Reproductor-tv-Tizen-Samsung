/* ==========================================================================
   parser.js - Motor Multi-Fuente Resiliente (M3U, Free-TV, TDTChannels,
   Xtream, Jellyfin, Internet Archive VOD) + Espejos mirrors[] + Futbol/Deportes
   + Lazy-Fetch + EPG XMLTV. 100% ES5 puro (Tizen 3.0 / Chrome 47).
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var CFG = window.TizenStream.Config;
    var publicTabCache = {};
    var publicTabOrder = [];
    var archiveMoviesCache = null;
    var backendM3u247Urls = [];
    var hub247Cache = null;

    function putPublicTabCache(tabId, items) {
        var maxTabs = CFG.MAX_PUBLIC_TAB_CACHE || 6;
        var idx = publicTabOrder.indexOf(tabId);
        if (idx !== -1) { publicTabOrder.splice(idx, 1); }
        publicTabOrder.push(tabId);
        publicTabCache[tabId] = items;
        while (publicTabOrder.length > maxTabs) {
            var evictId = publicTabOrder.shift();
            if (evictId && evictId !== 'pe' && evictId !== 'master_world_verified') {
                delete publicTabCache[evictId];
            }
        }
    }

    function trimStr(str) {
        if (!str) { return ''; }
        return String(str).replace(/^\s+|\s+$/g, '');
    }

    function normalizeAscii(str) {
        return String(str || '')
            .toLowerCase()
            .replace(/[áàäâ]/g, 'a')
            .replace(/[éèëê]/g, 'e')
            .replace(/[íìïî]/g, 'i')
            .replace(/[óòöô]/g, 'o')
            .replace(/[úùüû]/g, 'u')
            .replace(/ñ/g, 'n');
    }

    function httpGet(url, onSuccess, onError, headers) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.timeout = CFG.XHR_TIMEOUT_MS || 16000;

        if (headers) {
            var h;
            for (h in headers) {
                if (Object.prototype.hasOwnProperty.call(headers, h)) {
                    try { xhr.setRequestHeader(h, headers[h]); } catch (he) {}
                }
            }
        }

        xhr.onreadystatechange = function () {
            if (xhr.readyState === 4) {
                if (xhr.status >= 200 && xhr.status < 300) {
                    onSuccess(xhr.responseText);
                } else {
                    onError('HTTP ' + xhr.status);
                }
            }
        };
        xhr.ontimeout = function () { onError('Tiempo de espera agotado'); };
        xhr.onerror = function () { onError('Error de red o CORS'); };

        try { xhr.send(null); } catch (e) { onError(e.message || 'Error XHR'); }
    }

    function extractAttr(line, attrName) {
        var reDouble = new RegExp(attrName + '="([^"]*)"', 'i');
        var m = reDouble.exec(line);
        if (m && m[1]) { return trimStr(m[1]); }
        var reSingle = new RegExp(attrName + "='([^']*)'", 'i');
        var ms = reSingle.exec(line);
        if (ms && ms[1]) { return trimStr(ms[1]); }
        return '';
    }

    // Normaliza nombre de canal eliminando HD, FHD, SD, [Geo-blocked], resolucion y ruido para agrupar espejos
    function normalizeChannelName(rawTitle) {
        var cleaned = normalizeAscii(rawTitle)
            .replace(/\[[^\]]*\]/g, ' ')
            .replace(/\((?:1080p|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|geo-blocked|not 24\/7|backup|alt|opcion\s*\d+|opt\s*\d+)\)/gi, ' ')
            .replace(/\b(?:1080p|720p|576p|480p|360p|2160p|4k|uhd|fhd|full\s*hd|hd|sd|hevc|h265|geo-blocked|geoblocked)\b/gi, ' ')
            .replace(/^\s*(?:pe|co|mx|ar|cl|ec|es|us)\s*[:|\-]\s*/i, '')
            .replace(/[^a-z0-9]+/g, ' ')
            .replace(/\s+/g, ' ');
        return trimStr(cleaned);
    }

    function cleanDisplayChannelTitle(rawTitle) {
        var clean = String(rawTitle || '')
            .replace(/\s*\[(?:Geo-blocked|Not 24\/7|Offline)\]/gi, '')
            .replace(/\s*\((?:1080p|720p|576p|480p|360p)\)/gi, '')
            .replace(/\s+/g, ' ');
        return trimStr(clean) || trimStr(rawTitle);
    }

    function isHighPrioritySource(item) {
        if (!item) { return false; }
        var tab = String(item.publicTabId || '').toLowerCase();
        var src = String(item.sourceListName || '').toLowerCase();
        var u = String(item.url || '').toLowerCase();
        return tab === 'master_world_verified' || tab === 'master_freetv' ||
               src.indexOf('mundial verificada') !== -1 || src.indexOf('free-tv') !== -1 ||
               u.indexOf('romaxa55.github.io') !== -1 || u.indexOf('world_ip_tv') !== -1;
    }

    // Agrupa canales con el mismo nombre normalizado en un solo objeto con mirrors: [url1, url2...]
    // Prioriza siempre enlaces de world_ip_tv y Free-TV/IPTV al inicio de mirrors[]
    function groupChannelMirrors(liveItems) {
        var map = {};
        var ordered = [];
        var i;

        for (i = 0; i < liveItems.length; i++) {
            var ch = liveItems[i];
            if (!ch || !ch.url) { continue; }
            var baseName = normalizeChannelName(ch.title);
            if (!baseName) { baseName = ch.id; }
            var key = baseName;
            var highPrio = isHighPrioritySource(ch);

            if (!map[key]) {
                ch.mirrorKey = key;
                ch.mirrors = ch.mirrors && ch.mirrors.length ? ch.mirrors.slice(0) : [ch.url];
                if (ch.mirrors.indexOf(ch.url) === -1) {
                    ch.mirrors.unshift(ch.url);
                }
                ch.url = ch.mirrors[0];
                map[key] = ch;
                ordered.push(ch);
            } else {
                var target = map[key];
                var incoming = ch.mirrors && ch.mirrors.length ? ch.mirrors : [ch.url];
                var m;
                for (m = 0; m < incoming.length; m++) {
                    var u = incoming[m];
                    if (!u) { continue; }
                    var existingIdx = target.mirrors.indexOf(u);
                    if (existingIdx === -1) {
                        if (highPrio) {
                            target.mirrors.unshift(u);
                        } else {
                            target.mirrors.push(u);
                        }
                    } else if (highPrio && existingIdx > 0) {
                        target.mirrors.splice(existingIdx, 1);
                        target.mirrors.unshift(u);
                    }
                }
                target.url = target.mirrors[0];
                if (!target.logo && ch.logo) {
                    target.logo = ch.logo;
                    target.poster = ch.logo;
                }
                if (!target.tvgId && ch.tvgId) {
                    target.tvgId = ch.tvgId;
                }
                if (target.countryCode === 'INT' && ch.countryCode && ch.countryCode !== 'INT') {
                    target.countryCode = ch.countryCode;
                    target.countryName = ch.countryName;
                    target.country = ch.countryName;
                    target.isLatam = ch.isLatam;
                }
                if (!target.isFootball && ch.isFootball) {
                    target.isFootball = true;
                }
            }
        }
        return ordered;
    }

    function detectCountry(tvgCountry, tvgId, groupTitle, title, forcedCountry) {
        var map = CFG.COUNTRY_MAP;
        if (forcedCountry && forcedCountry !== 'INT' && map[forcedCountry]) {
            return { code: forcedCountry, name: map[forcedCountry].name, isLatam: map[forcedCountry].latam };
        }
        var raw = trimStr(tvgCountry).toUpperCase();
        if (raw && map[raw]) {
            return { code: raw, name: map[raw].name, isLatam: map[raw].latam };
        }
        var prefixMatch = String(title || '').match(/^\s*\[?([A-Z]{2})\]?\s*[:|\-]/);
        if (prefixMatch && map[prefixMatch[1]]) {
            var pc = prefixMatch[1];
            return { code: pc, name: map[pc].name, isLatam: map[pc].latam };
        }
        var idLower = String(tvgId || '').toLowerCase();
        var idMatch = idLower.match(/(?:^|\.)(pe|co|mx|ar|cl|br|ec|bo|uy|py|ve|es|us|ca|uk|gb|fr|it|de|jp|kr)(?:\.|@|$)/);
        if (idMatch && map[idMatch[1].toUpperCase()]) {
            var ic = idMatch[1].toUpperCase();
            return { code: ic, name: map[ic].name, isLatam: map[ic].latam };
        }
        var hay = normalizeAscii(groupTitle + ' ' + title);
        var kws = [
            { kw: 'peru', code: 'PE' },
            { kw: 'mexico', code: 'MX' },
            { kw: 'argentina', code: 'AR' },
            { kw: 'colombia', code: 'CO' },
            { kw: 'chile', code: 'CL' },
            { kw: 'ecuador', code: 'EC' },
            { kw: 'bolivia', code: 'BO' },
            { kw: 'venezuela', code: 'VE' },
            { kw: 'brasil', code: 'BR' },
            { kw: 'brazil', code: 'BR' },
            { kw: 'uruguay', code: 'UY' },
            { kw: 'paraguay', code: 'PY' },
            { kw: 'espana', code: 'ES' },
            { kw: 'estados unidos', code: 'US' },
            { kw: 'canada', code: 'CA' },
            { kw: 'italia', code: 'IT' },
            { kw: 'francia', code: 'FR' },
            { kw: 'alemania', code: 'DE' },
            { kw: 'reino unido', code: 'GB' },
            { kw: 'japon', code: 'JP' },
            { kw: 'corea', code: 'KR' },
            { kw: 'latam', code: 'LATAM' },
            { kw: 'latino', code: 'LATAM' }
        ];
        var i;
        for (i = 0; i < kws.length; i++) {
            if (hay.indexOf(kws[i].kw) !== -1) {
                var c = kws[i].code;
                return { code: c, name: map[c].name, isLatam: map[c].latam };
            }
        }
        return { code: 'INT', name: 'Internacional', isLatam: false };
    }

    function matchesAnyKeyword(text, kwList) {
        var i;
        for (i = 0; i < kwList.length; i++) {
            if (text.indexOf(kwList[i]) !== -1) { return true; }
        }
        return false;
    }

    function isFootballChannel(item) {
        if (!item) { return false; }
        var text = normalizeAscii((item.title || '') + ' ' + (item.group || '') + ' ' + (item.category || ''));
        return matchesAnyKeyword(text, CFG.FOOTBALL_KEYWORDS);
    }

    function isSportsChannel(item) {
        if (!item || !item.isLive) { return false; }
        if (item.liveCategory === 'Deportes' || item.publicTabId === 'cat_sports' || item.isFootball) {
            return true;
        }
        var text = normalizeAscii((item.title || '') + ' ' + (item.group || ''));
        return matchesAnyKeyword(text, CFG.SPORTS_KEYWORDS);
    }

    function isLatamSportsChannel(item) {
        if (!item) { return false; }
        if (item.isLatam) { return true; }
        var text = normalizeAscii((item.title || '') + ' ' + (item.group || ''));
        return text.indexOf('tyc') !== -1 || text.indexOf('win sports') !== -1 ||
               text.indexOf('l1') !== -1 || text.indexOf('movistar deportes') !== -1 ||
               text.indexOf('golperu') !== -1 || text.indexOf('tnt sports') !== -1 ||
               text.indexOf('dsports') !== -1 || text.indexOf('latino') !== -1 ||
               text.indexOf('peru') !== -1 || text.indexOf('argentina') !== -1 ||
               text.indexOf('colombia') !== -1 || text.indexOf('mexico') !== -1 ||
               text.indexOf('chile') !== -1 || text.indexOf('ecuador') !== -1;
    }

    function isAnime247Channel(item) {
        if (!item) { return false; }
        var text = normalizeAscii((item.title || '') + ' ' + (item.group || '') + ' ' + (item.category || ''));
        return matchesAnyKeyword(text, CFG.ANIME_247_KEYWORDS);
    }

    function isComedy247Channel(item) {
        if (!item) { return false; }
        if (item.publicTabId === 'cat_comedy') { return true; }
        var text = normalizeAscii((item.title || '') + ' ' + (item.group || '') + ' ' + (item.category || ''));
        return matchesAnyKeyword(text, CFG.COMEDY_247_KEYWORDS);
    }

    function isSeriesCine247Channel(item) {
        if (!item) { return false; }
        if (item.publicTabId === 'cat_movies' || item.publicTabId === 'cat_series' || item.publicTabId === 'cat_pluto_es') {
            return true;
        }
        var text = normalizeAscii((item.title || '') + ' ' + (item.group || '') + ' ' + (item.category || ''));
        return matchesAnyKeyword(text, CFG.SERIES_CINE_247_KEYWORDS);
    }

    function is247Channel(item) {
        if (!item || !item.isLive) { return false; }
        if (item.is247 || item.publicTabId === 'cat_pluto_es' || item.publicTabId === 'cat_animation' ||
            item.publicTabId === 'cat_comedy' || item.publicTabId === 'cat_series' || item.publicTabId === 'cat_movies') {
            return true;
        }
        return isAnime247Channel(item) || isComedy247Channel(item) || isSeriesCine247Channel(item);
    }

    function detectLiveCategory(groupTitle, title, forcedCategory) {
        if (forcedCategory && forcedCategory !== 'General' && forcedCategory !== 'Idioma') {
            return forcedCategory;
        }
        var text = normalizeAscii(groupTitle + ' ' + title);
        if (matchesAnyKeyword(text, CFG.SPORTS_KEYWORDS)) { return 'Deportes'; }
        if (text.indexOf('infantil') !== -1 || text.indexOf('kids') !== -1 || text.indexOf('ninos') !== -1 || text.indexOf('cartoon') !== -1 || text.indexOf('disney') !== -1 || text.indexOf('nick') !== -1) { return 'Infantil'; }
        if (text.indexOf('pelicula') !== -1 || text.indexOf('movie') !== -1 || text.indexOf('cine') !== -1) { return 'Peliculas 24/7'; }
        if (text.indexOf('serie') !== -1) { return 'Series 24/7'; }
        if (text.indexOf('animac') !== -1 || text.indexOf('animation') !== -1 || text.indexOf('anime') !== -1) { return 'Animacion'; }
        if (text.indexOf('notic') !== -1 || text.indexOf('news') !== -1 || text.indexOf('info') !== -1) { return 'Noticias'; }
        if (text.indexOf('docum') !== -1 || text.indexOf('ciencia') !== -1 || text.indexOf('history') !== -1) { return 'Documentales'; }
        if (text.indexOf('music') !== -1 || text.indexOf('mtv') !== -1 || text.indexOf('vh1') !== -1 || text.indexOf('radio') !== -1) { return 'Musica'; }
        if (text.indexOf('educa') !== -1 || text.indexOf('universid') !== -1) { return 'Educacion'; }
        if (text.indexOf('cultur') !== -1 || text.indexOf('arte') !== -1) { return 'Cultura'; }
        return 'Entretenimiento';
    }

    function detectChannelLanguage(tvgLang, groupTitle, title, forcedLang, countryCode) {
        if (forcedLang && forcedLang !== 'multi') { return forcedLang; }
        var raw = normalizeAscii(tvgLang + ' ' + groupTitle + ' ' + title);
        if (raw.indexOf('portug') !== -1 || /\b(por|pt|pt-br)\b/.test(raw) || countryCode === 'BR') { return 'por'; }
        if (raw.indexOf('english') !== -1 || raw.indexOf('ingles') !== -1 || /\b(eng|en)\b/.test(raw)) { return 'eng'; }
        if (raw.indexOf('spanish') !== -1 || raw.indexOf('espanol') !== -1 || raw.indexOf('latino') !== -1 || /\b(spa|es)\b/.test(raw)) { return 'spa'; }
        if (countryCode === 'US' || countryCode === 'GB' || countryCode === 'UK') { return 'eng'; }
        if (countryCode === 'PE' || countryCode === 'CO' || countryCode === 'MX' ||
            countryCode === 'AR' || countryCode === 'CL' || countryCode === 'EC' ||
            countryCode === 'BO' || countryCode === 'UY' ||
            countryCode === 'ES' || countryCode === 'LATAM') { return 'spa'; }
        return 'multi';
    }

    function detectVodLanguages(groupTitle, title, tvgLang) {
        var text = normalizeAscii(groupTitle + ' ' + title + ' ' + (tvgLang || ''));
        var langs = [];
        if (text.indexOf('latino') !== -1 || text.indexOf('es-mx') !== -1 || text.indexOf('es-419') !== -1 || /\blat\b/.test(text)) { langs.push('Latino'); }
        if (text.indexOf('castellano') !== -1 || text.indexOf('espana') !== -1 || text.indexOf('es-es') !== -1 || /\[esp\]|\(esp\)/.test(text)) { langs.push('Espana'); }
        if (text.indexOf('ingles') !== -1 || text.indexOf('english') !== -1 || /\[en\]|\(en\)|\beng\b/.test(text)) { langs.push('Ingles'); }
        if (text.indexOf('subtitulado') !== -1 || text.indexOf('sub esp') !== -1 || text.indexOf('vose') !== -1 || /\[sub\]|\(sub\)/.test(text)) { langs.push('Subtitulado'); }
        if (langs.length === 0) { langs.push('Latino'); }
        return langs;
    }

    function detectContentType(groupTitle, url, title, explicitType) {
        if (explicitType === 'live' || explicitType === 'movies' ||
            explicitType === 'series' || explicitType === 'anime') {
            return explicitType;
        }
        var g = normalizeAscii(groupTitle);
        var u = String(url || '').toLowerCase();
        var t = normalizeAscii(title);

        if (g.indexOf('24/7') !== -1) { return 'live'; }
        if (g.indexOf('anime') !== -1 || g.indexOf('crunchy') !== -1 ||
            g.indexOf('animacion japonesa') !== -1 || g.indexOf('shonen') !== -1 ||
            g.indexOf('isekai') !== -1 || u.indexOf('/anime/') !== -1) { return 'anime'; }
        if (g.indexOf('serie') !== -1 || g.indexOf('temporada') !== -1 ||
            g.indexOf('novela') !== -1 || g.indexOf('telenovela') !== -1 ||
            u.indexOf('/series/') !== -1 ||
            /\b(?:s\d{1,2}\s*e\d{1,2}|t\d{1,2}\s*e\d{1,2}|\d{1,2}x\d{1,2}|temporada\s*\d+)\b/i.test(t)) { return 'series'; }
        if (g.indexOf('pelicula') !== -1 || g.indexOf('movie') !== -1 ||
            g.indexOf('vod') !== -1 || g.indexOf('estreno') !== -1 ||
            u.indexOf('/movie/') !== -1 || /\.(mp4|mkv|avi|mov)(\?|$)/.test(u)) { return 'movies'; }
        return 'live';
    }

    function detectGenres(groupTitle, title, rawGenres) {
        var out = [];
        var i;
        if (rawGenres && rawGenres.length) {
            for (i = 0; i < rawGenres.length; i++) {
                if (rawGenres[i]) { out.push(rawGenres[i]); }
            }
        }
        var text = normalizeAscii(groupTitle + ' ' + title);
        var rules = [
            { label: 'Estrenos', kws: ['estreno', '2024', '2025', '2026', 'nuevo'] },
            { label: 'Clasicos', kws: ['clasico', 'classic', 'archive', 'feature film'] },
            { label: 'Accion', kws: ['accion', 'action', 'shonen', 'aventura'] },
            { label: 'Ciencia Ficcion', kws: ['ciencia ficcion', 'sci-fi', 'scifi', 'cyber', 'futuro'] },
            { label: 'Comedia', kws: ['comedia', 'comedy', 'humor'] },
            { label: 'Terror', kws: ['terror', 'horror', 'suspenso', 'night', 'dead', 'dracula', 'nosferatu'] },
            { label: 'Animacion', kws: ['animacion', 'animation', 'anime', 'infantil'] }
        ];
        var j;
        for (i = 0; i < rules.length; i++) {
            for (j = 0; j < rules[i].kws.length; j++) {
                if (text.indexOf(rules[i].kws[j]) !== -1) {
                    if (out.indexOf(rules[i].label) === -1) { out.push(rules[i].label); }
                    break;
                }
            }
        }
        if (out.length === 0) { out.push('General'); }
        return out;
    }

    function parseEpisodePattern(rawTitle) {
        var title = trimStr(rawTitle);
        var patterns = [
            /^(.*?)\s*\bS(\d{1,2})\s*E(\d{1,3})\b\s*[-:|]*\s*(.*)$/i,
            /^(.*?)\s*\bT(\d{1,2})\s*E(\d{1,3})\b\s*[-:|]*\s*(.*)$/i,
            /^(.*?)\s*\b(\d{1,2})x(\d{1,3})\b\s*[-:|]*\s*(.*)$/i,
            /^(.*?)\s*\bTemporada\s*(\d{1,2})\s*(?:Cap(?:itulo)?\.?|Ep(?:isodio)?\.?)\s*(\d{1,3})\b\s*[-:|]*\s*(.*)$/i,
            /^(.*?)\s*\b(?:Cap(?:itulo)?\.?|Ep(?:isodio)?\.?)\s*(\d{1,3})\b\s*[-:|]*\s*(.*)$/i
        ];
        var i;
        for (i = 0; i < patterns.length; i++) {
            var m = title.match(patterns[i]);
            if (m) {
                var showName = trimStr(m[1]).replace(/[-|:]+$/, '');
                var seasonNum = (i === 4) ? 1 : parseInt(m[2], 10);
                var epNum = (i === 4) ? parseInt(m[2], 10) : parseInt(m[3], 10);
                var epSub = trimStr((i === 4) ? m[3] : m[4]);
                if (showName) {
                    return {
                        matched: true,
                        seriesTitle: showName,
                        season: seasonNum || 1,
                        episode: epNum || 1,
                        episodeTitle: epSub || ('Episodio ' + (epNum || 1))
                    };
                }
            }
        }
        return { matched: false, seriesTitle: title, season: 1, episode: 1, episodeTitle: title };
    }

    function makePlaceholder(title, type, tag) {
        if (window.TizenStream.Metadata && typeof window.TizenStream.Metadata.createPlaceholder === 'function') {
            return window.TizenStream.Metadata.createPlaceholder(title, type, tag);
        }
        return '';
    }

    function normalizeSingleItem(item, index) {
        var type = detectContentType(item.group, item.url, item.title, item.type);
        var group = trimStr(item.group) || (
            type === 'live' ? 'General' :
            (type === 'movies' ? 'Peliculas' :
            (type === 'anime' ? 'Anime' : 'Series'))
        );

        var displayTitle = (type === 'live') ? cleanDisplayChannelTitle(item.title) : trimStr(item.title);
        var country = (type === 'live')
            ? detectCountry(item.country, item.tvgId, group, displayTitle, item.forcedCountry)
            : { code: '', name: '', isLatam: false };

        var liveCat = (type === 'live') ? detectLiveCategory(group, displayTitle, item.forcedCategory) : '';
        var chLang = (type === 'live') ? detectChannelLanguage(item.language, group, displayTitle, item.forcedLanguage, country.code) : '';
        var vodLangs = item.vodLanguages || ((type !== 'live') ? detectVodLanguages(group, displayTitle, item.language) : []);
        var yearMatch = String(displayTitle || '').match(/[\(\[](19\d{2}|20\d{2})[\)\]]/);
        var genres = detectGenres(group, displayTitle, item.rawGenres);
        var demoEpg = (item.tvgId && CFG.DEMO_EPG_MAP[item.tvgId]) ? CFG.DEMO_EPG_MAP[item.tvgId] : null;
        var tabPrefix = item.publicTabId ? (item.publicTabId + '_') : '';
        var mirrorKey = (type === 'live') ? normalizeChannelName(displayTitle) : '';

        var lowUrl = String(item.url || '').toLowerCase();
        var detectedFormat = /\.mpd(\?|$)/i.test(lowUrl) || lowUrl.indexOf('.mpd') !== -1 ? 'DASH' :
                             (/\.m3u8(\?|$)/i.test(lowUrl) || lowUrl.indexOf('.m3u8') !== -1 ? 'HLS' :
                             (/\.ts(\?|$)/i.test(lowUrl) || lowUrl.indexOf('output=ts') !== -1 ? 'MPEG-TS' :
                             (type === 'live' ? 'LIVE' : (/\.mp4(\?|$)/i.test(lowUrl) ? 'MP4' : 'VOD'))));
        var hasPlayableMedia = !!(trimStr(item.url) || item.isArchiveVod || (item.mirrors && item.mirrors.length > 0));

        var obj = {
            id: item.id || ('ts_' + tabPrefix + type + '_' + index + '_' + normalizeAscii(displayTitle || '').replace(/[^a-z0-9]/g, '').substring(0, 10)),
            tmdbId: item.tmdbId || item.tmdb_id || null,
            isPlayable: hasPlayableMedia,
            catalogOnly: !hasPlayableMedia,
            license: trimStr(item.license || ''),
            playableSourceLabel: trimStr(item.sourceListName || item.license || (item.isArchiveVod ? 'Internet Archive' : 'Disponible')),
            mirrorKey: mirrorKey,
            mirrors: item.mirrors && item.mirrors.length ? item.mirrors.slice(0) : (item.url ? [trimStr(item.url)] : []),
            mirrorObjects: item.mirrorObjects && item.mirrorObjects.length ? item.mirrorObjects.slice(0) : [],
            language: item.language || (type === 'live' ? chLang : (vodLangs[0] === 'Espana' ? 'Espanol Espana' : 'Espanol Latino')),
            xtreamVodId: item.xtreamVodId || '',
            xtreamSource: item.xtreamSource || null,
            addedTs: Number(item.addedTs || 0),
            isNovela: !!item.isNovela,
            title: displayTitle || ('Stream #' + (index + 1)),
            seriesTitle: item.seriesTitle || '',
            explicitSeason: item.explicitSeason || 0,
            explicitEpisode: item.explicitEpisode || 0,
            episodeTitle: item.episodeTitle || '',
            url: trimStr(item.url),
            archiveId: item.archiveId || '',
            isArchiveVod: !!item.isArchiveVod,
            logo: trimStr(item.logo),
            poster: trimStr(item.poster || item.logo),
            backdrop: trimStr(item.backdrop || ''),
            placeholder: makePlaceholder(displayTitle, type, country.code || (type === 'live' ? 'LIVE' : 'VOD')),
            group: group,
            category: liveCat || group,
            liveCategory: liveCat,
            vodLanguages: vodLangs,
            genres: genres,
            type: type,
            isLive: type === 'live',
            is247: !!item.is247,
            country: country.name,
            countryCode: country.code,
            countryName: country.name,
            isLatam: country.isLatam,
            publicTabId: item.publicTabId || '',
            sourceListName: trimStr(item.sourceListName || ''),
            year: item.year ? String(item.year) : (yearMatch ? yearMatch[1] : ''),
            rating: item.rating ? String(item.rating) : '',
            cast: [],
            demoEpgNow: demoEpg ? demoEpg.now : '',
            demoEpgNext: demoEpg ? demoEpg.next : '',
            description: trimStr(item.description) || (
                type === 'live'
                    ? 'Senal de TV en vivo (' + country.name + ' · ' + liveCat + ').'
                    : 'Contenido VOD autorizado en ' + group + '.'
            ),
            tvgId: trimStr(item.tvgId),
            format: detectedFormat
        };

        if (type === 'live') {
            obj.isFootball = isFootballChannel(obj);
        }
        return obj;
    }

    function groupShows(rawItems, type) {
        var map = {};
        var order = [];
        var i;
        for (i = 0; i < rawItems.length; i++) {
            var ep = rawItems[i];
            var parsed = ep.explicitSeason ? {
                matched: true,
                seriesTitle: ep.seriesTitle || ep.title,
                season: ep.explicitSeason,
                episode: ep.explicitEpisode || 1,
                episodeTitle: ep.episodeTitle || ep.title
            } : parseEpisodePattern(ep.title);

            var key = normalizeAscii(parsed.seriesTitle).replace(/[^a-z0-9]+/g, '');
            if (!key) { key = ep.id; }

            ep.seriesTitle = parsed.seriesTitle;
            ep.seasonNumber = parsed.season;
            ep.episodeNumber = parsed.episode;
            ep.episodeLabel = 'T' + parsed.season + ' E' + (parsed.episode < 10 ? '0' : '') + parsed.episode;
            ep.episodeTitle = parsed.episodeTitle;

            if (!map[key]) {
                map[key] = {
                    id: 'show_' + type + '_' + key,
                    tmdbId: ep.tmdbId || null,
                    isPlayable: true,
                    catalogOnly: false,
                    playableSourceLabel: ep.playableSourceLabel || ep.sourceListName || 'Disponible',
                    license: ep.license || '',
                    isShowGroup: true,
                    title: parsed.seriesTitle,
                    seriesTitle: parsed.seriesTitle,
                    type: type,
                    isLive: false,
                    group: ep.group,
                    genres: ep.genres.slice(0),
                    vodLanguages: ep.vodLanguages ? ep.vodLanguages.slice(0) : ['Latino'],
                    sourceListName: ep.sourceListName || '',
                    logo: ep.logo,
                    poster: ep.poster,
                    backdrop: ep.backdrop || '',
                    placeholder: makePlaceholder(parsed.seriesTitle, type, type === 'anime' ? 'ANIME' : 'SERIE'),
                    description: ep.description,
                    format: 'VOD',
                    url: ep.url,
                    year: ep.year || '',
                    rating: ep.rating || '',
                    cast: [],
                    seasons: {},
                    seasonNumbers: [],
                    episodesCount: 0
                };
                order.push(map[key]);
            }

            var show = map[key];
            var sKey = String(parsed.season);
            if (!show.seasons[sKey]) {
                show.seasons[sKey] = [];
                show.seasonNumbers.push(parsed.season);
            }
            show.seasons[sKey].push(ep);
            show.episodesCount++;
            if (!show.poster && ep.poster) { show.poster = ep.poster; }
            if (!show.backdrop && ep.backdrop) { show.backdrop = ep.backdrop; }
        }

        var s;
        for (i = 0; i < order.length; i++) {
            var sh = order[i];
            sh.seasonNumbers.sort(function (a, b) { return a - b; });
            for (s = 0; s < sh.seasonNumbers.length; s++) {
                sh.seasons[String(sh.seasonNumbers[s])].sort(function (a, b) { return a.episodeNumber - b.episodeNumber; });
            }
            var fS = String(sh.seasonNumbers[0]);
            if (sh.seasons[fS] && sh.seasons[fS].length > 0) {
                sh.url = sh.seasons[fS][0].url;
            }
        }
        return order;
    }

    function buildCatalog(rawItems, sourceLabel) {
        var catalog = {
            sourceName: sourceLabel || 'Catalogo',
            all: [],
            playableById: {},
            live: [],
            customLive: [],
            movies: [],
            series: [],
            anime: [],
            countries: {},
            categories: { live: {}, movies: {}, series: {}, anime: {} }
        };

        var rawLive = [];
        var rawSeries = [];
        var rawAnime = [];
        var seenVod = {};
        var i;

        var directXtreamSeries = [];
        var directXtreamAnime = [];
        for (i = 0; i < rawItems.length; i++) {
            var item = rawItems[i];
            if (!item || (!item.url && !item.isArchiveVod && !item.isXtreamSeries)) { continue; }
            if (item.isXtreamSeries) {
                if (!item.placeholder) {
                    item.placeholder = makePlaceholder(item.title, item.type, item.type === 'anime' ? 'ANIME' : (item.isNovela ? 'NOVELA' : 'SERIE'));
                }
                if (!item.genres) {
                    item.genres = item.rawGenres && item.rawGenres.length ? item.rawGenres : [item.group || 'Series'];
                }
                if (!item.vodLanguages) {
                    item.vodLanguages = [item.language === 'Espanol Espana' ? 'Espana' : 'Latino'];
                }
                if (item.type === 'anime') {
                    directXtreamAnime.push(item);
                } else {
                    directXtreamSeries.push(item);
                }
                catalog.playableById[item.id] = item;
                continue;
            }
            var normalized = item.placeholder ? item : normalizeSingleItem(item, i);

            if (normalized.type === 'live') {
                rawLive.push(normalized);
            } else if (normalized.type === 'movies') {
                var mk = normalized.isArchiveVod ? normalized.archiveId : (normalized.url + '|' + normalized.title);
                if (!seenVod[mk]) {
                    seenVod[mk] = true;
                    catalog.movies.push(normalized);
                    catalog.all.push(normalized);
                    catalog.playableById[normalized.id] = normalized;
                }
            } else if (normalized.type === 'series') {
                rawSeries.push(normalized);
                catalog.playableById[normalized.id] = normalized;
            } else if (normalized.type === 'anime') {
                rawAnime.push(normalized);
                catalog.playableById[normalized.id] = normalized;
            }
        }

        // Agrupar espejos mirrors[] para TV en Vivo y eliminar duplicados
        catalog.live = groupChannelMirrors(rawLive);
        catalog.deduplicatedCount = Math.max(0, rawLive.length - catalog.live.length);
        for (i = 0; i < catalog.live.length; i++) {
            var lv = catalog.live[i];
            catalog.all.push(lv);
            catalog.playableById[lv.id] = lv;
            if (!lv.publicTabId) { catalog.customLive.push(lv); }
            if (lv.countryCode) {
                if (!catalog.countries[lv.countryCode]) { catalog.countries[lv.countryCode] = []; }
                catalog.countries[lv.countryCode].push(lv);
            }
        }

        catalog.series = directXtreamSeries.concat(groupShows(rawSeries, 'series'));
        catalog.anime = directXtreamAnime.concat(groupShows(rawAnime, 'anime'));
        for (i = 0; i < catalog.series.length; i++) { catalog.all.push(catalog.series[i]); }
        for (i = 0; i < catalog.anime.length; i++) { catalog.all.push(catalog.anime[i]); }

        return catalog;
    }

    function parseM3URaw(m3uText, opts) {
        var o = opts || {};
        var lines = String(m3uText || '').split(/\r?\n/);
        var items = [];
        var meta = null;
        var i;

        for (i = 0; i < lines.length; i++) {
            var line = trimStr(lines[i]);
            if (!line) { continue; }
            if (line.indexOf('#EXTINF:') === 0) {
                var commaIdx = line.lastIndexOf(',');
                var displayName = commaIdx !== -1 ? trimStr(line.substring(commaIdx + 1)) : '';
                meta = {
                    title: displayName || extractAttr(line, 'tvg-name') || 'Sin Titulo',
                    logo: extractAttr(line, 'tvg-logo'),
                    tvgId: extractAttr(line, 'tvg-id'),
                    country: extractAttr(line, 'tvg-country') || '',
                    language: extractAttr(line, 'tvg-language') || '',
                    group: extractAttr(line, 'group-title') || o.forcedCategory || 'General',
                    sourceListName: o.sourceName || ''
                };
            } else if (line.indexOf('#EXTGRP:') === 0) {
                if (meta) { meta.group = trimStr(line.substring(8)) || meta.group; }
            } else if (line.charAt(0) !== '#') {
                if (!meta) {
                    meta = {
                        title: 'Canal ' + (items.length + 1),
                        logo: '',
                        tvgId: '',
                        country: '',
                        language: '',
                        group: o.forcedCategory || 'General',
                        sourceListName: o.sourceName || ''
                    };
                }
                items.push({
                    title: meta.title,
                    logo: meta.logo,
                    tvgId: meta.tvgId,
                    country: meta.country,
                    language: meta.language,
                    group: meta.group,
                    forcedCountry: o.forcedCountry || '',
                    forcedLanguage: o.forcedLanguage || '',
                    forcedCategory: o.forcedCategory || '',
                    publicTabId: o.publicTabId || '',
                    sourceListName: meta.sourceListName,
                    type: o.forcedType || null,
                    url: line
                });
                meta = null;
            }
        }
        return items;
    }

    // Carga bajo demanda (lazy-fetch) + cache RAM + agrupacion de espejos mirrors[]
    function loadPublicTab(tabId, onSuccess, onError) {
        if (publicTabCache[tabId]) {
            onSuccess(publicTabCache[tabId], true);
            return;
        }
        var def = CFG.findPublicListById(tabId);
        if (!def) {
            if (onError) { onError('Lista publica desconocida: ' + tabId); }
            return;
        }

        httpGet(def.url, function (txt) {
            try {
                var raw = parseM3URaw(txt, {
                    sourceName: def.label,
                    forcedCountry: def.countryCode,
                    forcedLanguage: def.language,
                    forcedCategory: def.category,
                    publicTabId: def.id,
                    forcedType: 'live'
                });
                var capped = raw.slice(0, CFG.MAX_M3U_PER_SOURCE);
                var normalized = [];
                var i;
                for (i = 0; i < capped.length; i++) {
                    normalized.push(normalizeSingleItem(capped[i], i));
                }
                var grouped = groupChannelMirrors(normalized);
                putPublicTabCache(tabId, grouped);
                onSuccess(grouped, false);
            } catch (e) {
                if (onError) { onError('Error al parsear ' + def.label); }
            }
        }, function (err) {
            if (tabId === 'pe') {
                var fbRaw = parseM3URaw(CFG.PERU_FALLBACK_M3U, {
                    sourceName: 'Peru (Respaldo)',
                    forcedCountry: 'PE',
                    forcedLanguage: 'spa',
                    publicTabId: 'pe',
                    forcedType: 'live'
                });
                var fbNorm = [];
                var i;
                for (i = 0; i < fbRaw.length; i++) { fbNorm.push(normalizeSingleItem(fbRaw[i], i)); }
                var fbGrouped = groupChannelMirrors(fbNorm);
                putPublicTabCache('pe', fbGrouped);
                onSuccess(fbGrouped, false);
                return;
            }
            if (onError) { onError('No se pudo cargar ' + def.label + ' (' + err + ')'); }
        });
    }

    // Hub Futbol y Deportes: combina world_ip_tv verificada + categories/sports.m3u + listas activas/cacheadas
    function loadSportsHub(catalog, onSuccess, onError) {
        var worldItems = [];
        var sportsItems = [];
        var pending = 2;

        function finalizeSports() {
            var pool = [];
            var i;
            // Priorizar canales deportivos verificados de world_ip_tv primero
            for (i = 0; i < worldItems.length; i++) {
                if (isSportsChannel(worldItems[i])) { pool.push(worldItems[i]); }
            }
            for (i = 0; i < sportsItems.length; i++) {
                pool.push(sportsItems[i]);
            }
            if (catalog && catalog.live) {
                for (i = 0; i < catalog.live.length; i++) {
                    if (isSportsChannel(catalog.live[i])) { pool.push(catalog.live[i]); }
                }
            }
            var tabKey;
            for (tabKey in publicTabCache) {
                if (Object.prototype.hasOwnProperty.call(publicTabCache, tabKey) &&
                    tabKey !== 'cat_sports' && tabKey !== 'master_world_verified') {
                    var arr = publicTabCache[tabKey] || [];
                    for (i = 0; i < arr.length; i++) {
                        if (isSportsChannel(arr[i])) { pool.push(arr[i]); }
                    }
                }
            }
            var merged = groupChannelMirrors(pool);
            for (i = 0; i < merged.length; i++) {
                merged[i].isFootball = isFootballChannel(merged[i]);
                merged[i].isLatamSports = isLatamSportsChannel(merged[i]);
            }
            onSuccess(merged);
        }

        function doneOne() {
            pending--;
            if (pending <= 0) { finalizeSports(); }
        }

        loadPublicTab('master_world_verified', function (items) { worldItems = items || []; doneOne(); }, doneOne);
        loadPublicTab('cat_sports', function (items) { sportsItems = items || []; doneOne(); }, function () {
            if (onError) { onError('Usando canales deportivos verificados/locales.'); }
            doneOne();
        });
    }

    // Hub Canales 24/7: combina Pluto TV Latam, animation, comedy, series, movies,
    // world_ip_tv, Free-TV/IPTV, channels_24_7 del backend y m3u_24_7 de backend/sources.json
    function load247Hub(catalog, onSuccess, onError) {
        if (hub247Cache && hub247Cache.length > 0) {
            onSuccess(hub247Cache);
            return;
        }

        var tabIds = ['cat_pluto_es', 'cat_animation', 'cat_comedy', 'cat_series', 'cat_movies'];
        var extraM3u = backendM3u247Urls ? backendM3u247Urls.slice(0) : [];
        var pending = tabIds.length + extraM3u.length;
        var collected = [];
        var i;

        function finalize247() {
            var pool = [];
            var j;

            // 1. Canales 24/7 configurados explicitamente en backend/catalog.json y catalog.live
            if (catalog && catalog.live) {
                for (j = 0; j < catalog.live.length; j++) {
                    if (is247Channel(catalog.live[j])) {
                        pool.push(catalog.live[j]);
                    }
                }
            }

            // 2. Escanear listas maestras y demas pestanas ya cacheadas (world_ip_tv, Free-TV/IPTV, paises)
            var tKey;
            for (tKey in publicTabCache) {
                if (Object.prototype.hasOwnProperty.call(publicTabCache, tKey)) {
                    var arr = publicTabCache[tKey] || [];
                    for (j = 0; j < arr.length; j++) {
                        if (is247Channel(arr[j])) {
                            pool.push(arr[j]);
                        }
                    }
                }
            }

            // 3. Agregar los recolectados en las fuentes 24/7 y listas extra m3u_24_7
            for (j = 0; j < collected.length; j++) {
                pool.push(collected[j]);
            }

            var merged = groupChannelMirrors(pool);
            for (j = 0; j < merged.length; j++) {
                merged[j].is247 = true;
                merged[j].isAnime247 = isAnime247Channel(merged[j]);
                merged[j].isComedy247 = isComedy247Channel(merged[j]);
                merged[j].isSeriesCine247 = isSeriesCine247Channel(merged[j]);
            }

            hub247Cache = merged;
            onSuccess(merged);
        }

        function doneOne() {
            pending--;
            if (pending <= 0) { finalize247(); }
        }

        if (pending === 0) {
            finalize247();
            return;
        }

        for (i = 0; i < tabIds.length; i++) {
            (function (tid) {
                loadPublicTab(tid, function (items) {
                    if (items && items.length) { collected = collected.concat(items); }
                    doneOne();
                }, function () {
                    doneOne();
                });
            })(tabIds[i]);
        }

        for (i = 0; i < extraM3u.length; i++) {
            (function (m3uUrl) {
                httpGet(m3uUrl, function (txt) {
                    try {
                        var raw = parseM3URaw(txt, {
                            sourceName: 'Lista 24/7 Backend',
                            forcedCategory: '24/7',
                            forcedType: 'live'
                        }).slice(0, CFG.MAX_M3U_PER_SOURCE);
                        var k;
                        for (k = 0; k < raw.length; k++) {
                            var norm = normalizeSingleItem(raw[k], k);
                            norm.is247 = true;
                            collected.push(norm);
                        }
                    } catch (e) {}
                    doneOne();
                }, function () {
                    doneOne();
                });
            })(extraM3u[i]);
        }
    }

    // --- INTERNET ARCHIVE API (PELICULAS COMPLETAS VOD GRATUITAS) ---

    function cleanArchiveDesc(raw) {
        if (!raw) { return ''; }
        var s = Object.prototype.toString.call(raw) === '[object Array]' ? raw.join(' ') : String(raw);
        return trimStr(s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).substring(0, 320);
    }

    function loadArchiveMovies(onSuccess, onError) {
        if (archiveMoviesCache) {
            onSuccess(archiveMoviesCache);
            return;
        }
        httpGet(CFG.ARCHIVE_MOVIES_API_URL, function (txt) {
            try {
                var data = JSON.parse(txt);
                var docs = (data && data.response && data.response.docs) ? data.response.docs : [];
                var movies = [];
                var i;
                for (i = 0; i < docs.length; i++) {
                    var d = docs[i];
                    if (!d || !d.identifier) { continue; }
                    var idStr = String(d.identifier);
                    var title = trimStr(d.title || idStr);
                    var desc = cleanArchiveDesc(d.description) || 'Largometraje completo de dominio publico en Internet Archive.';
                    movies.push(normalizeSingleItem({
                        id: 'ia_' + idStr.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 28),
                        archiveId: idStr,
                        isArchiveVod: true,
                        title: title,
                        year: d.year ? String(d.year).substring(0, 4) : '',
                        description: desc,
                        poster: 'https://archive.org/services/img/' + encodeURIComponent(idStr),
                        group: 'Internet Archive · Clasicos',
                        rawGenres: ['Clasicos'],
                        vodLanguages: ['Ingles', 'Subtitulado'],
                        sourceListName: 'Internet Archive',
                        type: 'movies',
                        url: ''
                    }, i));
                }
                archiveMoviesCache = movies;
                onSuccess(movies);
            } catch (e) {
                if (onError) { onError('Error al parsear Internet Archive'); }
            }
        }, function (err) {
            if (onError) { onError('Internet Archive no disponible (' + err + ')'); }
        });
    }

    // Resuelve la URL MP4 reproducible bajo demanda via archive.org/metadata/<identifier>
    function resolveArchiveMp4(item, onSuccess, onError) {
        if (!item || !item.archiveId) {
            if (onError) { onError('Identificador Archive invalido.'); }
            return;
        }
        if (item.url && item.url.indexOf('http') === 0) {
            onSuccess(item);
            return;
        }

        var metaUrl = 'https://archive.org/metadata/' + encodeURIComponent(item.archiveId);
        httpGet(metaUrl, function (txt) {
            try {
                var data = JSON.parse(txt);
                var files = (data && data.files) ? data.files : [];
                var primaryMp4 = [];
                var secondaryMp4 = [];
                var i;

                for (i = 0; i < files.length; i++) {
                    var f = files[i];
                    if (!f || !f.name) { continue; }
                    if (/\.mp4$/i.test(f.name)) {
                        var encoded = encodeURIComponent(f.name).replace(/%2F/g, '/');
                        var fullUrl = 'https://archive.org/download/' + encodeURIComponent(item.archiveId) + '/' + encoded;
                        if (/\.ia\.mp4$/i.test(f.name)) {
                            secondaryMp4.push(fullUrl);
                        } else {
                            primaryMp4.push(fullUrl);
                        }
                    }
                }

                var allMirrors = primaryMp4.concat(secondaryMp4);
                if (allMirrors.length === 0) {
                    if (onError) { onError('No se encontro archivo MP4 compatible para esta pelicula.'); }
                    return;
                }
                item.url = allMirrors[0];
                item.mirrors = allMirrors;
                onSuccess(item);
            } catch (e) {
                if (onError) { onError('Error leyendo metadatos de Internet Archive.'); }
            }
        }, function (err) {
            if (onError) { onError('No se pudo resolver el MP4 (' + err + ').'); }
        });
    }

    // --- CONECTORES PERSONALIZADOS COMPLETOS (M3U/M3U8 MASIVO, XTREAM CODES FULL, JELLYFIN) ---

    var MAX_CUSTOM_M3U_ITEMS = 25000;
    var MAX_XTREAM_LIVE = 15000;
    var MAX_XTREAM_VOD = 15000;
    var MAX_XTREAM_SERIES = 5000;
    var xtreamSeriesInfoCache = {};
    var xtreamVodInfoCache = {};

    function detectXtreamLang(text) {
        var low = normalizeAscii(text || '');
        if (/(latino|\blat\b|es-mx|es-419|espanol latino|latam|mexico|peru|colombia|argentina|chile)/.test(low)) {
            return 'Espanol Latino';
        }
        if (/(castellano|es-es|espana|espanol espana|\besp\b)/.test(low)) {
            return 'Espanol Espana';
        }
        if (/(subtitulad|\bsub\b|\bvose\b)/.test(low)) {
            return 'Subtitulado';
        }
        if (/(espanol|\bes\b)/.test(low)) {
            return 'Espanol Latino';
        }
        return 'Idioma Original';
    }

    function xtreamLangRank(lang) {
        if (lang === 'Espanol Latino') { return 0; }
        if (lang === 'Espanol Espana') { return 1; }
        if (lang === 'Subtitulado') { return 2; }
        return 3;
    }

    function isNovelaCategory(catName, title) {
        var low = normalizeAscii((catName || '') + ' ' + (title || ''));
        return /(novela|telenovela|turcas|dorama|k-drama|kdrama|televisa|telemundo|caracol|rcn)/.test(low);
    }

    function extractYearFromTitle(title, fallbackDate) {
        var m = String(title || '').match(/\b(19\d{2}|20\d{2})\b/);
        if (m) { return m[1]; }
        var m2 = String(fallbackDate || '').match(/\b(19\d{2}|20\d{2})\b/);
        return m2 ? m2[1] : '';
    }

    function fetchCustomM3U(source, onDone) {
        httpGet(source.url, function (txt) {
            try {
                var parsed = parseM3URaw(txt, { sourceName: source.name || 'M3U' });
                if (parsed.length > MAX_CUSTOM_M3U_ITEMS) {
                    parsed = parsed.slice(0, MAX_CUSTOM_M3U_ITEMS);
                }
                var i;
                for (i = 0; i < parsed.length; i++) {
                    var it = parsed[i];
                    it.language = detectXtreamLang((it.group || '') + ' ' + (it.title || ''));
                    if (it.type === 'series' && isNovelaCategory(it.group, it.title)) {
                        it.group = 'Novelas';
                        it.isNovela = true;
                    }
                }
                parsed.sort(function (a, b) {
                    return xtreamLangRank(a.language) - xtreamLangRank(b.language);
                });
                onDone(parsed, true);
            } catch (e) { onDone([], false); }
        }, function () { onDone([], false); });
    }

    function testXtreamAccount(server, username, password, onOk, onErr) {
        var base = trimStr(server).replace(/\/+$/, '');
        var user = encodeURIComponent(trimStr(username));
        var pass = encodeURIComponent(trimStr(password));
        if (!base || !user || !pass) {
            if (onErr) { onErr('Completa servidor, usuario y contrasena.'); }
            return;
        }
        httpGet(base + '/player_api.php?username=' + user + '&password=' + pass, function (txt) {
            try {
                var data = JSON.parse(txt);
                var ui = (data && data.user_info) ? data.user_info : null;
                if (!ui || String(ui.auth) === '0') {
                    if (onErr) { onErr('Credenciales Xtream rechazadas por el servidor.'); }
                    return;
                }
                var expStr = 'Sin limite';
                if (ui.exp_date && Number(ui.exp_date) > 0) {
                    var d = new Date(Number(ui.exp_date) * 1000);
                    expStr = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
                }
                if (onOk) {
                    onOk({
                        status: ui.status || 'Active',
                        expDate: expStr,
                        activeCons: ui.active_cons || '0',
                        maxCons: ui.max_connections || '1'
                    });
                }
            } catch (e) {
                if (onErr) { onErr('Respuesta invalida del servidor Xtream.'); }
            }
        }, function () {
            if (onErr) { onErr('No se pudo conectar al servidor Xtream.'); }
        });
    }

    function fetchXtreamSource(source, onDone) {
        var base = trimStr(source.server).replace(/\/+$/, '');
        var user = encodeURIComponent(trimStr(source.user));
        var pass = encodeURIComponent(trimStr(source.pass));
        if (!base || !user || !pass) { onDone([], false); return; }

        var apiBase = base + '/player_api.php?username=' + user + '&password=' + pass;
        var res = { liveCats: {}, vodCats: {}, serCats: {}, live: [], vod: [], series: [] };
        var pending = 6;

        function mapCats(txt) {
            var m = {};
            try {
                var arr = JSON.parse(txt);
                var i;
                for (i = 0; i < arr.length; i++) { m[String(arr[i].category_id)] = arr[i].category_name || 'General'; }
            } catch (e) {}
            return m;
        }

        function doneOne() {
            pending--;
            if (pending > 0) { return; }
            var items = [];
            var CHUNK_SIZE = 2000;

            function processLiveChunk(offset) {
                var end = Math.min(res.live.length, offset + CHUNK_SIZE);
                var i;
                for (i = offset; i < end; i++) {
                    var ch = res.live[i];
                    var lCat = res.liveCats[String(ch.category_id)] || 'TV en Vivo';
                    var lLang = detectXtreamLang(lCat + ' ' + (ch.name || ''));
                    var liveUrl = base + '/live/' + user + '/' + pass + '/' + ch.stream_id + '.m3u8';
                    items.push({
                        id: 'xt_l_' + source.id + '_' + ch.stream_id,
                        title: ch.name || ('Canal ' + ch.stream_id),
                        url: liveUrl,
                        mirrors: [liveUrl],
                        logo: ch.stream_icon || '',
                        poster: ch.stream_icon || '',
                        tvgId: ch.epg_channel_id || '',
                        group: lCat,
                        language: lLang,
                        sourceListName: source.name || 'Xtream',
                        type: 'live',
                        isLive: true
                    });
                }
                if (end < res.live.length) {
                    setTimeout(function () { processLiveChunk(end); }, 0);
                } else {
                    processVodChunk(0, []);
                }
            }

            function processVodChunk(offset, vodItems) {
                var end = Math.min(res.vod.length, offset + CHUNK_SIZE);
                var i;
                for (i = offset; i < end; i++) {
                    var mv = res.vod[i];
                    var ext = mv.container_extension || 'mp4';
                    var catName = res.vodCats[String(mv.category_id)] || 'Peliculas';
                    var vLang = detectXtreamLang(catName + ' ' + (mv.name || ''));
                    var vUrl = base + '/movie/' + user + '/' + pass + '/' + mv.stream_id + '.' + ext;
                    var vType = detectContentType(catName, '', mv.name, null) === 'anime' ? 'anime' : 'movies';
                    vodItems.push({
                        id: 'xt_v_' + source.id + '_' + mv.stream_id,
                        title: mv.name || ('Pelicula ' + mv.stream_id),
                        url: vUrl,
                        mirrors: [vUrl],
                        logo: mv.stream_icon || '',
                        poster: mv.stream_icon || '',
                        backdrop: mv.stream_icon || '',
                        rating: mv.rating ? String(mv.rating) : '',
                        year: extractYearFromTitle(mv.name, ''),
                        addedTs: Number(mv.added || 0),
                        group: catName,
                        language: vLang,
                        sourceListName: source.name || 'Xtream',
                        xtreamVodId: String(mv.stream_id),
                        xtreamSource: { server: base, user: trimStr(source.user), pass: trimStr(source.pass) },
                        type: vType,
                        isLive: false
                    });
                }
                if (end < res.vod.length) {
                    setTimeout(function () { processVodChunk(end, vodItems); }, 0);
                } else {
                    vodItems.sort(function (a, b) {
                        var lr = xtreamLangRank(a.language) - xtreamLangRank(b.language);
                        if (lr !== 0) { return lr; }
                        return (b.addedTs || 0) - (a.addedTs || 0);
                    });
                    for (i = 0; i < vodItems.length; i++) { items.push(vodItems[i]); }
                    processSeriesChunk(0, []);
                }
            }

            function processSeriesChunk(offset, serItems) {
                var end = Math.min(res.series.length, offset + CHUNK_SIZE);
                var i;
                for (i = offset; i < end; i++) {
                    var sr = res.series[i];
                    var sCat = res.serCats[String(sr.category_id)] || 'Series';
                    var sLang = detectXtreamLang(sCat + ' ' + (sr.name || '') + ' ' + (sr.genre || ''));
                    var isAnime = detectContentType(sCat + ' ' + (sr.genre || ''), '', sr.name, null) === 'anime';
                    var isNovela = (!isAnime) && isNovelaCategory(sCat + ' ' + (sr.genre || ''), sr.name);
                    var bd = '';
                    if (sr.backdrop_path && Object.prototype.toString.call(sr.backdrop_path) === '[object Array]' && sr.backdrop_path.length > 0) {
                        bd = sr.backdrop_path[0];
                    } else if (typeof sr.backdrop_path === 'string') {
                        bd = sr.backdrop_path;
                    }
                    serItems.push({
                        id: 'xt_s_' + source.id + '_' + sr.series_id,
                        title: sr.name || ('Serie ' + sr.series_id),
                        poster: sr.cover || '',
                        logo: sr.cover || '',
                        backdrop: bd || sr.cover || '',
                        description: sr.plot || '',
                        year: extractYearFromTitle(sr.name, sr.releaseDate),
                        rating: sr.rating ? String(sr.rating) : '',
                        rawGenres: sr.genre ? String(sr.genre).split(/[,\/]+/) : [sCat],
                        group: isNovela ? 'Novelas' : sCat,
                        language: sLang,
                        isNovela: isNovela,
                        isShowGroup: true,
                        isXtreamSeries: true,
                        xtreamSeriesId: String(sr.series_id),
                        xtreamSource: { server: base, user: trimStr(source.user), pass: trimStr(source.pass) },
                        seasons: {},
                        seasonNumbers: [],
                        episodesCount: 0,
                        addedTs: Number(sr.last_modified || 0),
                        sourceListName: source.name || 'Xtream',
                        type: isAnime ? 'anime' : 'series',
                        isLive: false
                    });
                }
                if (end < res.series.length) {
                    setTimeout(function () { processSeriesChunk(end, serItems); }, 0);
                } else {
                    serItems.sort(function (a, b) {
                        var lr = xtreamLangRank(a.language) - xtreamLangRank(b.language);
                        if (lr !== 0) { return lr; }
                        return (b.addedTs || 0) - (a.addedTs || 0);
                    });
                    for (i = 0; i < serItems.length; i++) { items.push(serItems[i]); }
                    if (items.length > 0) { onDone(items, true); return; }
                    var m3uUrl = base + '/get.php?username=' + user + '&password=' + pass + '&type=m3u_plus&output=m3u8';
                    httpGet(m3uUrl, function (txt) {
                        onDone(parseM3URaw(txt, { sourceName: source.name || 'Xtream' }).slice(0, MAX_CUSTOM_M3U_ITEMS), true);
                    }, function () { onDone([], false); });
                }
            }

            processLiveChunk(0);
        }

        httpGet(apiBase + '&action=get_live_categories', function (t) { res.liveCats = mapCats(t); doneOne(); }, doneOne);
        httpGet(apiBase + '&action=get_vod_categories', function (t) { res.vodCats = mapCats(t); doneOne(); }, doneOne);
        httpGet(apiBase + '&action=get_series_categories', function (t) { res.serCats = mapCats(t); doneOne(); }, doneOne);
        httpGet(apiBase + '&action=get_live_streams', function (t) {
            try { var a = JSON.parse(t); if (a && a.length) { res.live = a.slice(0, MAX_XTREAM_LIVE); } } catch (e) {}
            doneOne();
        }, doneOne);
        httpGet(apiBase + '&action=get_vod_streams', function (t) {
            try { var a = JSON.parse(t); if (a && a.length) { res.vod = a.slice(0, MAX_XTREAM_VOD); } } catch (e) {}
            doneOne();
        }, doneOne);
        httpGet(apiBase + '&action=get_series', function (t) {
            try { var a = JSON.parse(t); if (a && a.length) { res.series = a.slice(0, MAX_XTREAM_SERIES); } } catch (e) {}
            doneOne();
        }, doneOne);
    }

    function fetchXtreamSeriesInfo(item, onDone) {
        if (!item || !item.xtreamSource || !item.xtreamSeriesId) {
            if (onDone) { onDone(false, item); }
            return;
        }
        var cacheKey = item.id;
        if (xtreamSeriesInfoCache[cacheKey]) {
            var cached = xtreamSeriesInfoCache[cacheKey];
            item.seasons = cached.seasons;
            item.seasonNumbers = cached.seasonNumbers;
            item.episodesCount = cached.episodesCount;
            if (cached.description && !item.description) { item.description = cached.description; }
            if (cached.backdrop && !item.backdrop) { item.backdrop = cached.backdrop; }
            if (onDone) { onDone(true, item); }
            return;
        }
        var base = trimStr(item.xtreamSource.server).replace(/\/+$/, '');
        var user = encodeURIComponent(trimStr(item.xtreamSource.user));
        var pass = encodeURIComponent(trimStr(item.xtreamSource.pass));
        var url = base + '/player_api.php?username=' + user + '&password=' + pass + '&action=get_series_info&series_id=' + encodeURIComponent(item.xtreamSeriesId);

        httpGet(url, function (txt) {
            try {
                var data = JSON.parse(txt);
                var info = (data && data.info) ? data.info : {};
                var epsObj = (data && data.episodes) ? data.episodes : {};
                var seasonsMap = {};
                var seasonNums = [];
                var totalEps = 0;
                var sKey, list, i, ep, sNum, eNum, ext, epUrl;

                for (sKey in epsObj) {
                    if (!Object.prototype.hasOwnProperty.call(epsObj, sKey)) { continue; }
                    list = epsObj[sKey];
                    if (!list || !list.length) { continue; }
                    sNum = parseInt(sKey, 10) || 1;
                    seasonsMap[String(sNum)] = [];
                    seasonNums.push(sNum);
                    for (i = 0; i < list.length; i++) {
                        ep = list[i];
                        eNum = parseInt(ep.episode_num, 10) || (i + 1);
                        ext = ep.container_extension || 'mp4';
                        epUrl = base + '/series/' + user + '/' + pass + '/' + ep.id + '.' + ext;
                        seasonsMap[String(sNum)].push({
                            id: item.id + '_s' + sNum + 'e' + eNum,
                            title: item.title + ' - T' + sNum + 'E' + eNum + (ep.title ? (' ' + ep.title) : ''),
                            episodeTitle: ep.title || ('Episodio ' + eNum),
                            seasonNumber: sNum,
                            episodeNumber: eNum,
                            duration: (ep.info && ep.info.duration) ? ep.info.duration : '',
                            poster: (ep.info && ep.info.movie_image) ? ep.info.movie_image : (item.poster || ''),
                            url: epUrl,
                            mirrors: [epUrl],
                            type: item.type || 'series',
                            isLive: false,
                            format: ext.toUpperCase()
                        });
                        totalEps++;
                    }
                    seasonsMap[String(sNum)].sort(function (a, b) { return a.episodeNumber - b.episodeNumber; });
                }
                seasonNums.sort(function (a, b) { return a - b; });

                item.seasons = seasonsMap;
                item.seasonNumbers = seasonNums;
                item.episodesCount = totalEps;
                if (info.plot) { item.description = info.plot; }
                if (info.genre) { item.rawGenres = String(info.genre).split(/[,\/]+/); }
                if (info.backdrop_path && info.backdrop_path.length) {
                    item.backdrop = typeof info.backdrop_path === 'string' ? info.backdrop_path : info.backdrop_path[0];
                }
                if (totalEps > 0) {
                    var firstSeason = seasonsMap[String(seasonNums[0])];
                    if (firstSeason && firstSeason[0]) {
                        item.url = firstSeason[0].url;
                        item.mirrors = [firstSeason[0].url];
                    }
                }
                xtreamSeriesInfoCache[cacheKey] = {
                    seasons: seasonsMap,
                    seasonNumbers: seasonNums,
                    episodesCount: totalEps,
                    description: item.description,
                    backdrop: item.backdrop
                };
                if (onDone) { onDone(totalEps > 0, item); }
            } catch (e) {
                if (onDone) { onDone(false, item); }
            }
        }, function () {
            if (onDone) { onDone(false, item); }
        });
    }

    function fetchXtreamVodInfo(item, onDone) {
        if (!item || !item.xtreamSource || !item.xtreamVodId) {
            if (onDone) { onDone(false, item); }
            return;
        }
        if (xtreamVodInfoCache[item.id]) {
            var c = xtreamVodInfoCache[item.id];
            if (c.description) { item.description = c.description; }
            if (c.backdrop) { item.backdrop = c.backdrop; }
            if (c.year) { item.year = c.year; }
            if (onDone) { onDone(true, item); }
            return;
        }
        var base = trimStr(item.xtreamSource.server).replace(/\/+$/, '');
        var user = encodeURIComponent(trimStr(item.xtreamSource.user));
        var pass = encodeURIComponent(trimStr(item.xtreamSource.pass));
        var url = base + '/player_api.php?username=' + user + '&password=' + pass + '&action=get_vod_info&vod_id=' + encodeURIComponent(item.xtreamVodId);
        httpGet(url, function (txt) {
            try {
                var data = JSON.parse(txt);
                var info = (data && data.info) ? data.info : {};
                if (info.plot || info.description) { item.description = info.plot || info.description; }
                if (info.genre) { item.rawGenres = String(info.genre).split(/[,\/]+/); }
                if (info.releasedate) { item.year = extractYearFromTitle(item.title, info.releasedate); }
                if (info.backdrop_path && info.backdrop_path.length) {
                    item.backdrop = typeof info.backdrop_path === 'string' ? info.backdrop_path : info.backdrop_path[0];
                }
                xtreamVodInfoCache[item.id] = {
                    description: item.description || '',
                    backdrop: item.backdrop || '',
                    year: item.year || ''
                };
                if (onDone) { onDone(true, item); }
            } catch (e) {
                if (onDone) { onDone(false, item); }
            }
        }, function () {
            if (onDone) { onDone(false, item); }
        });
    }

    function fetchJellyfinSource(source, onDone) {
        var base = trimStr(source.server).replace(/\/+$/, '');
        var apiKey = trimStr(source.apiKey);
        var userId = trimStr(source.userId);
        if (!base || !apiKey || !userId) { onDone([], false); return; }

        var url = base + '/Users/' + encodeURIComponent(userId) + '/Items' +
            '?Recursive=true&IncludeItemTypes=Movie,Episode' +
            '&Fields=Overview,Genres,ProductionYear,CommunityRating,SeriesName,ParentIndexNumber,IndexNumber' +
            '&Limit=250&api_key=' + encodeURIComponent(apiKey);

        httpGet(url, function (txt) {
            try {
                var data = JSON.parse(txt);
                var raw = (data && data.Items) ? data.Items : [];
                var items = [];
                var i;
                for (i = 0; i < raw.length; i++) {
                    var jf = raw[i];
                    var isEp = (jf.Type === 'Episode');
                    var genres = jf.Genres || [];
                    var isAnime = normalizeAscii(genres.join(' ') + ' ' + (jf.SeriesName || jf.Name || '')).indexOf('anime') !== -1;
                    var itemType = isAnime ? 'anime' : (isEp ? 'series' : 'movies');
                    var imgId = (isEp && jf.SeriesId) ? jf.SeriesId : jf.Id;

                    items.push({
                        id: 'jf_' + jf.Id,
                        title: isEp ? ((jf.SeriesName || 'Serie') + ' - ' + (jf.Name || 'Episodio')) : (jf.Name || 'Pelicula'),
                        seriesTitle: isEp ? (jf.SeriesName || 'Serie') : '',
                        explicitSeason: isEp ? (jf.ParentIndexNumber || 1) : 0,
                        explicitEpisode: isEp ? (jf.IndexNumber || 1) : 0,
                        episodeTitle: isEp ? (jf.Name || '') : '',
                        url: base + '/Videos/' + jf.Id + '/stream?static=true&api_key=' + encodeURIComponent(apiKey),
                        poster: base + '/Items/' + imgId + '/Images/Primary?maxWidth=400&api_key=' + encodeURIComponent(apiKey),
                        backdrop: base + '/Items/' + imgId + '/Images/Backdrop/0?maxWidth=1280&api_key=' + encodeURIComponent(apiKey),
                        description: jf.Overview || '',
                        year: jf.ProductionYear || '',
                        rating: typeof jf.CommunityRating === 'number' ? jf.CommunityRating.toFixed(1) : '',
                        rawGenres: genres,
                        group: genres.length > 0 ? genres[0] : (source.name || 'Jellyfin'),
                        sourceListName: source.name || 'Jellyfin',
                        type: itemType
                    });
                }
                onDone(items, true);
            } catch (e) { onDone([], false); }
        }, function () { onDone([], false); });
    }

    // --- CARGADOR AUTOMATICO DE CATALOGO BACKEND (/api/catalog) ---

    function sortMirrorObjectsByLang(mirrorObjects, preferredLang) {
        var list = (mirrorObjects || []).slice(0);
        var wantSpain = (preferredLang === 'es-ES');
        list.sort(function (a, b) {
            var la = normalizeAscii(a.lang || '');
            var lb = normalizeAscii(b.lang || '');
            var sa = wantSpain
                ? (la.indexOf('espana') !== -1 || la.indexOf('cast') !== -1 ? 0 : (la.indexOf('latino') !== -1 ? 1 : 2))
                : (la.indexOf('latino') !== -1 ? 0 : (la.indexOf('espana') !== -1 ? 1 : 2));
            var sb = wantSpain
                ? (lb.indexOf('espana') !== -1 || lb.indexOf('cast') !== -1 ? 0 : (lb.indexOf('latino') !== -1 ? 1 : 2))
                : (lb.indexOf('latino') !== -1 ? 0 : (lb.indexOf('espana') !== -1 ? 1 : 2));
            return sa - sb;
        });
        return list;
    }

    function extractMirrorUrls(mirrorObjects) {
        var urls = [];
        var i;
        for (i = 0; i < mirrorObjects.length; i++) {
            if (mirrorObjects[i] && mirrorObjects[i].url && urls.indexOf(mirrorObjects[i].url) === -1) {
                urls.push(mirrorObjects[i].url);
            }
        }
        return urls;
    }

    function collectLanguagesFromMirrors(mirrorObjects, fallbackLang) {
        var langs = [];
        var i;
        for (i = 0; i < mirrorObjects.length; i++) {
            var l = trimStr(mirrorObjects[i] && mirrorObjects[i].lang);
            if (l) {
                var norm = normalizeAscii(l);
                var label = norm.indexOf('espana') !== -1 || norm.indexOf('cast') !== -1 ? 'Espana' :
                            (norm.indexOf('ingles') !== -1 || norm.indexOf('eng') !== -1 ? 'Ingles' :
                            (norm.indexOf('sub') !== -1 ? 'Subtitulado' : 'Latino'));
                if (langs.indexOf(label) === -1) { langs.push(label); }
            }
        }
        if (langs.length === 0 && fallbackLang) {
            langs.push(fallbackLang);
        }
        return langs.length > 0 ? langs : ['Latino'];
    }

    function loadBackendCatalog(resolverUrl, preferredLang, onSuccess, onError) {
        var base = trimStr(resolverUrl).replace(/\/+$/, '');
        if (!base) {
            if (onError) { onError('Sin URL de Resolver'); }
            return;
        }

        var xhr = new XMLHttpRequest();
        xhr.open('GET', base + '/api/catalog', true);
        xhr.timeout = 4500; // Timeout corto para no retrasar el arranque si el backend esta apagado

        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (xhr.status < 200 || xhr.status >= 300) {
                if (onError) { onError('HTTP ' + xhr.status); }
                return;
            }
            try {
                var data = JSON.parse(xhr.responseText);
                var outItems = [];
                var i;
                var s;
                var e;

                // 1. Peliculas del backend
                var movies = (data && data.movies) ? data.movies : [];
                for (i = 0; i < movies.length; i++) {
                    var mv = movies[i];
                    if (!mv || !mv.mirrors || mv.mirrors.length === 0) { continue; }
                    var mSorted = sortMirrorObjectsByLang(mv.mirrors, preferredLang);
                    var mUrls = extractMirrorUrls(mSorted);
                    if (mUrls.length === 0) { continue; }
                    outItems.push({
                        id: mv.id || ('bk_mov_' + i),
                        tmdbId: mv.tmdb_id || null,
                        title: mv.title || 'Pelicula',
                        year: mv.year || '',
                        poster: mv.poster || '',
                        backdrop: mv.backdrop || '',
                        description: mv.description || '',
                        license: mv.license || 'Catalogo Autorizado',
                        group: mv.category || 'Catalogo Autorizado',
                        rawGenres: mv.category ? [mv.category, 'Dominio Publico'] : ['Dominio Publico'],
                        vodLanguages: collectLanguagesFromMirrors(mSorted, mv.language),
                        sourceListName: mv.license || 'Catalogo Autorizado',
                        type: 'movies',
                        url: mUrls[0],
                        mirrors: mUrls,
                        mirrorObjects: mSorted
                    });
                }

                // 2. Series y Anime (con temporadas y episodios ya estructurados)
                function ingestShows(arr, forcedType) {
                    if (!arr) { return; }
                    for (i = 0; i < arr.length; i++) {
                        var sh = arr[i];
                        if (!sh || !sh.seasons || !sh.seasons.length) { continue; }
                        for (s = 0; s < sh.seasons.length; s++) {
                            var sea = sh.seasons[s];
                            var sNum = parseInt(sea.season, 10) || (s + 1);
                            var eps = sea.episodes || [];
                            for (e = 0; e < eps.length; e++) {
                                var ep = eps[e];
                                if (!ep || !ep.mirrors || ep.mirrors.length === 0) { continue; }
                                var epSorted = sortMirrorObjectsByLang(ep.mirrors, preferredLang);
                                var epUrls = extractMirrorUrls(epSorted);
                                if (epUrls.length === 0) { continue; }
                                var epNum = parseInt(ep.episode, 10) || (e + 1);
                                outItems.push({
                                    id: (sh.id || ('bk_' + forcedType + '_' + i)) + '_s' + sNum + 'e' + epNum,
                                    tmdbId: sh.tmdb_id || null,
                                    title: (sh.title || 'Serie') + ' - ' + (ep.title || ('Episodio ' + epNum)),
                                    seriesTitle: sh.title || 'Serie',
                                    explicitSeason: sNum,
                                    explicitEpisode: epNum,
                                    episodeTitle: ep.title || ('Episodio ' + epNum),
                                    year: sh.year || '',
                                    poster: sh.poster || '',
                                    backdrop: sh.backdrop || '',
                                    description: sh.description || '',
                                    license: sh.license || 'Catalogo Autorizado',
                                    group: sh.category || (forcedType === 'anime' ? 'Anime' : 'Series'),
                                    rawGenres: sh.category ? [sh.category, 'Dominio Publico'] : ['Dominio Publico'],
                                    vodLanguages: collectLanguagesFromMirrors(epSorted, sh.language),
                                    sourceListName: sh.license || 'Catalogo Autorizado',
                                    type: forcedType,
                                    url: epUrls[0],
                                    mirrors: epUrls,
                                    mirrorObjects: epSorted
                                });
                            }
                        }
                    }
                }

                ingestShows(data && data.series, 'series');
                ingestShows(data && data.anime, 'anime');

                // 3. Canales 24/7 y URLs m3u_24_7 adicionales desde backend/catalog.json y sources.json
                var ch247 = (data && data.channels_24_7) ? data.channels_24_7 : [];
                for (i = 0; i < ch247.length; i++) {
                    var cItem = ch247[i];
                    if (!cItem) { continue; }
                    var cMirrors = (cItem.mirrors && cItem.mirrors.length)
                        ? sortMirrorObjectsByLang(cItem.mirrors, preferredLang)
                        : (cItem.url ? [{ server: 'Backend 24/7', lang: cItem.language || 'Latino', url: cItem.url }] : []);
                    var cUrls = extractMirrorUrls(cMirrors);
                    if (cUrls.length === 0) { continue; }
                    outItems.push({
                        id: cItem.id || ('bk_247_' + i),
                        title: cItem.title || ('Canal 24/7 #' + (i + 1)),
                        group: cItem.group || 'Canales 24/7',
                        country: cItem.country || 'LATAM',
                        language: cItem.language || 'spa',
                        logo: cItem.logo || '',
                        sourceListName: 'Backend 24/7',
                        type: 'live',
                        is247: true,
                        url: cUrls[0],
                        mirrors: cUrls,
                        mirrorObjects: cMirrors
                    });
                }

                if (data && Object.prototype.toString.call(data.m3u_24_7) === '[object Array]') {
                    backendM3u247Urls = data.m3u_24_7.slice(0);
                    hub247Cache = null;
                }

                onSuccess(outItems, {
                    movies: movies.length,
                    series: (data && data.series) ? data.series.length : 0,
                    anime: (data && data.anime) ? data.anime.length : 0,
                    channels247: ch247.length
                });
            } catch (ex) {
                if (onError) { onError('Error JSON catalogo backend'); }
            }
        };

        xhr.ontimeout = function () { if (onError) { onError('Timeout backend'); } };
        xhr.onerror = function () { if (onError) { onError('Backend desconectado'); } };
        try { xhr.send(null); } catch (ex2) { if (onError) { onError(ex2.message); } }
    }

    function importPageToBackend(resolverUrl, payload, onSuccess, onError) {
        var base = trimStr(resolverUrl).replace(/\/+$/, '');
        if (!base) {
            if (onError) { onError('Configura primero la URL del Resolver.'); }
            return;
        }
        var xhr = new XMLHttpRequest();
        xhr.open('POST', base + '/api/catalog/import-page', true);
        xhr.timeout = 16000;
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    onSuccess(JSON.parse(xhr.responseText));
                } catch (e) {
                    if (onError) { onError('Respuesta invalida del backend.'); }
                }
            } else {
                var msg = 'HTTP ' + (xhr.status || 'sin conexion');
                try {
                    var errObj = JSON.parse(xhr.responseText);
                    if (errObj && errObj.detail) { msg = errObj.detail; }
                } catch (e2) {}
                if (onError) { onError(msg); }
            }
        };
        xhr.ontimeout = function () { if (onError) { onError('Tiempo agotado extrayendo pagina.'); } };
        xhr.onerror = function () { if (onError) { onError('No se pudo conectar al Resolver (' + base + ').'); } };
        try { xhr.send(JSON.stringify(payload)); } catch (ex) { if (onError) { onError(ex.message); } }
    }

    function importCategoryToBackend(resolverUrl, payload, onSuccess, onError) {
        var base = trimStr(resolverUrl).replace(/\/+$/, '');
        if (!base) {
            if (onError) { onError('Configura primero la URL del Resolver.'); }
            return;
        }
        var xhr = new XMLHttpRequest();
        xhr.open('POST', base + '/api/catalog/import-category', true);
        xhr.timeout = 45000;
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    onSuccess(JSON.parse(xhr.responseText));
                } catch (e) {
                    if (onError) { onError('Respuesta invalida del backend.'); }
                }
            } else {
                var msg = 'HTTP ' + (xhr.status || 'sin conexion');
                try {
                    var errObj = JSON.parse(xhr.responseText);
                    if (errObj && errObj.detail) { msg = errObj.detail; }
                } catch (e2) {}
                if (onError) { onError(msg); }
            }
        };
        xhr.ontimeout = function () { if (onError) { onError('Tiempo agotado importando categoria.'); } };
        xhr.onerror = function () { if (onError) { onError('No se pudo conectar al Resolver (' + base + ').'); } };
        try { xhr.send(JSON.stringify(payload)); } catch (ex) { if (onError) { onError(ex.message); } }
    }

    // Sincroniza configuracion segura y fuentes agregadas en el Panel Admin (/admin) sin reinstalar .wgt
    function isRemoteCloudBackend(u) {
        var s = String(u || '').toLowerCase();
        return /^https:\/\//.test(s) && s.indexOf('127.0.0.1') === -1 && s.indexOf('localhost') === -1 && s.indexOf('192.168.') === -1 && s.indexOf('10.') === -1;
    }

    function loadClientConfig(resolverUrl, onSuccess, onError) {
        var base = trimStr(resolverUrl).replace(/\/+$/, '');
        if (!base) {
            if (onError) { onError('Sin backend configurado'); }
            return;
        }
        var isRemote = isRemoteCloudBackend(base);
        var wakeTimer = null;
        if (isRemote) {
            wakeTimer = setTimeout(function () {
                if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
                    window.TizenStream.UI.showToast('Iniciando servidor remoto\u2026');
                }
            }, 2500);
        }
        function clearWake() { if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; } }
        var xhr = new XMLHttpRequest();
        xhr.open('GET', base + '/api/client-config', true);
        xhr.timeout = isRemote ? (CFG.REMOTE_COLD_START_TIMEOUT_MS || 120000) : 4500;
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            clearWake();
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    onSuccess(JSON.parse(xhr.responseText));
                } catch (e) {
                    if (onError) { onError('JSON invalido en client-config'); }
                }
            } else if (onError) {
                onError('HTTP ' + (xhr.status || '0'));
            }
        };
        xhr.ontimeout = function () { clearWake(); if (onError) { onError('Timeout client-config'); } };
        xhr.onerror = function () { clearWake(); if (onError) { onError('Backend no disponible'); } };
        try { xhr.send(null); } catch (e2) { if (onError) { onError(e2.message); } }
    }

    function loadAllSources(settings, onComplete, extraAdminSources) {
        var pubMap = (settings && settings.enabledPublicLists) ? settings.enabledPublicLists : { master_world_verified: true, pe: true };
        var enabledPubIds = [];
        var i;
        for (i = 0; i < CFG.PUBLIC_LIST_CATALOG.length; i++) {
            if (pubMap[CFG.PUBLIC_LIST_CATALOG[i].id]) {
                enabledPubIds.push(CFG.PUBLIC_LIST_CATALOG[i].id);
            }
        }

        var customActive = [];
        var seenSrcIds = {};
        var userSources = (settings && settings.sources) ? settings.sources : [];
        for (i = 0; i < userSources.length; i++) {
            if (userSources[i] && userSources[i].enabled) {
                seenSrcIds[userSources[i].id] = true;
                customActive.push(userSources[i]);
            }
        }
        var adminSources = extraAdminSources || [];
        for (i = 0; i < adminSources.length; i++) {
            var asrc = adminSources[i];
            if (asrc && asrc.enabled !== false && !seenSrcIds[asrc.id]) {
                seenSrcIds[asrc.id] = true;
                customActive.push(asrc);
            }
        }

        var hasResolver = !!(settings && trimStr(settings.resolverUrl));
        var combined = [];
        var backendItems = [];
        var backendStats = null;

        if (settings && settings.includeDefaultOpen !== false) {
            combined = combined.concat(parseM3URaw(CFG.DEFAULT_VOD_AND_BACKUP_M3U, { sourceName: 'Dominio Publico' }));
        }

        // Internet Archive se carga bajo demanda en la pestana Clasicos (para no dominar Peliculas)
        var pending = enabledPubIds.length + customActive.length + (hasResolver ? 1 : 0);
        if (pending === 0) {
            onComplete(buildCatalog(combined, 'Catalogo Local'));
            return;
        }
        var okCount = 0;
        var labels = [];

        function doneTask(items, ok, label, isBackend) {
            if (items && items.length > 0) {
                if (isBackend) {
                    backendItems = items;
                } else {
                    combined = items.concat(combined);
                }
            }
            if (ok && label) {
                okCount++;
                labels.push(label);
            }
            pending--;
            if (pending <= 0) {
                var finalRaw = backendItems.concat(combined);
                var title = okCount === 0 ? 'Respaldo Local' :
                            (okCount === 1 ? labels[0] : (okCount + ' Fuentes Activas'));
                var catalog = buildCatalog(finalRaw, title);
                catalog.backendStats = backendStats;
                onComplete(catalog);
            }
        }

        if (hasResolver) {
            loadBackendCatalog(settings.resolverUrl, settings.preferredLang || 'es-MX', function (bItems, stats) {
                backendStats = stats;
                doneTask(bItems, true, 'Catalogo Resolver', true);
            }, function () {
                doneTask([], false, '', true);
            });
        }

        for (i = 0; i < enabledPubIds.length; i++) {
            (function (pid) {
                var def = CFG.findPublicListById(pid);
                loadPublicTab(pid, function (items) {
                    doneTask(items, true, def ? def.label : pid, false);
                }, function () {
                    doneTask([], false, '', false);
                });
            })(enabledPubIds[i]);
        }

        for (i = 0; i < customActive.length; i++) {
            (function (src) {
                if (src.type === 'xtream') {
                    fetchXtreamSource(src, function (items, ok) { doneTask(items, ok, src.name || 'Xtream', false); });
                } else if (src.type === 'jellyfin') {
                    fetchJellyfinSource(src, function (items, ok) { doneTask(items, ok, src.name || 'Jellyfin', false); });
                } else if (window.TizenStream.ProviderEngine && window.TizenStream.ProviderEngine.getAdapter(src.type)) {
                    var modAdapter = window.TizenStream.ProviderEngine.getAdapter(src.type);
                    modAdapter.loadItems(src, function (items, ok) { doneTask(items, ok, src.name || src.type, false); });
                } else {
                    fetchCustomM3U(src, function (items, ok) { doneTask(items, ok, src.name || 'M3U', false); });
                }
            })(customActive[i]);
        }
    }

    function getOfflineFallbackCatalog() {
        var peRaw = parseM3URaw(CFG.PERU_FALLBACK_M3U, {
            sourceName: 'Peru (Respaldo)',
            forcedCountry: 'PE',
            forcedLanguage: 'spa',
            publicTabId: 'pe',
            forcedType: 'live'
        });
        var vodRaw = parseM3URaw(CFG.DEFAULT_VOD_AND_BACKUP_M3U, { sourceName: 'Open Demo' });
        return buildCatalog(peRaw.concat(vodRaw), 'Peru + Open Demo');
    }

    /* ----------------------------------------------------------------------
       MODULO EPG XMLTV INTEGRADO (window.TizenStream.EPG)
       ---------------------------------------------------------------------- */

    var epgState = { loaded: false, byChannel: {}, channels: 0, programmes: 0, timezone: CFG.DEFAULT_TIMEZONE || 'America/Lima' };

    function normKey(s) {
        return trimStr(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
    }

    function parseXmltvDate(str) {
        var m = trimStr(str).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?/);
        if (!m) { return 0; }
        var utc = Date.UTC(
            parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10),
            parseInt(m[4], 10), parseInt(m[5], 10), parseInt(m[6], 10)
        );
        if (m[7]) {
            var sign = (m[7] === '+') ? 1 : -1;
            utc = utc - (sign * ((parseInt(m[8], 10) * 60) + parseInt(m[9], 10)) * 60000);
        }
        return utc;
    }

    function getTzOffsetMinutes() {
        var opts = CFG.TIMEZONE_OPTIONS || [];
        var i;
        for (i = 0; i < opts.length; i++) {
            if (opts[i].id === epgState.timezone) { return opts[i].offsetMin; }
        }
        return -300; // America/Lima UTC-5
    }

    function fmtTime(ms) {
        var offsetMs = getTzOffsetMinutes() * 60000;
        var d = new Date(ms + offsetMs);
        var h = d.getUTCHours();
        var m = d.getUTCMinutes();
        return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
    }

    function childText(node, tag) {
        var list = node.getElementsByTagName(tag);
        return (list && list.length > 0 && list[0].textContent) ? trimStr(list[0].textContent) : '';
    }

    function parseXmltv(xmlText) {
        if (!xmlText || xmlText.indexOf('<tv') === -1) {
            return { ok: false, error: 'El servidor devolvio binario comprimido (.gz sin cabecera HTTP gzip) o XML no valido.' };
        }
        var byCh = {};
        var nowMs = new Date().getTime();
        var minMs = nowMs - (3 * 3600000);
        var maxMs = nowMs + (24 * 3600000);
        var count = 0;
        var names = {};

        try {
            var doc = new DOMParser().parseFromString(xmlText, 'text/xml');
            var chNodes = doc.getElementsByTagName('channel');
            var i;
            for (i = 0; i < chNodes.length; i++) {
                var cid = chNodes[i].getAttribute('id');
                var dn = childText(chNodes[i], 'display-name');
                if (cid && dn) { names[normKey(cid)] = normKey(dn); }
            }
            var progs = doc.getElementsByTagName('programme');
            for (i = 0; i < progs.length; i++) {
                var p = progs[i];
                var chId = p.getAttribute('channel');
                if (!chId) { continue; }
                var st = parseXmltvDate(p.getAttribute('start'));
                var en = parseXmltvDate(p.getAttribute('stop'));
                if (!st || !en || en < minMs || st > maxMs) { continue; }

                var entry = { startMs: st, stopMs: en, title: childText(p, 'title') || 'En Emision', desc: childText(p, 'desc') || '' };
                var nk = normKey(chId);
                if (!byCh[nk]) { byCh[nk] = []; }
                byCh[nk].push(entry);
                if (names[nk] && !byCh[names[nk]]) { byCh[names[nk]] = byCh[nk]; }
                count++;
            }
        } catch (e) {
            return { ok: false, error: 'XMLTV invalido: ' + e.message };
        }

        var chTotal = 0;
        var k;
        for (k in byCh) {
            if (Object.prototype.hasOwnProperty.call(byCh, k)) {
                chTotal++;
                byCh[k].sort(function (a, b) { return a.startMs - b.startMs; });
            }
        }
        epgState.byChannel = byCh;
        epgState.channels = chTotal;
        epgState.programmes = count;
        epgState.loaded = count > 0;
        return { ok: true, channels: chTotal, programmes: count };
    }

    function loadEpgUrl(url, onSuccess, onError, resolverUrl) {
        var clean = trimStr(url);
        if (!clean) {
            epgState.loaded = false;
            epgState.byChannel = {};
            epgState.channels = 0;
            epgState.programmes = 0;
            if (onSuccess) { onSuccess({ channels: 0, programmes: 0 }); }
            return;
        }

        function loadDirect() {
            httpGet(clean, function (txt) {
                var res = parseXmltv(txt);
                if (res.ok) { if (onSuccess) { onSuccess(res); } }
                else if (onError) { onError(res.error); }
            }, function (err) {
                if (onError) { onError('Error EPG: ' + err); }
            });
        }

        var base = trimStr(resolverUrl).replace(/\/+$/, '');
        if (!base) {
            loadDirect();
            return;
        }

        // Preferir parseo en backend (/api/epg/fetch) para soportar .xml.gz sin CORS y ahorrar RAM en Tizen 3.0
        var xhr = new XMLHttpRequest();
        xhr.open('GET', base + '/api/epg/fetch?url=' + encodeURIComponent(clean), true);
        xhr.timeout = 24000;
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    var data = JSON.parse(xhr.responseText);
                    if (data && data.ok && data.byChannel) {
                        epgState.byChannel = data.byChannel;
                        epgState.channels = data.channels || 0;
                        epgState.programmes = data.programmes || 0;
                        epgState.loaded = epgState.programmes > 0;
                        if (onSuccess) { onSuccess({ channels: epgState.channels, programmes: epgState.programmes }); }
                        return;
                    }
                } catch (e) {}
            }
            loadDirect();
        };
        xhr.ontimeout = loadDirect;
        xhr.onerror = loadDirect;
        try { xhr.send(null); } catch (e2) { loadDirect(); }
    }

    function getNowNext(channelItem) {
        if (!channelItem || !channelItem.isLive) { return null; }
        var kId = channelItem.tvgId ? normKey(channelItem.tvgId) : '';
        var kTitle = channelItem.title ? normKey(channelItem.title) : '';
        var list = (kId && epgState.byChannel[kId]) || (kTitle && epgState.byChannel[kTitle]) || null;

        if (list && list.length > 0) {
            var nowMs = new Date().getTime();
            var cur = null;
            var nxt = null;
            var i;
            for (i = 0; i < list.length; i++) {
                if (nowMs >= list[i].startMs && nowMs < list[i].stopMs) {
                    cur = list[i];
                    nxt = (i + 1 < list.length) ? list[i + 1] : null;
                    break;
                }
                if (list[i].startMs > nowMs) { nxt = list[i]; break; }
            }
                if (cur || nxt) {
                    var progPct = 0;
                    if (cur && cur.stopMs > cur.startMs) {
                        progPct = Math.max(0, Math.min(100, Math.round(((nowMs - cur.startMs) / (cur.stopMs - cur.startMs)) * 100)));
                    }
                    var sched = [];
                    var sIdx;
                    for (sIdx = 0; sIdx < list.length && sched.length < 6; sIdx++) {
                        if (list[sIdx].stopMs >= nowMs) {
                            sched.push({
                                title: list[sIdx].title,
                                desc: list[sIdx].desc || '',
                                timeRange: fmtTime(list[sIdx].startMs) + ' - ' + fmtTime(list[sIdx].stopMs),
                                isNow: (cur && list[sIdx].startMs === cur.startMs)
                            });
                        }
                    }
                    return {
                        now: cur ? { title: cur.title, desc: cur.desc || '', timeRange: fmtTime(cur.startMs) + ' - ' + fmtTime(cur.stopMs), progressPct: progPct } : null,
                        next: nxt ? { title: nxt.title, desc: nxt.desc || '', timeRange: fmtTime(nxt.startMs) + ' - ' + fmtTime(nxt.stopMs) } : null,
                        schedule: sched,
                        timezone: epgState.timezone
                    };
                }
        }
        if (channelItem.demoEpgNow) {
            return {
                now: { title: channelItem.demoEpgNow, timeRange: 'En vivo' },
                next: channelItem.demoEpgNext ? { title: channelItem.demoEpgNext, timeRange: 'Siguiente' } : null
            };
        }
        return null;
    }

    window.TizenStream.Parser = {
        loadAllSources: loadAllSources,
        loadClientConfig: loadClientConfig,
        loadBackendCatalog: loadBackendCatalog,
        importPageToBackend: importPageToBackend,
        importCategoryToBackend: importCategoryToBackend,
        loadPublicTab: loadPublicTab,
        loadSportsHub: loadSportsHub,
        load247Hub: load247Hub,
        loadArchiveMovies: loadArchiveMovies,
        resolveArchiveMp4: resolveArchiveMp4,
        isFootballChannel: isFootballChannel,
        isSportsChannel: isSportsChannel,
        isLatamSportsChannel: isLatamSportsChannel,
        isAnime247Channel: isAnime247Channel,
        isComedy247Channel: isComedy247Channel,
        isSeriesCine247Channel: isSeriesCine247Channel,
        normalizeChannelName: normalizeChannelName,
        groupChannelMirrors: groupChannelMirrors,
        getCachedPublicTab: function (tabId) { return publicTabCache[tabId] || null; },
        clearPublicCache: function () { publicTabCache = {}; publicTabOrder = []; hub247Cache = null; },
        getOfflineFallbackCatalog: getOfflineFallbackCatalog,
        buildCatalog: buildCatalog,
        testXtreamAccount: testXtreamAccount,
        fetchXtreamSeriesInfo: fetchXtreamSeriesInfo,
        fetchXtreamVodInfo: fetchXtreamVodInfo
    };

    window.TizenStream.EPG = {
        loadFromUrl: loadEpgUrl,
        getNowNext: getNowNext,
        setTimezone: function (tz) { epgState.timezone = tz || CFG.DEFAULT_TIMEZONE || 'America/Lima'; },
        getTimezone: function () { return epgState.timezone; },
        isLoaded: function () { return epgState.loaded; },
        getStats: function () {
            return { loaded: epgState.loaded, channels: epgState.channels, programmes: epgState.programmes, timezone: epgState.timezone };
        }
    };
})(window);
