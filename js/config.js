/* ==========================================================================
   config.js - Configuracion global, fuentes maestras, paises, deportes, VOD
   Internet Archive y presets EPG.
   100% ES5 puro (Chrome 47 / Samsung UN50MU6103 Tizen 3.0)
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var DEFAULT_PERU_M3U_URL = 'https://iptv-org.github.io/iptv/countries/pe.m3u';
    var ARCHIVE_MOVIES_API_URL = 'https://archive.org/advancedsearch.php?q=collection:(feature_films)+AND+mediatype:(movies)&fl[]=identifier,title,year,description&sort[]=downloads+desc&rows=40&page=1&output=json';

    var EPG_PRESETS = [
        { id: 'tdt', label: 'TDTChannels EPG', url: 'https://www.tdtchannels.com/epg/TV.xml.gz' },
        { id: 'epgshare', label: 'EPGShare01 Mundial', url: 'https://epgshare01.online/epgshare01/epg_ripper_ALL_SOURCES1.xml.gz' }
    ];

    // Catalogo maestro de fuentes publicas legales (lazy-fetch por pestana o interruptor)
    var PUBLIC_LIST_CATALOG = [
        // --- LISTAS MAESTRAS VERIFICADAS / FAST EN ESPANOL Y MUNDIAL ---
        { id: 'master_world_verified', group: 'master', label: 'Mundial Verificada 24/7', countryCode: 'INT', language: 'multi', category: 'Entretenimiento', url: 'https://romaxa55.github.io/world_ip_tv/output/index.m3u', defaultEnabled: true },
        { id: 'master_pe_regional', group: 'master', label: 'Peru Nacional y Regional (M3U.CL)', countryCode: 'PE', language: 'spa', category: 'General', url: 'https://www.m3u.cl/lista/PE.m3u', defaultEnabled: true },
        { id: 'master_freetv', group: 'master', label: 'Free-TV Mundial (FAST/HD)', countryCode: 'INT', language: 'multi', category: 'Entretenimiento', url: 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8', defaultEnabled: false },
        { id: 'master_tdt', group: 'master', label: 'TDTChannels (ES/Int)', countryCode: 'ES', language: 'spa', category: 'Entretenimiento', url: 'https://www.tdtchannels.com/lists/tv.m3u8', defaultEnabled: false },
        { id: 'master_nexonic', group: 'master', label: 'Nexonic Public IPTV', countryCode: 'INT', language: 'multi', category: 'Entretenimiento', url: 'https://raw.githubusercontent.com/nexonic-technologies/nexonic-iptv/main/playlists/all.m3u', defaultEnabled: false },
        { id: 'master_freecast_news', group: 'master', label: 'FreeCastHub Noticias', countryCode: 'INT', language: 'multi', category: 'Noticias', url: 'https://raw.githubusercontent.com/freecasthub/public-iptv/main/news.m3u', defaultEnabled: false },
        { id: 'master_freecast_sports', group: 'master', label: 'FreeCastHub Deportes', countryCode: 'INT', language: 'multi', category: 'Deportes', url: 'https://raw.githubusercontent.com/freecasthub/public-iptv/main/sports.m3u', defaultEnabled: false },

        // --- SOLO LATINOAMERICA (PERU #1 — FILTRO ESTRICTO ESPANOL LATINO) ---
        { id: 'pe', group: 'country', label: 'Peru', countryCode: 'PE', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/pe.m3u', defaultEnabled: true },
        { id: 'mx', group: 'country', label: 'Mexico', countryCode: 'MX', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/mx.m3u', defaultEnabled: false },
        { id: 'ar', group: 'country', label: 'Argentina', countryCode: 'AR', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/ar.m3u', defaultEnabled: false },
        { id: 'co', group: 'country', label: 'Colombia', countryCode: 'CO', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/co.m3u', defaultEnabled: false },
        { id: 'cl', group: 'country', label: 'Chile', countryCode: 'CL', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/cl.m3u', defaultEnabled: false },
        { id: 'ec', group: 'country', label: 'Ecuador', countryCode: 'EC', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/ec.m3u', defaultEnabled: false },
        { id: 'bo', group: 'country', label: 'Bolivia', countryCode: 'BO', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/bo.m3u', defaultEnabled: false },
        { id: 've', group: 'country', label: 'Venezuela', countryCode: 'VE', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/ve.m3u', defaultEnabled: false },
        { id: 'uy', group: 'country', label: 'Uruguay', countryCode: 'UY', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/uy.m3u', defaultEnabled: false },
        { id: 'py', group: 'country', label: 'Paraguay', countryCode: 'PY', language: 'spa', category: 'General', url: 'https://iptv-org.github.io/iptv/countries/py.m3u', defaultEnabled: false },

        // --- POR IDIOMA (SOLO ESPANOL LATINO) ---
        { id: 'lang_spa', group: 'language', label: 'Espanol Latino', countryCode: 'LATAM', language: 'spa', category: 'Idioma', url: 'https://iptv-org.github.io/iptv/languages/spa.m3u', defaultEnabled: false },

        // --- POR CATEGORIA (COMPLETA: DEPORTES, NOTICIAS, ENTRETENIMIENTO, CINE, SERIES, INFANTIL, MUSICA, DOCUMENTALES, CULTURA, EDUCACION) ---
        { id: 'cat_sports', group: 'category', label: 'Deportes', countryCode: 'INT', language: 'multi', category: 'Deportes', url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', defaultEnabled: false },
        { id: 'cat_news', group: 'category', label: 'Noticias', countryCode: 'INT', language: 'multi', category: 'Noticias', url: 'https://iptv-org.github.io/iptv/categories/news.m3u', defaultEnabled: false },
        { id: 'cat_entertainment', group: 'category', label: 'Entretenimiento', countryCode: 'INT', language: 'multi', category: 'Entretenimiento', url: 'https://iptv-org.github.io/iptv/categories/entertainment.m3u', defaultEnabled: false },
        { id: 'cat_movies', group: 'category', label: 'Cine', countryCode: 'INT', language: 'multi', category: 'Cine', url: 'https://iptv-org.github.io/iptv/categories/movies.m3u', defaultEnabled: false },
        { id: 'cat_series', group: 'category', label: 'Series', countryCode: 'INT', language: 'multi', category: 'Series', url: 'https://iptv-org.github.io/iptv/categories/series.m3u', defaultEnabled: false },
        { id: 'cat_kids', group: 'category', label: 'Infantil', countryCode: 'INT', language: 'multi', category: 'Infantil', url: 'https://iptv-org.github.io/iptv/categories/kids.m3u', defaultEnabled: false },
        { id: 'cat_music', group: 'category', label: 'Musica', countryCode: 'INT', language: 'multi', category: 'Musica', url: 'https://iptv-org.github.io/iptv/categories/music.m3u', defaultEnabled: false },
        { id: 'cat_documentary', group: 'category', label: 'Documentales', countryCode: 'INT', language: 'multi', category: 'Documentales', url: 'https://iptv-org.github.io/iptv/categories/documentary.m3u', defaultEnabled: false },
        { id: 'cat_culture', group: 'category', label: 'Cultura', countryCode: 'INT', language: 'multi', category: 'Cultura', url: 'https://iptv-org.github.io/iptv/categories/culture.m3u', defaultEnabled: false },
        { id: 'cat_education', group: 'category', label: 'Educacion', countryCode: 'INT', language: 'multi', category: 'Educacion', url: 'https://iptv-org.github.io/iptv/categories/education.m3u', defaultEnabled: false },
        { id: 'cat_pluto_es', group: 'category', label: 'Pluto TV Latam', countryCode: 'LATAM', language: 'spa', category: '24/7', url: 'https://raw.githubusercontent.com/BuddyChewChew/pluto-m3u/main/pluto_es.m3u', defaultEnabled: false },
        { id: 'cat_comedy', group: 'category', label: 'Comedia 24/7', countryCode: 'INT', language: 'multi', category: 'Comedia 24/7', url: 'https://iptv-org.github.io/iptv/categories/comedy.m3u', defaultEnabled: false },
        { id: 'cat_animation', group: 'category', label: 'Animacion', countryCode: 'INT', language: 'multi', category: 'Animacion', url: 'https://iptv-org.github.io/iptv/categories/animation.m3u', defaultEnabled: false }
    ];

    var COUNTRY_MAP = {
        'PE': { name: 'Peru', latam: true },
        'CO': { name: 'Colombia', latam: true },
        'MX': { name: 'Mexico', latam: true },
        'AR': { name: 'Argentina', latam: true },
        'CL': { name: 'Chile', latam: true },
        'BR': { name: 'Brasil', latam: true },
        'EC': { name: 'Ecuador', latam: true },
        'BO': { name: 'Bolivia', latam: true },
        'UY': { name: 'Uruguay', latam: true },
        'PY': { name: 'Paraguay', latam: true },
        'VE': { name: 'Venezuela', latam: true },
        'CR': { name: 'Costa Rica', latam: true },
        'PA': { name: 'Panama', latam: true },
        'DO': { name: 'Rep. Dominicana', latam: true },
        'LATAM': { name: 'Latinoamerica', latam: true },
        'ES': { name: 'Espana', latam: false },
        'US': { name: 'EE.UU.', latam: false },
        'CA': { name: 'Canada', latam: false },
        'GB': { name: 'Reino Unido', latam: false },
        'UK': { name: 'Reino Unido', latam: false },
        'FR': { name: 'Francia', latam: false },
        'IT': { name: 'Italia', latam: false },
        'DE': { name: 'Alemania', latam: false },
        'JP': { name: 'Japon', latam: false },
        'KR': { name: 'Corea del Sur', latam: false },
        'INT': { name: 'Internacional', latam: false }
    };

    var LIVE_CATEGORIES = [
        'Peru',
        'Latinoamerica',
        'Espana',
        'Noticias',
        'Deportes',
        'Entretenimiento',
        'Peliculas',
        'Series',
        'Infantil',
        'Anime',
        'Musica',
        'Documentales',
        '24/7'
    ];

    var TIMEZONE_OPTIONS = [
        { id: 'America/Lima', label: 'Lima / Peru (UTC-5)', offsetMin: -300 },
        { id: 'America/Mexico_City', label: 'Mexico (UTC-6)', offsetMin: -360 },
        { id: 'America/Bogota', label: 'Colombia (UTC-5)', offsetMin: -300 },
        { id: 'America/Argentina/Buenos_Aires', label: 'Argentina (UTC-3)', offsetMin: -180 },
        { id: 'America/Santiago', label: 'Chile (UTC-4)', offsetMin: -240 },
        { id: 'America/Sao_Paulo', label: 'Brasil (UTC-3)', offsetMin: -180 },
        { id: 'Europe/Madrid', label: 'Espana (UTC+1)', offsetMin: 60 },
        { id: 'America/New_York', label: 'EE.UU. Este (UTC-5)', offsetMin: -300 }
    ];

    var VOD_GENRES = [
        'Estrenos',
        'Populares',
        'Accion',
        'Aventura',
        'Comedia',
        'Terror',
        'Suspenso',
        'Ciencia Ficcion',
        'Romance',
        'Drama',
        'Fantasia',
        'Animacion',
        'Documentales',
        'Familiares'
    ];
    var MOVIE_SORT_OPTIONS = [
        { id: 'popularidad', label: 'Popularidad' },
        { id: 'anio', label: 'Ano' },
        { id: 'titulo', label: 'Titulo' },
        { id: 'recientes', label: 'Recientes' }
    ];
    var NOVELA_ORIGINS = ['Todas', 'Peruanas', 'Mexicanas', 'Colombianas', 'Turcas', 'Otras'];

    var MODERN_VOD_TABS = [
        { id: 'popular', label: 'Populares', movieGenre: '', tvGenre: '' },
        { id: 'now_playing', label: 'Estrenos', movieGenre: '', tvGenre: '' },
        { id: 'trending', label: 'Tendencias', movieGenre: '', tvGenre: '' },
        { id: 'dragon_ball', label: 'Dragon Ball Universe', onlySeries: true },
        { id: 'dragon_ball_movies', label: 'Dragon Ball', onlyMovies: true },
        { id: '28', label: 'Accion', movieGenre: '28', tvGenre: '10759' },
        { id: '27', label: 'Terror', movieGenre: '27', tvGenre: '9648' },
        { id: '35', label: 'Comedia', movieGenre: '35', tvGenre: '35' },
        { id: '10749', label: 'Romance', movieGenre: '10749', tvGenre: '10749' },
        { id: '878', label: 'Ciencia Ficcion', movieGenre: '878', tvGenre: '10765' },
        { id: '53', label: 'Suspenso', movieGenre: '53', tvGenre: '80' },
        { id: '12', label: 'Aventura', movieGenre: '12', tvGenre: '10759' },
        { id: '18', label: 'Drama', movieGenre: '18', tvGenre: '18' },
        { id: '16', label: 'Animacion', movieGenre: '16', tvGenre: '16' },
        { id: '99', label: 'Documentales', movieGenre: '99', tvGenre: '99' },
        { id: '10751', label: 'Infantil', movieGenre: '10751', tvGenre: '10751' }
    ];

    var VOD_YEARS = [
        { id: 'ALL', label: 'Todos los anos' },
        { id: '2020+', label: '2020+' },
        { id: '2000-2019', label: '2000-2019' },
        { id: '1980-1999', label: '1980-1999' },
        { id: 'CLASICOS', label: 'Clasicos' }
    ];

    var VOD_LANGUAGES = [
        'Todos',
        'Latino',
        'Espana'
    ];

    var FOOTBALL_KEYWORDS = [
        'futbol', 'soccer', 'gol', 'liga', 'champions', 'copa', 'club',
        'barca', 'real madrid', 'fifa', 'l1', 'tyc', 'win sports',
        'tnt sports', 'espn', 'dsports', 'directv sports', 'fox sports',
        'movistar deportes', 'goltv', 'bein', 'dazn'
    ];

    var SPORTS_KEYWORDS = [
        'sport', 'deport', 'futbol', 'soccer', 'gol', 'liga', 'champions',
        'nba', 'nfl', 'ufc', 'mma', 'box', 'tennis', 'tenis', 'f1',
        'motor', 'racing', 'wwe', 'eurosport', 'espn', 'tyc', 'bein', 'dazn', 'l1'
    ];

    var ANIME_247_KEYWORDS = [
        'dragon ball', 'dbz', 'goku', 'naruto', 'one piece', 'saint seiya',
        'caballeros', 'pokemon', 'anime', 'super campeones', 'ranma', 'inuyasha'
    ];

    var COMEDY_247_KEYWORDS = [
        'chavo', 'chespirito', 'chapulin', 'simpson', 'futurama', 'malcolm',
        'south park', 'family guy', 'padre de familia', 'bob esponja',
        'cantinflas', 'comedia', 'comedy', 'sitcom'
    ];

    var SERIES_CINE_247_KEYWORDS = [
        '24/7', '24h', 'maraton', 'cine', 'peliculas', 'movies', 'series',
        'novelas', 'pluto', 'terror', 'accion', 'action'
    ];

    // Respaldo vacio (el catalogo completo 100% en espanol proviene de data/autonomous_catalog.json y fuentes autorizadas)
    var DEFAULT_VOD_AND_BACKUP_M3U = '#EXTM3U';

    var PERU_FALLBACK_M3U = [
        '#EXTM3U'
    ].join('\n');

    var DEMO_EPG_MAP = {};

    function findPublicListById(id) {
        var i;
        for (i = 0; i < PUBLIC_LIST_CATALOG.length; i++) {
            if (PUBLIC_LIST_CATALOG[i].id === id) { return PUBLIC_LIST_CATALOG[i]; }
        }
        return null;
    }

    function getPublicListsByGroup(groupName) {
        var out = [];
        var i;
        for (i = 0; i < PUBLIC_LIST_CATALOG.length; i++) {
            if (PUBLIC_LIST_CATALOG[i].group === groupName) { out.push(PUBLIC_LIST_CATALOG[i]); }
        }
        return out;
    }

    window.TizenStream.Config = {
        APP_NAME: 'TizenStream TV',
        APP_VERSION: '10.3.1',
        OTA_CONTENT_VERSION: '2026.12.18.1',
        OTA_MANIFEST_URL: 'https://raw.githubusercontent.com/JansJimenez/Reproductor-tv-Tizen-Samsung/main/version.json',
        TMDB_REGION: 'PE',
        AUTONOMOUS_CATALOG_URL: 'data/autonomous_catalog.json',
        CANVAS_WIDTH: 1920,
        CANVAS_HEIGHT: 1080,
        PAGE_SIZE: 40,
        MAX_PUBLIC_TAB_CACHE: 6,
        DEFAULT_TIMEZONE: 'America/Lima',
        TIMEZONE_OPTIONS: TIMEZONE_OPTIONS,
        OSD_TIMEOUT_MS: 4000,
        FAILOVER_TIMEOUT_MS: 30000,
        REMOTE_COLD_START_TIMEOUT_MS: 120000, // 120s exclusivos para arranque en frio de Render Free
        RESOLVER_TIMEOUT_MS: 45000,
        DEFAULT_RESOLVER_URL: 'http://127.0.0.1:8000',
        DEFAULT_REMOTE_BACKEND_URL: 'https://tizenstream-backend.onrender.com',
        OFFLINE_TTL_MS: 12 * 3600 * 1000, // 12 horas
        SEEK_STEP_MS: 10000,
        HERO_ROTATE_MS: 9000,
        XHR_TIMEOUT_MS: 16000,
        MAX_M3U_PER_SOURCE: 450,
        DEFAULT_PERU_M3U_URL: DEFAULT_PERU_M3U_URL,
        ARCHIVE_MOVIES_API_URL: ARCHIVE_MOVIES_API_URL,
        EPG_PRESETS: EPG_PRESETS,
        PUBLIC_LIST_CATALOG: PUBLIC_LIST_CATALOG,
        findPublicListById: findPublicListById,
        getPublicListsByGroup: getPublicListsByGroup,
        DEFAULT_VOD_AND_BACKUP_M3U: DEFAULT_VOD_AND_BACKUP_M3U,
        PERU_FALLBACK_M3U: PERU_FALLBACK_M3U,
        COUNTRY_MAP: COUNTRY_MAP,
        LIVE_CATEGORIES: LIVE_CATEGORIES,
        VOD_GENRES: VOD_GENRES,
        MOVIE_SORT_OPTIONS: MOVIE_SORT_OPTIONS,
        NOVELA_ORIGINS: NOVELA_ORIGINS,
        MODERN_VOD_TABS: MODERN_VOD_TABS,
        VOD_LANGUAGES: VOD_LANGUAGES,
        VOD_YEARS: VOD_YEARS,
        FOOTBALL_KEYWORDS: FOOTBALL_KEYWORDS,
        SPORTS_KEYWORDS: SPORTS_KEYWORDS,
        ANIME_247_KEYWORDS: ANIME_247_KEYWORDS,
        COMEDY_247_KEYWORDS: COMEDY_247_KEYWORDS,
        SERIES_CINE_247_KEYWORDS: SERIES_CINE_247_KEYWORDS,
        DEMO_EPG_MAP: DEMO_EPG_MAP,
        STORAGE_KEYS: {
            SETTINGS: 'ts_prod_settings_v2',
            FAVORITES: 'ts_prod_favorites_v2',
            PROGRESS: 'ts_prod_progress_v2',
            HISTORY: 'ts_prod_history_v3',
            RECENT_SEARCHES: 'ts_prod_searches_v4',
            CATALOG_CACHE: 'ts_prod_catalog_cache_v5',
            TMDB_CACHE: 'ts_prod_tmdb_cache_v2',
            OFFLINE_CHANNELS: 'ts_prod_offline_v3',
            LAST_CHANNEL: 'ts_prod_last_channel_v6',
            RECENT_CHANNELS: 'ts_prod_recent_channels_v6',
            CHANNEL_NUMBERS: 'ts_prod_channel_numbers_v6',
            PLAYBACK_ERRORS: 'ts_prod_playback_errors_v6',
            TMDB_HIGHLIGHTS: 'ts_prod_tmdb_hl_v8',
            REMOTE_SYNC_META: 'ts_prod_remote_meta_v8'
        }
    };
})(window);
