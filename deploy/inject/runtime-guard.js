/* HeTec-Hosting – Laufzeit-Trennung (wird NUR beim Build für ps.hetec-gmbh.de eingefügt, nicht auf GitHub Pages).
 * Live (/telekom/) und Beta (/telekom-beta/) liegen auf DERSELBEN Domain und teilen sich deshalb LocalStorage,
 * SessionStorage, IndexedDB, Cache Storage und Service-Worker-Liste. Dieses Skript trennt sie über einen festen
 * Namensraum (z. B. "tk-live:"), bevor irgendein anderer Code der App läuft. Die App selbst bleibt unverändert. */
(function () {
  var D = window.__PS_DEPLOY = __PS_DEPLOY_JSON__;
  var NS = D.namensraum + ':';
  D.unterdrueckt = 0;

  // ── 1) LocalStorage / SessionStorage: jeder Schlüssel bekommt den Namensraum ──────────────────────────
  try {
    var SP = window.Storage && Storage.prototype;
    var lenDesc = SP && Object.getOwnPropertyDescriptor(SP, 'length');
    if (SP && lenDesc && lenDesc.get && !SP.__psNs) {
      var o = { get: SP.getItem, set: SP.setItem, rem: SP.removeItem, key: SP.key, len: lenDesc.get };
      var eigene = function (s) {
        var r = [], n = o.len.call(s);
        for (var i = 0; i < n; i++) { var k = o.key.call(s, i); if (k !== null && k.indexOf(NS) === 0) r.push(k); }
        return r;
      };
      SP.getItem = function (k) { return o.get.call(this, NS + String(k)); };
      SP.setItem = function (k, v) { return o.set.call(this, NS + String(k), v); };
      SP.removeItem = function (k) { return o.rem.call(this, NS + String(k)); };
      SP.key = function (i) { var k = eigene(this)[i]; return k === undefined ? null : k.slice(NS.length); };
      SP.clear = function () { var l = eigene(this); for (var i = 0; i < l.length; i++) o.rem.call(this, l[i]); };
      Object.defineProperty(SP, 'length', { configurable: true, enumerable: true, get: function () { return eigene(this).length; } });
      Object.defineProperty(SP, '__psNs', { value: NS });
    }
  } catch (e) { D.fehler = 'storage:' + e; }

  // ── 2) IndexedDB (Angebote, Parkplatz, Archiv-Ausgang, Firebase-Anmeldung) ──────────────────────────────
  try {
    var IP = window.IDBFactory && IDBFactory.prototype;
    if (IP && !IP.__psNs) {
      var oOpen = IP.open, oDel = IP.deleteDatabase, oDbs = IP.databases;
      IP.open = function (name) { var a = Array.prototype.slice.call(arguments); a[0] = NS + String(name); return oOpen.apply(this, a); };
      IP.deleteDatabase = function (name) { return oDel.call(this, NS + String(name)); };
      if (typeof oDbs === 'function') {
        IP.databases = function () {
          return oDbs.call(this).then(function (l) {
            return (l || []).filter(function (d) { return d && String(d.name).indexOf(NS) === 0; })
              .map(function (d) { return { name: String(d.name).slice(NS.length), version: d.version }; });
          });
        };
      }
      Object.defineProperty(IP, '__psNs', { value: NS });
    }
  } catch (e) { D.fehler = 'idb:' + e; }

  // ── 3) Service Worker: nur die Registrierung des EIGENEN Verzeichnisses sehen/abmelden ──────────────────
  try {
    var SW = window.ServiceWorkerContainer && ServiceWorkerContainer.prototype;
    if (SW && SW.getRegistrations && !SW.__psNs) {
      var oRegs = SW.getRegistrations;
      var basis = location.origin + D.basisPfad;
      SW.getRegistrations = function () {
        return oRegs.call(this).then(function (l) {
          return (l || []).filter(function (r) { return r && String(r.scope).indexOf(basis) === 0; });
        });
      };
      Object.defineProperty(SW, '__psNs', { value: NS });
    }
  } catch (e) { D.fehler = 'sw:' + e; }

  // ── 4) Beta: Archiv-Upload sperren (keine Test-PDFs im produktiven SharePoint) ───────────────────────────
  if (D.sperreArchiv && D.gesperrteUrls && D.gesperrteUrls.length && window.fetch) {
    var oFetch = window.fetch;
    var gesperrt = function (u) {
      for (var i = 0; i < D.gesperrteUrls.length; i++) if (u.indexOf(D.gesperrteUrls[i]) >= 0) return true;
      return false;
    };
    window.fetch = function (input) {
      var u = '';
      try { u = typeof input === 'string' ? input : (input && (input.url || input.href)) || String(input); } catch (e) {}
      if (gesperrt(u)) {
        D.unterdrueckt++;
        try { console.info('[BETA] Archiv-Upload unterdrückt (Beta schreibt nicht ins produktive Archiv).'); } catch (e) {}
        return Promise.reject(new TypeError('BETA: Archivierung ist in der Beta-Umgebung deaktiviert'));
      }
      return oFetch.apply(this, arguments);
    };
  }

  // ── 5) Beta-Kennzeichnung (blockiert keine Eingaben) ─────────────────────────────────────────────────────
  if (D.umgebung === 'beta') {
    var zeige = function () {
      if (!document.body || document.getElementById('ps-beta-kennung')) return;
      var b = document.createElement('div');
      b.id = 'ps-beta-kennung';
      b.textContent = 'BETA ' + (D.appVersion || '') + (D.sperreStatistik || D.sperreArchiv ? ' · Statistik/Archiv gesperrt' : '');
      b.style.cssText = 'position:fixed;left:50%;bottom:2px;transform:translateX(-50%);z-index:2147483646;' +
        'pointer-events:none;background:rgba(234,88,12,.92);color:#fff;font:600 11px/1.6 -apple-system,Segoe UI,sans-serif;' +
        'padding:0 10px;border-radius:9px;letter-spacing:.3px;opacity:.9';
      document.body.appendChild(b);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', zeige); else zeige();
  }
})();
