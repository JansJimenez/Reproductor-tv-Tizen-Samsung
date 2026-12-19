/* ==========================================================================
   bootstrap_loader.js - Bootstrap Loader Permanente con Doble Ranura A/B
   100% JavaScript ES5 puro (Chrome 47 / Samsung UN50MU6103 Tizen 3.0)
   - Permite actualizar remotamente (via GitHub HTTPS + RSA-2048 + SHA-256):
       * CSS completo (diseno e interfaz)
       * Modulos JavaScript ES5 (nuevas funciones y correcciones)
       * Fragmentos HTML, recursos graficos SVG, configuracion y catalogos
   - Doble version A/B ('A' / 'B' + respaldo 'factory' embebido en el WGT):
       * En Samsung Tizen 3.0: persistencia real en tizen.filesystem ('wgt-private')
       * En navegador PC / fallback: IndexedDB ('TizenStreamOTA_AB')
   - Watchdog anti-brick: si una ranura falla al arrancar (bootAttempts >= 2,
     error fatal JS o corrupcion SHA-256), ejecuta rollback automatico a la
     ranura sana anterior (lastGoodSlot o 'factory') sin tocar datos de usuario.
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var POINTER_KEY = 'ts_ota_ab_pointer_v1';
    var IDB_NAME = 'TizenStreamOTA_AB';
    var IDB_STORE = 'slots';
    var TIZEN_DIR_NAME = 'ota_ab';
    var MAX_BOOT_ATTEMPTS = 2;

    var FACTORY_SCRIPTS = [
        'js/config.js',
        'js/storage.js',
        'js/providers.js',
        'js/parser.js',
        'js/metadata.js',
        'js/remote.js',
        'js/player.js',
        'js/ui.js',
        'js/updater.js',
        'js/app.js'
    ];

    var bootConfirmed = false;
    var activeRuntimeMeta = {
        slot: 'factory',
        bundleVersion: '',
        wgtVersion: '10.3.1',
        storageBackend: 'factory',
        rolledBackFrom: '',
        lastBootError: '',
        capabilities: {
            cssUpdate: true,
            jsDynamicUpdate: true,
            htmlPatchUpdate: true,
            catalogUpdate: true,
            wgtSelfInstall: false
        }
    };

    /* ----------------------------------------------------------------------
       SHA-256 rapido en ES5 (para verificar integridad al leer ranura A/B)
       ---------------------------------------------------------------------- */
    var SHA_K = [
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
                bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
            } else if ((c & 0xfc00) === 0xd800 && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
                i++;
                c2 = 0x10000 + (((c & 0x03ff) << 10) | (s.charCodeAt(i) & 0x03ff));
                bytes.push(0xf0 | (c2 >> 18), 0x80 | ((c2 >> 12) & 0x3f), 0x80 | ((c2 >> 6) & 0x3f), 0x80 | (c2 & 0x3f));
            } else {
                bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            }
        }
        return bytes;
    }

    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

    function sha256Hex(str) {
        var bytes = utf8Bytes(str);
        var bitLen = bytes.length * 8;
        bytes.push(0x80);
        while ((bytes.length % 64) !== 56) { bytes.push(0x00); }
        var hiBits = Math.floor(bitLen / 0x100000000);
        var loBits = bitLen >>> 0;
        bytes.push((hiBits >>> 24) & 0xff, (hiBits >>> 16) & 0xff, (hiBits >>> 8) & 0xff, hiBits & 0xff);
        bytes.push((loBits >>> 24) & 0xff, (loBits >>> 16) & 0xff, (loBits >>> 8) & 0xff, loBits & 0xff);

        var H0 = 0x6a09e667, H1 = 0xbb67ae85, H2 = 0x3c6ef372, H3 = 0xa54ff53a;
        var H4 = 0x510e527f, H5 = 0x9b05688c, H6 = 0x1f83d9ab, H7 = 0x5be0cd19;
        var w = new Array(64);
        var offset, i, a, b, c, d, e, f, g, h, s0, s1, ch, t1, maj, t2;

        for (offset = 0; offset < bytes.length; offset += 64) {
            for (i = 0; i < 16; i++) {
                w[i] = ((bytes[offset + i * 4] << 24) | (bytes[offset + i * 4 + 1] << 16) |
                        (bytes[offset + i * 4 + 2] << 8) | (bytes[offset + i * 4 + 3])) >>> 0;
            }
            for (i = 16; i < 64; i++) {
                s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
                s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
            }
            a = H0; b = H1; c = H2; d = H3; e = H4; f = H5; g = H6; h = H7;
            for (i = 0; i < 64; i++) {
                s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
                ch = (e & f) ^ ((~e) & g);
                t1 = (h + s1 + ch + SHA_K[i] + w[i]) >>> 0;
                s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
                maj = (a & b) ^ (a & c) ^ (b & c);
                t2 = (s0 + maj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            H0 = (H0 + a) >>> 0; H1 = (H1 + b) >>> 0; H2 = (H2 + c) >>> 0; H3 = (H3 + d) >>> 0;
            H4 = (H4 + e) >>> 0; H5 = (H5 + f) >>> 0; H6 = (H6 + g) >>> 0; H7 = (H7 + h) >>> 0;
        }
        var words = [H0, H1, H2, H3, H4, H5, H6, H7];
        var hex = '';
        var p;
        for (i = 0; i < words.length; i++) {
            p = words[i].toString(16);
            while (p.length < 8) { p = '0' + p; }
            hex += p;
        }
        return hex;
    }

    /* ----------------------------------------------------------------------
       Puntero atomico A/B en localStorage
       ---------------------------------------------------------------------- */
    function getDefaultPointer() {
        return {
            activeSlot: 'factory',   // 'factory' | 'A' | 'B'
            lastGoodSlot: 'factory', // 'factory' | 'A' | 'B'
            bootAttempts: 0,
            slots: {
                A: null, // { version, sha256, savedAt, sizeBytes }
                B: null
            },
            lastRollbackReason: '',
            lastRollbackAt: 0
        };
    }

    function readPointer() {
        try {
            var raw = window.localStorage.getItem(POINTER_KEY);
            if (!raw) { return getDefaultPointer(); }
            var p = JSON.parse(raw);
            if (!p || typeof p !== 'object') { return getDefaultPointer(); }
            if (!p.slots) { p.slots = { A: null, B: null }; }
            return p;
        } catch (e) {
            return getDefaultPointer();
        }
    }

    function writePointer(ptr) {
        try {
            window.localStorage.setItem(POINTER_KEY, JSON.stringify(ptr));
            return true;
        } catch (e) {
            return false;
        }
    }

    function getInactiveSlot(ptr) {
        var p = ptr || readPointer();
        return p.activeSlot === 'A' ? 'B' : 'A';
    }

    /* ----------------------------------------------------------------------
       Capa de almacenamiento persistente A/B:
         1) Samsung Tizen 3.0: tizen.filesystem ('wgt-private/ota_ab/slot_<X>.json')
         2) Navegador PC / fallback: IndexedDB ('TizenStreamOTA_AB')
       ---------------------------------------------------------------------- */
    function hasTizenFS() {
        return typeof window.tizen !== 'undefined' &&
               typeof window.tizen.filesystem !== 'undefined' &&
               typeof window.tizen.filesystem.resolve === 'function';
    }

    function tizenEnsureDir(cbOk, cbErr) {
        try {
            window.tizen.filesystem.resolve('wgt-private', function (privDir) {
                try {
                    var sub = privDir.resolve(TIZEN_DIR_NAME);
                    cbOk(sub);
                } catch (e1) {
                    try {
                        var created = privDir.createDirectory(TIZEN_DIR_NAME);
                        cbOk(created);
                    } catch (e2) {
                        cbErr(e2);
                    }
                }
            }, function (err) { cbErr(err); }, 'rw');
        } catch (e) {
            cbErr(e);
        }
    }

    function tizenWriteSlot(slotName, rawText, cbOk, cbErr) {
        var fileName = 'slot_' + slotName + '.json';
        tizenEnsureDir(function (dir) {
            var fileObj;
            try {
                fileObj = dir.resolve(fileName);
            } catch (eNotFound) {
                try {
                    fileObj = dir.createFile(fileName);
                } catch (eCreate) {
                    cbErr(eCreate);
                    return;
                }
            }
            try {
                fileObj.openStream('w', function (fs) {
                    try {
                        fs.write(rawText);
                        fs.close();
                        cbOk(true);
                    } catch (eW) {
                        try { fs.close(); } catch (eC) {}
                        cbErr(eW);
                    }
                }, function (err) { cbErr(err); }, 'UTF-8');
            } catch (eOpen) {
                cbErr(eOpen);
            }
        }, cbErr);
    }

    function tizenReadSlot(slotName, cbOk, cbErr) {
        var fileName = 'slot_' + slotName + '.json';
        tizenEnsureDir(function (dir) {
            var fileObj;
            try {
                fileObj = dir.resolve(fileName);
            } catch (eNotFound) {
                cbOk(null);
                return;
            }
            try {
                fileObj.readAsText(function (text) {
                    cbOk(text || null);
                }, function (err) { cbErr(err); }, 'UTF-8');
            } catch (eR) {
                cbErr(eR);
            }
        }, cbErr);
    }

    function openIdb(cbOk, cbErr) {
        var idb = window.indexedDB || window.webkitIndexedDB;
        if (!idb) {
            cbErr(new Error('IndexedDB no disponible'));
            return;
        }
        try {
            var req = idb.open(IDB_NAME, 1);
            req.onupgradeneeded = function (ev) {
                var db = ev.target.result;
                if (!db.objectStoreNames.contains(IDB_STORE)) {
                    db.createObjectStore(IDB_STORE);
                }
            };
            req.onsuccess = function (ev) { cbOk(ev.target.result); };
            req.onerror = function (ev) { cbErr(ev.target.error || new Error('IDB open error')); };
        } catch (e) {
            cbErr(e);
        }
    }

    function idbWriteSlot(slotName, rawText, cbOk, cbErr) {
        openIdb(function (db) {
            try {
                var tx = db.transaction([IDB_STORE], 'readwrite');
                var store = tx.objectStore(IDB_STORE);
                var req = store.put(rawText, 'slot_' + slotName);
                req.onsuccess = function () { cbOk(true); };
                req.onerror = function (ev) { cbErr(ev.target.error || new Error('IDB put error')); };
            } catch (e) { cbErr(e); }
        }, cbErr);
    }

    function idbReadSlot(slotName, cbOk, cbErr) {
        openIdb(function (db) {
            try {
                var tx = db.transaction([IDB_STORE], 'readonly');
                var store = tx.objectStore(IDB_STORE);
                var req = store.get('slot_' + slotName);
                req.onsuccess = function (ev) { cbOk(ev.target.result || null); };
                req.onerror = function (ev) { cbErr(ev.target.error || new Error('IDB get error')); };
            } catch (e) { cbErr(e); }
        }, cbErr);
    }

    function writeSlotPayload(slotName, rawText, cbOk, cbErr) {
        if (hasTizenFS()) {
            activeRuntimeMeta.storageBackend = 'tizen.filesystem';
            tizenWriteSlot(slotName, rawText, cbOk, function () {
                // Fallback a IndexedDB si wgt-private fallara
                activeRuntimeMeta.storageBackend = 'indexedDB';
                idbWriteSlot(slotName, rawText, cbOk, cbErr);
            });
        } else {
            activeRuntimeMeta.storageBackend = 'indexedDB';
            idbWriteSlot(slotName, rawText, cbOk, cbErr);
        }
    }

    function readSlotPayload(slotName, cbOk, cbErr) {
        if (hasTizenFS()) {
            activeRuntimeMeta.storageBackend = 'tizen.filesystem';
            tizenReadSlot(slotName, cbOk, function () {
                activeRuntimeMeta.storageBackend = 'indexedDB';
                idbReadSlot(slotName, cbOk, cbErr);
            });
        } else {
            activeRuntimeMeta.storageBackend = 'indexedDB';
            idbReadSlot(slotName, cbOk, cbErr);
        }
    }

    /* ----------------------------------------------------------------------
       Carga secuencial de scripts de fabrica o desde bundle A/B verificado
       ---------------------------------------------------------------------- */
    function loadFactoryScripts(idx) {
        var i = idx || 0;
        if (i >= FACTORY_SCRIPTS.length) { return; }
        var s = document.createElement('script');
        s.type = 'text/javascript';
        s['async'] = false;
        s.src = FACTORY_SCRIPTS[i];
        s.onload = function () { loadFactoryScripts(i + 1); };
        s.onerror = function () { loadFactoryScripts(i + 1); };
        (document.body || document.documentElement).appendChild(s);
    }

    function applyBundleCss(cssText) {
        if (!cssText) { return; }
        var head = document.getElementsByTagName('head')[0] || document.documentElement;
        var st = document.getElementById('ota-ab-styles');
        if (!st) {
            st = document.createElement('style');
            st.id = 'ota-ab-styles';
            st.type = 'text/css';
            head.appendChild(st);
        }
        st.textContent = String(cssText);
    }

    function applyBundleHtmlPatches(patches) {
        if (!patches || typeof patches !== 'object') { return; }
        var id, el;
        for (id in patches) {
            if (Object.prototype.hasOwnProperty.call(patches, id)) {
                el = document.getElementById(id);
                if (el && typeof patches[id] === 'string') {
                    el.innerHTML = patches[id];
                }
            }
        }
    }

    function executeBundleScripts(jsMap, onFail) {
        var order = [
            'js/config.js',
            'js/storage.js',
            'js/providers.js',
            'js/parser.js',
            'js/metadata.js',
            'js/remote.js',
            'js/player.js',
            'js/ui.js',
            'js/updater.js',
            'js/app.js'
        ];
        var container = document.body || document.documentElement;
        var i;

        function next(idx) {
            if (idx >= order.length) { return; }
            var key = order[idx];
            var entry = jsMap && jsMap[key];
            if (entry && typeof entry.code === 'string' && entry.code.length > 0) {
                // Verificar SHA-256 individual del modulo JS antes de ejecutarlo
                if (entry.sha256 && sha256Hex(entry.code) !== String(entry.sha256).toLowerCase()) {
                    onFail('SHA-256 invalido en modulo ' + key);
                    return;
                }
                try {
                    var inlineScript = document.createElement('script');
                    inlineScript.type = 'text/javascript';
                    inlineScript.setAttribute('data-ota-module', key);
                    inlineScript.text = entry.code;
                    container.appendChild(inlineScript);
                } catch (e) {
                    onFail('Error ejecutando modulo ' + key + ': ' + e.message);
                    return;
                }
                next(idx + 1);
            } else {
                // Modulo no incluido en el parche -> cargar version de fabrica del WGT
                var extScript = document.createElement('script');
                extScript.type = 'text/javascript';
                extScript['async'] = false;
                extScript.src = key;
                extScript.onload = function () { next(idx + 1); };
                extScript.onerror = function () { onFail('No se pudo cargar modulo fabrica ' + key); };
                container.appendChild(extScript);
            }
        }

        next(0);
    }

    function triggerRollbackToLastGood(reason, reloadNow) {
        var ptr = readPointer();
        var failedSlot = ptr.activeSlot;
        var target = (ptr.lastGoodSlot && ptr.lastGoodSlot !== failedSlot) ? ptr.lastGoodSlot : 'factory';
        ptr.activeSlot = target;
        ptr.bootAttempts = 0;
        ptr.lastRollbackReason = String(reason || 'Fallo al arrancar ranura ' + failedSlot);
        ptr.lastRollbackAt = new Date().getTime();
        writePointer(ptr);

        activeRuntimeMeta.slot = target;
        activeRuntimeMeta.rolledBackFrom = failedSlot;
        activeRuntimeMeta.lastBootError = ptr.lastRollbackReason;

        if (reloadNow) {
            try { window.location.reload(); } catch (e) {}
        }
        return { ok: true, failedSlot: failedSlot, restoredSlot: target, reason: ptr.lastRollbackReason };
    }

    /* ----------------------------------------------------------------------
       Instalacion atomica en ranura inactiva (llamada por UpdateManager)
       ---------------------------------------------------------------------- */
    function stageAndActivateSlot(rawBundleText, expectedSha256, bundleVersion, cbOk, cbErr) {
        var ptr = readPointer();
        var targetSlot = getInactiveSlot(ptr);
        var prevActive = ptr.activeSlot || 'factory';

        var computed = sha256Hex(rawBundleText);
        if (computed !== String(expectedSha256 || '').toLowerCase()) {
            cbErr('SHA-256 del bundle A/B no coincide');
            return;
        }

        var parsed;
        try {
            parsed = JSON.parse(rawBundleText);
            if (!parsed || typeof parsed !== 'object') {
                throw new Error('Bundle JSON vacio');
            }
        } catch (e) {
            cbErr('Bundle A/B invalido: ' + e.message);
            return;
        }

        // Verificar SHA-256 individuales de CSS y modulos JS antes de escribir
        if (parsed.css && parsed.css.code && parsed.css.sha256) {
            if (sha256Hex(parsed.css.code) !== String(parsed.css.sha256).toLowerCase()) {
                cbErr('SHA-256 invalido en CSS del bundle');
                return;
            }
        }
        if (parsed.js && typeof parsed.js === 'object') {
            var k;
            for (k in parsed.js) {
                if (Object.prototype.hasOwnProperty.call(parsed.js, k)) {
                    var mod = parsed.js[k];
                    if (mod && mod.code && mod.sha256 && sha256Hex(mod.code) !== String(mod.sha256).toLowerCase()) {
                        cbErr('SHA-256 invalido en modulo ' + k);
                        return;
                    }
                }
            }
        }

        // Escribir en la ranura INACTIVA (la ranura activa no se toca)
        writeSlotPayload(targetSlot, rawBundleText, function () {
            ptr.slots[targetSlot] = {
                version: String(bundleVersion || parsed.content_version || parsed.version || ''),
                sha256: computed,
                savedAt: new Date().getTime(),
                sizeBytes: rawBundleText.length
            };
            ptr.lastGoodSlot = prevActive;
            ptr.activeSlot = targetSlot;
            ptr.bootAttempts = 0;
            writePointer(ptr);

            cbOk({
                ok: true,
                activatedSlot: targetSlot,
                previousSlot: prevActive,
                version: ptr.slots[targetSlot].version,
                storageBackend: activeRuntimeMeta.storageBackend
            });
        }, function (err) {
            cbErr('No se pudo escribir ranura ' + targetSlot + ': ' + (err && err.message ? err.message : String(err)));
        });
    }

    function confirmBootHealthy() {
        if (bootConfirmed) { return; }
        bootConfirmed = true;
        var ptr = readPointer();
        if (ptr.activeSlot === 'A' || ptr.activeSlot === 'B') {
            ptr.bootAttempts = 0;
            ptr.lastGoodSlot = ptr.activeSlot;
            writePointer(ptr);
        }
    }

    function getRuntimeInfo() {
        var ptr = readPointer();
        return {
            activeSlot: ptr.activeSlot || 'factory',
            lastGoodSlot: ptr.lastGoodSlot || 'factory',
            inactiveSlot: getInactiveSlot(ptr),
            bootAttempts: ptr.bootAttempts || 0,
            bootConfirmed: bootConfirmed,
            storageBackend: activeRuntimeMeta.storageBackend,
            slots: ptr.slots || { A: null, B: null },
            lastRollbackReason: ptr.lastRollbackReason || '',
            capabilities: activeRuntimeMeta.capabilities
        };
    }

    /* ----------------------------------------------------------------------
       Secuencia de Arranque del Bootstrap Loader
       ---------------------------------------------------------------------- */
    function boot() {
        var ptr = readPointer();
        var slot = ptr.activeSlot || 'factory';

        if (slot !== 'A' && slot !== 'B') {
            activeRuntimeMeta.slot = 'factory';
            activeRuntimeMeta.storageBackend = hasTizenFS() ? 'tizen.filesystem' : 'indexedDB';
            loadFactoryScripts(0);
            return;
        }

        // Watchdog anti-brick: si fallo al arrancar 2 veces seguidas, rollback inmediato
        if ((ptr.bootAttempts || 0) >= MAX_BOOT_ATTEMPTS) {
            triggerRollbackToLastGood('Ranura ' + slot + ' supero limite de intentos de arranque', false);
            loadFactoryScripts(0);
            return;
        }

        ptr.bootAttempts = (ptr.bootAttempts || 0) + 1;
        writePointer(ptr);

        var slotMeta = ptr.slots && ptr.slots[slot];
        if (!slotMeta || !slotMeta.sha256) {
            triggerRollbackToLastGood('Metadatos ausentes en ranura ' + slot, false);
            loadFactoryScripts(0);
            return;
        }

        // Capturar errores fatales durante el arranque de la ranura remota
        var prevOnError = window.onerror;
        window.onerror = function (msg, url, line) {
            if (!bootConfirmed) {
                triggerRollbackToLastGood('Error fatal en arranque ranura ' + slot + ': ' + String(msg || ''), true);
                return true;
            }
            if (typeof prevOnError === 'function') {
                return prevOnError.apply(this, arguments);
            }
            return false;
        };

        readSlotPayload(slot, function (rawText) {
            if (!rawText) {
                triggerRollbackToLastGood('Payload vacio en ranura ' + slot, false);
                loadFactoryScripts(0);
                return;
            }
            if (sha256Hex(rawText) !== String(slotMeta.sha256).toLowerCase()) {
                triggerRollbackToLastGood('Corrupcion SHA-256 detectada al leer ranura ' + slot, false);
                loadFactoryScripts(0);
                return;
            }
            var bundle;
            try {
                bundle = JSON.parse(rawText);
            } catch (e) {
                triggerRollbackToLastGood('JSON corrupto en ranura ' + slot, false);
                loadFactoryScripts(0);
                return;
            }

            activeRuntimeMeta.slot = slot;
            activeRuntimeMeta.bundleVersion = String(slotMeta.version || bundle.content_version || '');

            // Exponer recursos, configuracion y catalogo del bundle A/B para app.js/ui.js
            window.TizenStream.OtaRuntime = {
                slot: slot,
                version: activeRuntimeMeta.bundleVersion,
                assets: bundle.assets || {},
                config: bundle.config || {},
                catalog: bundle.catalog || null,
                htmlPatches: bundle.html_patches || {}
            };

            if (bundle.css && bundle.css.code) {
                applyBundleCss(bundle.css.code);
            }
            if (bundle.html_patches) {
                applyBundleHtmlPatches(bundle.html_patches);
            }

            executeBundleScripts(bundle.js || {}, function (errMsg) {
                triggerRollbackToLastGood(errMsg, false);
                loadFactoryScripts(0);
            });
        }, function () {
            triggerRollbackToLastGood('Error de lectura en almacenamiento ranura ' + slot, false);
            loadFactoryScripts(0);
        });
    }

    window.TizenStream.BootstrapLoader = {
        boot: boot,
        confirmBootHealthy: confirmBootHealthy,
        stageAndActivateSlot: stageAndActivateSlot,
        rollback: triggerRollbackToLastGood,
        getRuntimeInfo: getRuntimeInfo,
        readPointer: readPointer,
        writePointer: writePointer,
        getInactiveSlot: getInactiveSlot,
        sha256Hex: sha256Hex
    };

    // Iniciar automaticamente al cargarse bootstrap_loader.js al final del body
    boot();
})(window);
