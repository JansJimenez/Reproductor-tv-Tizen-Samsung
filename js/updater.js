/* ==========================================================================
   updater.js - Gestor de Actualizaciones OTA (Over-The-Air) para Tizen 3.0
   100% JavaScript ES5 puro (Chrome 47 / Samsung UN50MU6103)
   - Firma criptografica asimetrica REAL: RSASSA-PKCS1-v1_5 con SHA-256
     (RSA-2048, e=65537, RFC 8017) verificada con clave publica confiable
     embebida; la clave privada nunca reside en la app ni en el repositorio.
   - Separacion estricta e independiente entre:
       * wgtVersion        (version base del paquete .wgt instalado)
       * otaContentVersion (version del contenido/catalogo OTA aplicado)
   - Comprobacion automatica al inicio y cada 6 horas sin interrumpir video
   - Proceso seguro en 9 pasos con respaldo, rollback automatico y preservacion
     estricta de favoritos, historial, progreso y configuracion del usuario.
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var CFG = window.TizenStream.Config;
    var Store = window.TizenStream.Storage;

    var STORAGE_OTA_STATE = 'ts_ota_state_v10';
    var STORAGE_OTA_BACKUP = 'ts_ota_backup_v10';
    var STORAGE_OTA_BUNDLE = 'ts_ota_bundle_v10';
    var CHECK_INTERVAL_MS = 6 * 3600 * 1000; // 6 horas
    var STARTUP_DELAY_MS = 4500;
    var MAX_STORAGE_PERCENT = 94;

    // Clave publica RSA-2048 confiable (e = 65537). La clave privada se protege fuera del repo.
    var TRUSTED_KEY_ID = 'tizenstream-rsa2048-v1';
    var TRUSTED_ALG = 'RSASSA-PKCS1-v1_5-SHA256';
    var TRUSTED_RSA_PUB_MODULUS_HEX =
        'b571080cf158682f557abd7a89e1e50df09ea471ab5c9f4674c16d3e60aa42c1' +
        'd22762169073835a8a1e5ce530ed9185a91324f48b746af197f42a00a6cfc9fd' +
        '535bca9fc3605487f896c59bf344e8c6583806a85fb7a407ea2169d4c3f50242' +
        'c4be7d4059d5ebbcdbb6600ae9766238ee134c6f4b47bace148b2d119e21ff42' +
        'd0e59b13716cbcd47604f203fe028cfe3d4c797ec0d05a720de6e6820bde9255' +
        '7b878016ff1b0ce9c914aa691da4b38f1308540d1def22fa88052a9b6a455ece' +
        '59f8773dcd993aba910b6d7de59e451d721f4fb81394b1ca910a5eb17e53e5b6' +
        '7ac156b8d59869934c6653be6437f160514498790f48eb347a44f4b1d55a03fb';

    // Prefijo ASN.1 DER DigestInfo para SHA-256 (RFC 8017 seccion 9.2)
    var SHA256_DER_PREFIX_HEX = '3031300d060960864801650304020105000420';

    var state = {
        manifestUrl: (CFG && CFG.OTA_MANIFEST_URL)
            ? String(CFG.OTA_MANIFEST_URL)
            : 'https://raw.githubusercontent.com/JansJimenez/Reproductor-tv-Tizen-Samsung/main/version.json',
        wgtVersion: (CFG && CFG.APP_VERSION) ? String(CFG.APP_VERSION) : '10.2.0',
        otaContentVersion: (CFG && CFG.OTA_CONTENT_VERSION) ? String(CFG.OTA_CONTENT_VERSION) : '2026.12.18.1',
        latestContentVersion: '',
        latestWgtVersion: '',
        lastCheckAt: 0,
        lastCheckStatus: 'idle', // 'idle' | 'checking' | 'up_to_date' | 'available' | 'wgt_required' | 'error' | 'updating' | 'updated' | 'rolled_back'
        lastError: '',
        pendingManifest: null,
        postponedVersion: '',
        modalOpen: false,
        updating: false,
        deferredModal: false,
        intervalId: null,
        startupTimerId: null,
        activeXhr: null,
        hooks: {
            isPlaying: null,
            onApplyCatalog: null,
            onModalOpen: null,
            onModalClose: null,
            onStatusChange: null,
            onToast: null
        }
    };

    /* ----------------------------------------------------------------------
       SHA-256 puro en ES5 (RFC 6234 / FIPS 180-4) con codificacion UTF-8
       ---------------------------------------------------------------------- */
    var SHA256_K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];

    function utf8Bytes(str) {
        var bytes = [];
        var s = String(str || '');
        var i, c, c2;
        for (i = 0; i < s.length; i++) {
            c = s.charCodeAt(i);
            if (c < 0x80) {
                bytes.push(c);
            } else if (c < 0x800) {
                bytes.push(0xc0 | (c >> 6));
                bytes.push(0x80 | (c & 0x3f));
            } else if ((c & 0xfc00) === 0xd800 && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
                i++;
                c2 = 0x10000 + (((c & 0x03ff) << 10) | (s.charCodeAt(i) & 0x03ff));
                bytes.push(0xf0 | (c2 >> 18));
                bytes.push(0x80 | ((c2 >> 12) & 0x3f));
                bytes.push(0x80 | ((c2 >> 6) & 0x3f));
                bytes.push(0x80 | (c2 & 0x3f));
            } else {
                bytes.push(0xe0 | (c >> 12));
                bytes.push(0x80 | ((c >> 6) & 0x3f));
                bytes.push(0x80 | (c & 0x3f));
            }
        }
        return bytes;
    }

    function rotr(x, n) {
        return (x >>> n) | (x << (32 - n));
    }

    function sha256Hex(str) {
        var bytes = utf8Bytes(str);
        var bitLen = bytes.length * 8;
        bytes.push(0x80);
        while ((bytes.length % 64) !== 56) {
            bytes.push(0x00);
        }
        var hiBits = Math.floor(bitLen / 0x100000000);
        var loBits = bitLen >>> 0;
        bytes.push((hiBits >>> 24) & 0xff, (hiBits >>> 16) & 0xff, (hiBits >>> 8) & 0xff, hiBits & 0xff);
        bytes.push((loBits >>> 24) & 0xff, (loBits >>> 16) & 0xff, (loBits >>> 8) & 0xff, loBits & 0xff);

        var H0 = 0x6a09e667, H1 = 0xbb67ae85, H2 = 0x3c6ef372, H3 = 0xa54ff53a;
        var H4 = 0x510e527f, H5 = 0x9b05688c, H6 = 0x1f83d9ab, H7 = 0x5be0cd19;

        var w = new Array(64);
        var offset, i, a, b, c, d, e, f, g, h, s0, s1, ch, temp1, maj, temp2;

        for (offset = 0; offset < bytes.length; offset += 64) {
            for (i = 0; i < 16; i++) {
                w[i] = ((bytes[offset + i * 4] << 24) |
                        (bytes[offset + i * 4 + 1] << 16) |
                        (bytes[offset + i * 4 + 2] << 8) |
                        (bytes[offset + i * 4 + 3])) >>> 0;
            }
            for (i = 16; i < 64; i++) {
                s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
                s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
            }

            a = H0; b = H1; c = H2; d = H3;
            e = H4; f = H5; g = H6; h = H7;

            for (i = 0; i < 64; i++) {
                s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
                ch = (e & f) ^ ((~e) & g);
                temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
                s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
                maj = (a & b) ^ (a & c) ^ (b & c);
                temp2 = (s0 + maj) >>> 0;

                h = g; g = f; f = e; e = (d + temp1) >>> 0;
                d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
            }

            H0 = (H0 + a) >>> 0; H1 = (H1 + b) >>> 0; H2 = (H2 + c) >>> 0; H3 = (H3 + d) >>> 0;
            H4 = (H4 + e) >>> 0; H5 = (H5 + f) >>> 0; H6 = (H6 + g) >>> 0; H7 = (H7 + h) >>> 0;
        }

        var words = [H0, H1, H2, H3, H4, H5, H6, H7];
        var hex = '';
        var hexPart;
        for (i = 0; i < words.length; i++) {
            hexPart = words[i].toString(16);
            while (hexPart.length < 8) { hexPart = '0' + hexPart; }
            hex += hexPart;
        }
        return hex;
    }

    /* ----------------------------------------------------------------------
       Aritmetica BigInt en ES5 puro (base 2^15 = 32768) para verificacion
       asimetrica real RSA-2048 RSASSA-PKCS1-v1_5 con SHA-256 (e = 65537).
       100% compatible con Chromium 47 / Tizen 3.0 sin WebCrypto ni BigInt.
       ---------------------------------------------------------------------- */
    var BI_BITS = 15;
    var BI_BASE = 32768; // 1 << 15
    var BI_MASK = 32767;

    function biTrim(a) {
        var n = a.length;
        while (n > 1 && a[n - 1] === 0) { n--; }
        a.length = n;
        return a;
    }

    function biFromHex(hexStr) {
        var h = String(hexStr || '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
        var limbs = [0];
        var i, val, j, carry;
        for (i = 0; i < h.length; i++) {
            val = parseInt(h.charAt(i), 16);
            carry = val;
            for (j = 0; j < limbs.length; j++) {
                carry += limbs[j] * 16;
                limbs[j] = carry & BI_MASK;
                carry = carry >>> BI_BITS;
            }
            while (carry > 0) {
                limbs.push(carry & BI_MASK);
                carry = carry >>> BI_BITS;
            }
        }
        return biTrim(limbs);
    }

    function biToHex(a, padLen) {
        var copy = a.slice(0);
        var hexChars = [];
        var isZero, i, rem, cur;
        while (true) {
            isZero = true;
            rem = 0;
            for (i = copy.length - 1; i >= 0; i--) {
                cur = (rem << BI_BITS) + copy[i];
                copy[i] = cur >>> 4;
                rem = cur & 15;
                if (copy[i] !== 0) { isZero = false; }
            }
            hexChars.push(rem.toString(16));
            if (isZero) { break; }
        }
        hexChars.reverse();
        var out = hexChars.join('');
        while (padLen && out.length < padLen) { out = '0' + out; }
        return out;
    }

    function biCmp(a, b) {
        var i;
        if (a.length !== b.length) { return a.length > b.length ? 1 : -1; }
        for (i = a.length - 1; i >= 0; i--) {
            if (a[i] !== b[i]) { return a[i] > b[i] ? 1 : -1; }
        }
        return 0;
    }

    function biMul(a, b) {
        var res = new Array(a.length + b.length);
        var i, j, carry, ai;
        for (i = 0; i < res.length; i++) { res[i] = 0; }
        for (i = 0; i < a.length; i++) {
            ai = a[i];
            if (ai === 0) { continue; }
            carry = 0;
            for (j = 0; j < b.length; j++) {
                carry += res[i + j] + ai * b[j];
                res[i + j] = carry & BI_MASK;
                carry = Math.floor(carry / BI_BASE);
            }
            if (carry > 0) { res[i + b.length] += carry; }
        }
        return biTrim(res);
    }

    // Reduccion modular binaria por desplazamiento de bits (exacta y segura en ES5)
    function biBitLength(a) {
        var top = a[a.length - 1];
        var bits = (a.length - 1) * BI_BITS;
        while (top > 0) {
            bits++;
            top = top >>> 1;
        }
        return bits;
    }

    function biShiftLeft(a, shift) {
        if (shift <= 0) { return a.slice(0); }
        var wordShift = Math.floor(shift / BI_BITS);
        var bitShift = shift % BI_BITS;
        var out = new Array(a.length + wordShift + 1);
        var i, carry = 0, val;
        for (i = 0; i < wordShift; i++) { out[i] = 0; }
        for (i = 0; i < a.length; i++) {
            val = (a[i] << bitShift) | carry;
            out[i + wordShift] = val & BI_MASK;
            carry = val >>> BI_BITS;
        }
        out[a.length + wordShift] = carry;
        return biTrim(out);
    }

    function biSubInPlace(a, b) {
        var i, borrow = 0, diff;
        for (i = 0; i < a.length; i++) {
            diff = a[i] - (i < b.length ? b[i] : 0) - borrow;
            if (diff < 0) {
                diff += BI_BASE;
                borrow = 1;
            } else {
                borrow = 0;
            }
            a[i] = diff;
        }
        return biTrim(a);
    }

    function biMod(a, m) {
        var r = a.slice(0);
        if (biCmp(r, m) < 0) { return r; }
        var mBits = biBitLength(m);
        var rBits = biBitLength(r);
        var shift = rBits - mBits;
        var mShifted = biShiftLeft(m, shift);
        var i, carry;
        while (shift >= 0) {
            if (biCmp(r, mShifted) >= 0) {
                biSubInPlace(r, mShifted);
            }
            if (shift === 0) { break; }
            // mShifted >>= 1
            carry = 0;
            for (i = mShifted.length - 1; i >= 0; i--) {
                var nextCarry = mShifted[i] & 1;
                mShifted[i] = (mShifted[i] >>> 1) | (carry << (BI_BITS - 1));
                carry = nextCarry;
            }
            biTrim(mShifted);
            shift--;
        }
        return r;
    }

    // Exponenciacion modular RSA para e = 65537 = 2^16 + 1 (16 cuadrados + 1 mult)
    function rsaPublicModPow65537(sigHex, modHex) {
        var s = biFromHex(sigHex);
        var n = biFromHex(modHex);
        if (biCmp(s, n) >= 0) { return null; }
        var acc = s.slice(0);
        var i;
        for (i = 0; i < 16; i++) {
            acc = biMod(biMul(acc, acc), n);
        }
        acc = biMod(biMul(acc, s), n);
        return biToHex(acc, 512);
    }

    function buildExpectedPkcs1v15BlockHex(msgHashHex) {
        // 256 bytes = 512 hex chars:
        // 00 01 + (202 bytes de FF = 404 'f') + 00 + DER_PREFIX(38 hex) + SHA256(64 hex)
        var ps = '';
        var i;
        for (i = 0; i < 202; i++) { ps += 'ff'; }
        return '0001' + ps + '00' + SHA256_DER_PREFIX_HEX + String(msgHashHex || '').toLowerCase();
    }

    function verifyRsaPkcs1v15Sha256(messageStr, sigHex, modulusHex) {
        var cleanSig = String(sigHex || '').toLowerCase();
        var cleanMod = String(modulusHex || TRUSTED_RSA_PUB_MODULUS_HEX).toLowerCase();
        if (!/^[0-9a-f]{512}$/.test(cleanSig)) { return false; }
        if (!/^[0-9a-f]{512}$/.test(cleanMod)) { return false; }
        var recovered = rsaPublicModPow65537(cleanSig, cleanMod);
        if (!recovered) { return false; }
        var expected = buildExpectedPkcs1v15BlockHex(sha256Hex(messageStr));
        // Comparacion en tiempo constante sobre 512 caracteres hex
        var diff = 0;
        var i;
        for (i = 0; i < 512; i++) {
            diff |= (recovered.charCodeAt(i) ^ expected.charCodeAt(i));
        }
        return diff === 0;
    }

    /* ----------------------------------------------------------------------
       Utilidades de versionado (SemVer y CalVer), persistencia y formato
       ---------------------------------------------------------------------- */
    function parseVersionParts(v) {
        var clean = String(v || '0.0.0').replace(/^v/i, '').split('-')[0];
        var parts = clean.split('.');
        var out = [];
        var i;
        for (i = 0; i < Math.max(4, parts.length); i++) {
            out.push(parseInt(parts[i], 10) || 0);
        }
        return out;
    }

    function compareSemver(a, b) {
        var pa = parseVersionParts(a);
        var pb = parseVersionParts(b);
        var len = Math.max(pa.length, pb.length);
        var i;
        for (i = 0; i < len; i++) {
            var va = pa[i] || 0;
            var vb = pb[i] || 0;
            if (va > vb) { return 1; }
            if (va < vb) { return -1; }
        }
        return 0;
    }

    function formatBytes(bytes) {
        var n = Number(bytes || 0);
        if (!n || n <= 0) { return 'Desconocido'; }
        if (n < 1024) { return n + ' B'; }
        if (n < 1048576) { return (Math.round((n / 1024) * 10) / 10) + ' KB'; }
        return (Math.round((n / 1048576) * 100) / 100) + ' MB';
    }

    function isAllowedUpdateUrl(url) {
        var u = String(url || '').replace(/^\s+|\s+$/g, '');
        if (!u) { return false; }
        if (/^https:\/\//i.test(u)) { return true; }
        if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(u)) { return true; }
        return false;
    }

    function readJsonLS(key, fallback) {
        try {
            var raw = window.localStorage.getItem(key);
            if (!raw) { return fallback; }
            return JSON.parse(raw);
        } catch (e) {
            return fallback;
        }
    }

    function writeJsonLS(key, val) {
        try {
            window.localStorage.setItem(key, JSON.stringify(val));
            return true;
        } catch (e) {
            return false;
        }
    }

    function loadPersistedState() {
        var saved = readJsonLS(STORAGE_OTA_STATE, null);
        if (saved && typeof saved === 'object') {
            if (saved.otaContentVersion) { state.otaContentVersion = String(saved.otaContentVersion); }
            if (saved.latestContentVersion) { state.latestContentVersion = String(saved.latestContentVersion); }
            if (saved.latestWgtVersion) { state.latestWgtVersion = String(saved.latestWgtVersion); }
            if (saved.lastCheckAt) { state.lastCheckAt = Number(saved.lastCheckAt) || 0; }
            if (saved.postponedVersion) { state.postponedVersion = String(saved.postponedVersion); }
        }
    }

    function savePersistedState() {
        writeJsonLS(STORAGE_OTA_STATE, {
            wgtVersion: state.wgtVersion,
            otaContentVersion: state.otaContentVersion,
            latestContentVersion: state.latestContentVersion,
            latestWgtVersion: state.latestWgtVersion,
            lastCheckAt: state.lastCheckAt,
            postponedVersion: state.postponedVersion,
            lastCheckStatus: state.lastCheckStatus
        });
    }

    function notifyStatus() {
        if (typeof state.hooks.onStatusChange === 'function') {
            try { state.hooks.onStatusChange(getStatus()); } catch (e) {}
        }
    }

    function toast(msg) {
        if (typeof state.hooks.onToast === 'function') {
            try { state.hooks.onToast(msg); } catch (e) {}
        }
    }

    function isPlaybackActive() {
        if (typeof state.hooks.isPlaying === 'function') {
            try { return !!state.hooks.isPlaying(); } catch (e) {}
        }
        return false;
    }

    /* ----------------------------------------------------------------------
       Validacion de manifiesto y firma asimetrica RSA-2048 (RFC 8017)
       ---------------------------------------------------------------------- */
    function buildCanonicalMessage(manifest) {
        var keyId = (manifest && manifest.signature && manifest.signature.key_id)
            ? String(manifest.signature.key_id)
            : TRUSTED_KEY_ID;
        return [
            keyId,
            String(manifest.content_version || manifest.version || ''),
            String(manifest.wgt_version || ''),
            String(manifest.min_compatible_version || ''),
            String(manifest.update_type || 'ota_content'),
            String(manifest.sha256 || '').toLowerCase(),
            String(Number(manifest.download_size_bytes || 0))
        ].join('|');
    }

    function verifyManifestSignature(manifest) {
        if (!manifest || typeof manifest !== 'object') {
            return { ok: false, reason: 'Manifiesto vacio o invalido' };
        }
        var sig = manifest.signature;
        if (!sig || typeof sig !== 'object') {
            return { ok: false, reason: 'Firma criptografica ausente en el manifiesto' };
        }
        if (sig.algorithm !== TRUSTED_ALG) {
            return { ok: false, reason: 'Algoritmo de firma no autorizado: ' + String(sig.algorithm || '') };
        }
        if (sig.key_id !== TRUSTED_KEY_ID) {
            return { ok: false, reason: 'Identificador de clave publica desconocido' };
        }
        var val = String(sig.value || '').toLowerCase();
        if (!/^[0-9a-f]{512}$/.test(val)) {
            return { ok: false, reason: 'Formato de firma RSA-2048 invalido (se requieren 512 hex chars)' };
        }
        var canonical = buildCanonicalMessage(manifest);
        var valid = verifyRsaPkcs1v15Sha256(canonical, val, TRUSTED_RSA_PUB_MODULUS_HEX);
        if (!valid) {
            return { ok: false, reason: 'Firma RSA-2048 invalida o manifiesto alterado' };
        }
        return { ok: true };
    }

    function validateManifestSchema(manifest) {
        if (!manifest || typeof manifest !== 'object') {
            return { ok: false, reason: 'Respuesta JSON invalida' };
        }
        var cVer = String(manifest.content_version || manifest.version || '');
        if (!cVer || !/^\d+\.\d+\.\d+/.test(cVer)) {
            return { ok: false, reason: 'Version de contenido OTA ausente o invalida' };
        }
        if (!manifest.download_url || !isAllowedUpdateUrl(manifest.download_url)) {
            return { ok: false, reason: 'URL de descarga no segura (requiere HTTPS)' };
        }
        var hash = String(manifest.sha256 || '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(hash)) {
            return { ok: false, reason: 'Hash SHA-256 ausente o invalido en version.json' };
        }
        var minWgt = manifest.min_compatible_version || '1.0.0';
        if (compareSemver(state.wgtVersion, minWgt) < 0 || manifest.update_type === 'wgt_required') {
            return {
                ok: false,
                wgtRequired: true,
                reason: 'Requiere paquete WGT v' + minWgt + ' o superior (actual WGT v' + state.wgtVersion + '). Actualiza mediante SDB/Tizen CLI.'
            };
        }
        return { ok: true };
    }

    /* ----------------------------------------------------------------------
       Interfaz del Modal OTA (navegable 100% con Control Remoto Samsung)
       ---------------------------------------------------------------------- */
    function el(id) { return document.getElementById(id); }

    function setModalProgress(percent, statusText) {
        var wrap = el('update-progress-wrap');
        var fill = el('update-progress-fill');
        var pctEl = el('update-progress-pct');
        var stEl = el('update-status-text');
        if (wrap) { wrap.className = 'update-progress-wrap'; }
        var p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
        if (fill) { fill.style.width = p + '%'; }
        if (pctEl) { pctEl.textContent = p + '%'; }
        if (stEl && typeof statusText === 'string') { stEl.textContent = statusText; }
    }

    function setModalError(msg) {
        var stEl = el('update-status-text');
        if (stEl) {
            stEl.textContent = msg;
            stEl.className = 'update-status-text update-status-error';
        }
        var btnAccept = el('update-accept-btn');
        var btnLater = el('update-later-btn');
        if (btnAccept) { btnAccept.disabled = false; btnAccept.textContent = 'Reintentar'; }
        if (btnLater) { btnLater.disabled = false; btnLater.textContent = 'Cerrar'; }
    }

    function showUpdateModal(manifest) {
        var modal = el('update-modal');
        if (!modal || !manifest) { return false; }

        if (isPlaybackActive()) {
            state.deferredModal = true;
            state.pendingManifest = manifest;
            return false;
        }

        state.pendingManifest = manifest;
        state.modalOpen = true;
        state.deferredModal = false;

        var curEl = el('update-cur-version');
        var newEl = el('update-new-version');
        var sizeEl = el('update-download-size');
        var dateEl = el('update-release-date');
        var logEl = el('update-changelog-list');
        var wrap = el('update-progress-wrap');
        var stEl = el('update-status-text');
        var btnAccept = el('update-accept-btn');
        var btnLater = el('update-later-btn');

        var remoteContentVer = String(manifest.content_version || manifest.version || '');
        if (curEl) { curEl.textContent = 'WGT v' + state.wgtVersion + ' · OTA ' + state.otaContentVersion; }
        if (newEl) { newEl.textContent = 'OTA ' + remoteContentVer; }
        if (sizeEl) { sizeEl.textContent = formatBytes(manifest.download_size_bytes); }
        if (dateEl) { dateEl.textContent = String(manifest.release_date || ''); }

        if (logEl) {
            var items = Object.prototype.toString.call(manifest.changelog) === '[object Array]'
                ? manifest.changelog
                : (manifest.changelog ? [String(manifest.changelog)] : ['Mejoras de catalogo y estabilidad.']);
            var html = '';
            var i;
            for (i = 0; i < items.length && i < 6; i++) {
                html += '<li>' + String(items[i]).replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</li>';
            }
            logEl.innerHTML = html;
        }

        if (wrap) { wrap.className = 'update-progress-wrap hidden'; }
        if (stEl) {
            stEl.textContent = '';
            stEl.className = 'update-status-text';
        }
        if (btnAccept) { btnAccept.disabled = false; btnAccept.textContent = 'Actualizar ahora'; }
        if (btnLater) { btnLater.disabled = false; btnLater.textContent = 'M\u00e1s tarde'; }

        modal.className = 'modal-backdrop';
        if (typeof state.hooks.onModalOpen === 'function') {
            try { state.hooks.onModalOpen(); } catch (e) {}
        }
        return true;
    }

    function hideUpdateModal() {
        var modal = el('update-modal');
        if (modal) { modal.className = 'modal-backdrop hidden'; }
        state.modalOpen = false;
        if (typeof state.hooks.onModalClose === 'function') {
            try { state.hooks.onModalClose(); } catch (e) {}
        }
    }

    function postponeUpdate() {
        if (state.updating) { return; }
        if (state.pendingManifest) {
            state.postponedVersion = String(state.pendingManifest.content_version || state.pendingManifest.version || '');
            savePersistedState();
        }
        hideUpdateModal();
        toast('Actualizaci\u00f3n pospuesta. Puedes instalarla luego desde Configuraci\u00f3n.');
    }

    /* ----------------------------------------------------------------------
       Aplicacion de CSS / Config / Traducciones OTA + Respaldo y Rollback
       ---------------------------------------------------------------------- */
    function applyCssOverride(cssText) {
        var styleId = 'ts-ota-css-override';
        var existing = document.getElementById(styleId);
        if (!cssText) {
            if (existing && existing.parentNode) { existing.parentNode.removeChild(existing); }
            return;
        }
        if (!existing) {
            existing = document.createElement('style');
            existing.id = styleId;
            existing.type = 'text/css';
            var head = document.getElementsByTagName('head')[0] || document.documentElement;
            head.appendChild(existing);
        }
        existing.textContent = String(cssText);
    }

    function createBackupSnapshot() {
        var prevBundle = readJsonLS(STORAGE_OTA_BUNDLE, null);
        var backup = {
            createdAt: new Date().getTime(),
            previousWgtVersion: state.wgtVersion,
            previousOtaContentVersion: state.otaContentVersion,
            previousBundle: prevBundle
        };
        return writeJsonLS(STORAGE_OTA_BACKUP, backup);
    }

    function rollback(reason) {
        var Boot = window.TizenStream.BootstrapLoader;
        var slotRollback = null;
        if (Boot && typeof Boot.rollback === 'function') {
            var rInfo = Boot.getRuntimeInfo();
            if (rInfo && (rInfo.activeSlot === 'A' || rInfo.activeSlot === 'B')) {
                slotRollback = Boot.rollback(reason, false);
            }
        }
        var backup = readJsonLS(STORAGE_OTA_BACKUP, null);
        if (backup && typeof backup === 'object') {
            state.otaContentVersion = String(backup.previousOtaContentVersion || state.otaContentVersion);
            if (backup.previousBundle) {
                writeJsonLS(STORAGE_OTA_BUNDLE, backup.previousBundle);
                applyCssOverride(backup.previousBundle.cssOverride || '');
            } else {
                try { window.localStorage.removeItem(STORAGE_OTA_BUNDLE); } catch (e) {}
                applyCssOverride('');
            }
        }
        state.updating = false;
        state.lastCheckStatus = 'rolled_back';
        state.lastError = String(reason || 'Error durante la actualizacion');
        savePersistedState();
        notifyStatus();
        return {
            ok: true,
            wgtVersion: state.wgtVersion,
            restoredContentVersion: state.otaContentVersion,
            restoredSlot: slotRollback ? slotRollback.restoredSlot : 'factory',
            reason: state.lastError
        };
    }

    /* ----------------------------------------------------------------------
       Proceso seguro en 9 pasos (applyUpdate)
       ---------------------------------------------------------------------- */
    function applyUpdate(manifestOverride, onDone, onError, applyOpts) {
        var manifest = manifestOverride || state.pendingManifest;
        var aOpts = applyOpts || {};
        if (state.updating) { return; }

        function failStep(msg, doRollback) {
            state.updating = false;
            state.activeXhr = null;
            if (doRollback) {
                rollback(msg);
            } else {
                state.lastCheckStatus = 'error';
                state.lastError = msg;
                savePersistedState();
                notifyStatus();
            }
            setModalError(msg);
            if (typeof onError === 'function') { onError(msg); }
        }

        // Paso 1: Verificar conexion a internet
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            failStep('Sin conexi\u00f3n a internet. Reintenta cuando vuelva la red.', false);
            return;
        }

        // Validacion previa de esquema y compatibilidad WGT
        var schemaCheck = validateManifestSchema(manifest);
        if (!schemaCheck.ok) {
            failStep(schemaCheck.reason, false);
            return;
        }

        // Paso 2: Verificar espacio disponible en almacenamiento local
        if (Store && typeof Store.getStorageQuotaInfo === 'function') {
            var q = Store.getStorageQuotaInfo();
            if (q && q.percent >= MAX_STORAGE_PERCENT) {
                failStep('Espacio local insuficiente (' + q.percent + '% usado). Limpia cach\u00e9 e intenta de nuevo.', false);
                return;
            }
        }

        state.updating = true;
        state.lastCheckStatus = 'updating';
        state.lastError = '';
        notifyStatus();

        var btnAccept = el('update-accept-btn');
        var btnLater = el('update-later-btn');
        if (btnAccept) { btnAccept.disabled = true; btnAccept.textContent = 'Actualizando...'; }
        if (btnLater) { btnLater.disabled = true; }

        // Paso 4a: Verificar firma criptografica asimetrica RSA-2048 ANTES de descargar
        setModalProgress(5, 'Verificando firma criptogr\u00e1fica RSA-2048...');
        var sigCheck = verifyManifestSignature(manifest);
        if (!sigCheck.ok) {
            failStep('Actualizaci\u00f3n rechazada: ' + sigCheck.reason, false);
            return;
        }

        // Paso 5: Crear punto de restauracion sin tocar datos personales del usuario
        setModalProgress(12, 'Creando punto de restauraci\u00f3n...');
        createBackupSnapshot();

        var remoteContentVer = String(manifest.content_version || manifest.version || '');

        // Paso 3: Descargar paquete OTA con progreso real (%)
        setModalProgress(18, 'Descargando contenido OTA ' + remoteContentVer + '...');
        try {
            var xhr = new XMLHttpRequest();
            state.activeXhr = xhr;
            xhr.open('GET', manifest.download_url, true);
            xhr.timeout = 45000;

            xhr.onprogress = function (ev) {
                if (ev && ev.lengthComputable && ev.total > 0) {
                    var pct = 18 + Math.round((ev.loaded / ev.total) * 52);
                    setModalProgress(pct, 'Descargando... ' + Math.round((ev.loaded / ev.total) * 100) + '%');
                }
            };

            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                state.activeXhr = null;

                if (xhr.status < 200 || xhr.status >= 300 || !xhr.responseText) {
                    failStep('Descarga interrumpida (HTTP ' + (xhr.status || 0) + '). Se restaur\u00f3 la versi\u00f3n anterior.', true);
                    return;
                }

                var rawPayload = xhr.responseText;

                // Paso 4b: Verificar integridad SHA-256 del paquete descargado
                setModalProgress(76, 'Verificando integridad SHA-256...');
                var computedHash = sha256Hex(rawPayload);
                var expectedHash = String(manifest.sha256 || '').toLowerCase();
                if (computedHash !== expectedHash) {
                    failStep('Archivo corrupto (SHA-256 no coincide). Rollback completado.', true);
                    return;
                }

                // Paso 6: Parseo y validacion atomica antes de aplicar
                setModalProgress(86, 'Validando y aplicando componentes...');
                var parsedData;
                try {
                    parsedData = JSON.parse(rawPayload);
                    if (!parsedData || typeof parsedData !== 'object') {
                        throw new Error('Estructura JSON invalida');
                    }
                } catch (parseErr) {
                    failStep('Paquete OTA inv\u00e1lido (' + parseErr.message + '). Rollback completado.', true);
                    return;
                }

                // Paso 6: Si es un bundle completo A/B (HTML/CSS/JS/Catalogo) y BootstrapLoader esta disponible
                var Boot = window.TizenStream.BootstrapLoader;
                var isAbBundle = (manifest.update_type === 'ota_ab_bundle') ||
                                 (parsedData && (parsedData.js || parsedData.css || parsedData.html_patches));

                if (isAbBundle && Boot && typeof Boot.stageAndActivateSlot === 'function') {
                    setModalProgress(88, 'Instalando en ranura A/B inactiva...');
                    Boot.stageAndActivateSlot(rawPayload, expectedHash, remoteContentVer, function (slotRes) {
                        state.otaContentVersion = remoteContentVer;
                        state.latestContentVersion = remoteContentVer;
                        state.postponedVersion = '';
                        state.pendingManifest = null;
                        state.updating = false;
                        state.lastCheckStatus = 'updated';
                        state.lastError = '';
                        savePersistedState();

                        setModalProgress(100, 'Ranura ' + slotRes.activatedSlot + ' activada (' + remoteContentVer + '). Reiniciando...');
                        notifyStatus();
                        toast('Actualizacion A/B aplicada en ranura ' + slotRes.activatedSlot + ' (' + remoteContentVer + ')');

                        setTimeout(function () {
                            hideUpdateModal();
                            if (typeof onDone === 'function') {
                                onDone({
                                    ok: true,
                                    wgtVersion: state.wgtVersion,
                                    otaContentVersion: state.otaContentVersion,
                                    activatedSlot: slotRes.activatedSlot,
                                    previousSlot: slotRes.previousSlot,
                                    storageBackend: slotRes.storageBackend,
                                    sha256: computedHash
                                });
                            }
                            if (aOpts.autoReload !== false) {
                                try { window.location.reload(); } catch (reErr) {}
                            }
                        }, 300);
                    }, function (slotErr) {
                        failStep('Error instalando ranura A/B: ' + slotErr + '. Rollback completado.', true);
                    });
                    return;
                }

                try {
                    var comps = manifest.components || {};
                    var cssOverride = (comps.css && comps.css.enabled && comps.css.override_css) ? String(comps.css.override_css) : '';
                    var configOverrides = (comps.config && comps.config.enabled && comps.config.overrides) ? comps.config.overrides : {};
                    var transOverrides = (comps.translations && comps.translations.enabled && comps.translations.overrides) ? comps.translations.overrides : {};

                    // Guardar metadatos del bundle OTA (NO toca FAVORITES, HISTORY, PROGRESS ni SETTINGS)
                    writeJsonLS(STORAGE_OTA_BUNDLE, {
                        contentVersion: remoteContentVer,
                        wgtVersion: state.wgtVersion,
                        appliedAt: new Date().getTime(),
                        sha256: computedHash,
                        cssOverride: cssOverride,
                        configOverrides: configOverrides,
                        transOverrides: transOverrides
                    });

                    applyCssOverride(cssOverride);

                    if (typeof state.hooks.onApplyCatalog === 'function') {
                        state.hooks.onApplyCatalog(parsedData, manifest);
                    }

                    // Paso 8 & 9: Actualizar SOLO otaContentVersion (wgtVersion permanece intacta)
                    state.otaContentVersion = remoteContentVer;
                    state.latestContentVersion = remoteContentVer;
                    state.postponedVersion = '';
                    state.pendingManifest = null;
                    state.updating = false;
                    state.lastCheckStatus = 'updated';
                    state.lastError = '';
                    savePersistedState();

                    // La etiqueta del sidebar refleja siempre la version real del paquete WGT
                    var sideVer = document.getElementById('sidebar-version-txt');
                    if (sideVer) { sideVer.textContent = 'v' + state.wgtVersion; }

                    setModalProgress(100, 'Contenido OTA ' + state.otaContentVersion + ' aplicado (WGT v' + state.wgtVersion + ').');
                    notifyStatus();
                    toast('Contenido OTA actualizado a ' + state.otaContentVersion);

                    setTimeout(function () {
                        hideUpdateModal();
                        if (typeof onDone === 'function') {
                            onDone({
                                ok: true,
                                wgtVersion: state.wgtVersion,
                                otaContentVersion: state.otaContentVersion,
                                sha256: computedHash
                            });
                        }
                    }, 350);
                } catch (applyErr) {
                    failStep('Error aplicando actualizaci\u00f3n: ' + applyErr.message + '. Rollback completado.', true);
                }
            };

            xhr.onerror = function () {
                failStep('Error de red durante la descarga. Rollback completado.', true);
            };
            xhr.ontimeout = function () {
                failStep('Tiempo de espera agotado al descargar. Rollback completado.', true);
            };
            xhr.send();
        } catch (netErr) {
            failStep('No se pudo iniciar la descarga: ' + netErr.message, true);
        }
    }

    /* ----------------------------------------------------------------------
       Comprobacion remota de version.json (manual y automatica)
       ---------------------------------------------------------------------- */
    function checkForUpdates(opts) {
        var o = opts || {};
        var manual = !!o.manual;
        var silent = !!o.silent;
        var targetUrl = o.manifestUrl || state.manifestUrl;

        if (state.updating) {
            if (typeof o.onDone === 'function') { o.onDone({ ok: false, status: 'updating' }); }
            return;
        }
        if (!isAllowedUpdateUrl(targetUrl)) {
            state.lastCheckStatus = 'error';
            state.lastError = 'URL de manifiesto no segura (requiere HTTPS)';
            notifyStatus();
            if (typeof o.onDone === 'function') { o.onDone({ ok: false, status: 'error', error: state.lastError }); }
            return;
        }

        state.lastCheckStatus = 'checking';
        state.lastError = '';
        notifyStatus();

        var sep = targetUrl.indexOf('?') === -1 ? '?' : '&';
        var fetchUrl = targetUrl + sep + '_ota=' + new Date().getTime();

        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', fetchUrl, true);
            xhr.timeout = 12000;
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                state.lastCheckAt = new Date().getTime();

                if (xhr.status < 200 || xhr.status >= 300 || !xhr.responseText) {
                    state.lastCheckStatus = 'error';
                    state.lastError = 'Servidor de actualizaciones no disponible (HTTP ' + (xhr.status || 0) + ')';
                    savePersistedState();
                    notifyStatus();
                    if (manual && !silent) { toast(state.lastError); }
                    if (typeof o.onDone === 'function') { o.onDone({ ok: false, status: 'error', error: state.lastError }); }
                    return;
                }

                var manifest;
                try {
                    manifest = JSON.parse(xhr.responseText);
                } catch (e) {
                    state.lastCheckStatus = 'error';
                    state.lastError = 'Manifiesto version.json corrupto';
                    savePersistedState();
                    notifyStatus();
                    if (manual && !silent) { toast(state.lastError); }
                    if (typeof o.onDone === 'function') { o.onDone({ ok: false, status: 'error', error: state.lastError }); }
                    return;
                }

                if (manifest.wgt_version) {
                    state.latestWgtVersion = String(manifest.wgt_version);
                }

                var schemaCheck = validateManifestSchema(manifest);
                if (!schemaCheck.ok) {
                    state.lastCheckStatus = schemaCheck.wgtRequired ? 'wgt_required' : 'error';
                    state.lastError = schemaCheck.reason;
                    savePersistedState();
                    notifyStatus();
                    if (manual && !silent) { toast(state.lastError); }
                    if (typeof o.onDone === 'function') {
                        o.onDone({ ok: false, status: state.lastCheckStatus, wgtRequired: !!schemaCheck.wgtRequired, error: state.lastError });
                    }
                    return;
                }

                var remoteContentVer = String(manifest.content_version || manifest.version || '');
                state.latestContentVersion = remoteContentVer;
                var cmp = compareSemver(remoteContentVer, state.otaContentVersion);

                if (cmp > 0) {
                    state.lastCheckStatus = 'available';
                    state.pendingManifest = manifest;
                    savePersistedState();
                    notifyStatus();

                    var shouldPrompt = manual || (state.postponedVersion !== remoteContentVer);
                    var shown = false;
                    if (shouldPrompt && !silent) {
                        shown = showUpdateModal(manifest);
                    }
                    if (typeof o.onDone === 'function') {
                        o.onDone({
                            ok: true,
                            updateAvailable: true,
                            modalShown: shown,
                            deferred: state.deferredModal,
                            wgtVersion: state.wgtVersion,
                            currentContentVersion: state.otaContentVersion,
                            latestContentVersion: state.latestContentVersion,
                            manifest: manifest
                        });
                    }
                } else {
                    state.lastCheckStatus = 'up_to_date';
                    state.pendingManifest = null;
                    savePersistedState();
                    notifyStatus();
                    if (manual && !silent) {
                        toast('Contenido OTA al d\u00eda (' + state.otaContentVersion + ' · WGT v' + state.wgtVersion + ').');
                    }
                    if (typeof o.onDone === 'function') {
                        o.onDone({
                            ok: true,
                            updateAvailable: false,
                            wgtVersion: state.wgtVersion,
                            currentContentVersion: state.otaContentVersion,
                            latestContentVersion: state.latestContentVersion
                        });
                    }
                }
            };
            xhr.onerror = function () {
                state.lastCheckAt = new Date().getTime();
                state.lastCheckStatus = 'error';
                state.lastError = 'No se pudo conectar al servidor de actualizaciones';
                savePersistedState();
                notifyStatus();
                if (manual && !silent) { toast(state.lastError); }
                if (typeof o.onDone === 'function') { o.onDone({ ok: false, status: 'error', error: state.lastError }); }
            };
            xhr.ontimeout = function () {
                state.lastCheckAt = new Date().getTime();
                state.lastCheckStatus = 'error';
                state.lastError = 'Tiempo de espera agotado al buscar actualizaciones';
                savePersistedState();
                notifyStatus();
                if (manual && !silent) { toast(state.lastError); }
                if (typeof o.onDone === 'function') { o.onDone({ ok: false, status: 'error', error: state.lastError }); }
            };
            xhr.send();
        } catch (err) {
            state.lastCheckStatus = 'error';
            state.lastError = 'Error al consultar actualizaciones';
            notifyStatus();
            if (typeof o.onDone === 'function') { o.onDone({ ok: false, status: 'error', error: state.lastError }); }
        }
    }

    function onPlaybackEnded() {
        if (state.deferredModal && state.pendingManifest && !state.modalOpen && !isPlaybackActive()) {
            showUpdateModal(state.pendingManifest);
        }
    }

    function setManifestUrl(url) {
        if (url && isAllowedUpdateUrl(url)) {
            state.manifestUrl = String(url);
            return true;
        }
        return false;
    }

    function getStatus() {
        var latestC = state.latestContentVersion || state.otaContentVersion;
        var bootInfo = (window.TizenStream.BootstrapLoader && typeof window.TizenStream.BootstrapLoader.getRuntimeInfo === 'function')
            ? window.TizenStream.BootstrapLoader.getRuntimeInfo()
            : { activeSlot: 'factory', lastGoodSlot: 'factory', inactiveSlot: 'A', storageBackend: 'factory' };
        return {
            wgtVersion: state.wgtVersion,
            otaContentVersion: state.otaContentVersion,
            installedVersion: state.wgtVersion,
            latestVersion: latestC,
            latestContentVersion: latestC,
            latestWgtVersion: state.latestWgtVersion || state.wgtVersion,
            activeSlot: bootInfo.activeSlot,
            lastGoodSlot: bootInfo.lastGoodSlot,
            inactiveSlot: bootInfo.inactiveSlot,
            storageBackend: bootInfo.storageBackend,
            signatureAlgorithm: TRUSTED_ALG,
            trustedKeyId: TRUSTED_KEY_ID,
            lastCheckAt: state.lastCheckAt,
            status: state.lastCheckStatus,
            lastError: state.lastError,
            updateAvailable: !!(state.pendingManifest && compareSemver(String(state.pendingManifest.content_version || state.pendingManifest.version || ''), state.otaContentVersion) > 0),
            modalOpen: state.modalOpen,
            deferredModal: state.deferredModal,
            updating: state.updating,
            manifestUrl: state.manifestUrl,
            checkIntervalHours: 6
        };
    }

    function init(opts) {
        var o = opts || {};
        if (o.manifestUrl && isAllowedUpdateUrl(o.manifestUrl)) {
            state.manifestUrl = String(o.manifestUrl);
        }
        if (typeof o.isPlaying === 'function') { state.hooks.isPlaying = o.isPlaying; }
        if (typeof o.onApplyCatalog === 'function') { state.hooks.onApplyCatalog = o.onApplyCatalog; }
        if (typeof o.onModalOpen === 'function') { state.hooks.onModalOpen = o.onModalOpen; }
        if (typeof o.onModalClose === 'function') { state.hooks.onModalClose = o.onModalClose; }
        if (typeof o.onStatusChange === 'function') { state.hooks.onStatusChange = o.onStatusChange; }
        if (typeof o.onToast === 'function') { state.hooks.onToast = o.onToast; }

        loadPersistedState();

        var savedBundle = readJsonLS(STORAGE_OTA_BUNDLE, null);
        if (savedBundle && savedBundle.cssOverride) {
            applyCssOverride(savedBundle.cssOverride);
        }

        var sideVer = document.getElementById('sidebar-version-txt');
        if (sideVer) { sideVer.textContent = 'v' + state.wgtVersion; }

        if (state.startupTimerId) { clearTimeout(state.startupTimerId); }
        if (state.intervalId) { clearInterval(state.intervalId); }

        if (o.autoCheck !== false) {
            state.startupTimerId = setTimeout(function () {
                checkForUpdates({ manual: false, silent: false });
            }, STARTUP_DELAY_MS);

            state.intervalId = setInterval(function () {
                checkForUpdates({ manual: false, silent: false });
            }, CHECK_INTERVAL_MS);
        }
    }

    window.TizenStream.UpdateManager = {
        init: init,
        checkForUpdates: checkForUpdates,
        applyUpdate: applyUpdate,
        postponeUpdate: postponeUpdate,
        rollback: rollback,
        showUpdateModal: showUpdateModal,
        hideUpdateModal: hideUpdateModal,
        onPlaybackEnded: onPlaybackEnded,
        setManifestUrl: setManifestUrl,
        getStatus: getStatus,
        isModalOpen: function () { return !!state.modalOpen; },
        sha256Hex: sha256Hex,
        compareSemver: compareSemver,
        verifyRsaPkcs1v15Sha256: verifyRsaPkcs1v15Sha256,
        verifyManifestSignature: verifyManifestSignature,
        buildCanonicalMessage: buildCanonicalMessage
    };
})(window);
