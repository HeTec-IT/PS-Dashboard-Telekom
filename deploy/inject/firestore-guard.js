/* HeTec-Hosting – Beta-Schreibschutz für Firestore (wird NUR in den Beta-Build eingefügt).
 * Die Beta nutzt dasselbe Firebase-Projekt wie Live (Login, Benutzer, Freigaben). Damit Beta-Tests KEINE produktiven
 * Statistik-, Archiv- oder Kundendaten erzeugen, werden Schreibzugriffe auf die unten genannten Sammlungen
 * unterdrückt (Lesen bleibt möglich). Die App erhält ein normales "Erfolgreich", es wird aber nichts gespeichert. */
(function () {
  var D = window.__PS_DEPLOY;
  if (!D || !D.sperreStatistik) return;
  var fb = window.firebase;
  if (!fb || typeof fb.firestore !== 'function' || fb.firestore.__psGuard) {
    if (!fb || typeof fb.firestore !== 'function') D.fehler = 'firestore-guard: firebase.firestore fehlt';
    return;
  }
  var SPERRE = D.gesperrteSammlungen || [];
  var MARK = '__psBetaRef';
  var gesperrt = function (pfad) { return SPERRE.indexOf(String(pfad || '').split('/')[0]) >= 0; };
  var notiz = function (op, pfad) {
    D.unterdrueckt = (D.unterdrueckt || 0) + 1;
    try { console.info('[BETA] Schreibzugriff unterdrückt: ' + op + ' ' + String(pfad || '').split('/')[0]); } catch (e) {}
  };
  var durch = function (t, p) { var v = t[p]; return typeof v === 'function' ? v.bind(t) : v; };
  var echt = function (r) { return r && r[MARK] ? r[MARK] : r; };
  var istGesperrt = function (r) { return !!(r && r[MARK]); };

  function doc(ref) {
    if (!ref || !gesperrt(ref.path)) return ref;
    return new Proxy(ref, {
      get: function (t, p) {
        if (p === MARK) return t;
        if (p === 'set' || p === 'update' || p === 'delete') return function () { notiz(p, t.path); return Promise.resolve(); };
        if (p === 'collection') return function () { return col(t.collection.apply(t, arguments)); };
        return durch(t, p);
      }
    });
  }
  function col(c) {
    if (!c || !gesperrt(c.path)) return c;
    return new Proxy(c, {
      get: function (t, p) {
        if (p === MARK) return t;
        if (p === 'doc') return function () { return doc(t.doc.apply(t, arguments)); };
        if (p === 'add') return function () { notiz('add', t.path); return Promise.resolve(doc(t.doc())); };
        return durch(t, p);
      }
    });
  }
  function schreiber(w, art) { // WriteBatch / Transaction
    var self = new Proxy(w, {
      get: function (t, p) {
        if (p === 'set' || p === 'update' || p === 'delete') {
          return function (ref) {
            if (istGesperrt(ref)) { notiz(art + '.' + p, echt(ref).path); return self; }
            var a = Array.prototype.slice.call(arguments); a[0] = echt(ref);
            t[p].apply(t, a);
            return self;
          };
        }
        if (p === 'get') return function (ref) { return t.get(echt(ref)); };
        return durch(t, p);
      }
    });
    return self;
  }
  var cache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function db(d) {
    if (!d || typeof d !== 'object') return d;
    if (cache && cache.has(d)) return cache.get(d);
    var px = new Proxy(d, {
      get: function (t, p) {
        if (p === 'collection') return function () { return col(t.collection.apply(t, arguments)); };
        if (p === 'doc') return function () { return doc(t.doc.apply(t, arguments)); };
        if (p === 'batch') return function () { return schreiber(t.batch(), 'batch'); };
        if (p === 'runTransaction') {
          return function (fn) {
            var a = Array.prototype.slice.call(arguments, 1);
            return t.runTransaction.apply(t, [function (tx) { return fn(schreiber(tx, 'transaction')); }].concat(a));
          };
        }
        return durch(t, p);
      }
    });
    if (cache) cache.set(d, px);
    return px;
  }
  var orig = fb.firestore;
  var neu = function () { return db(orig.apply(this, arguments)); };
  Object.getOwnPropertyNames(orig).forEach(function (k) {
    if (k === 'length' || k === 'name' || k === 'prototype' || k === 'caller' || k === 'arguments') return;
    try { Object.defineProperty(neu, k, Object.getOwnPropertyDescriptor(orig, k)); } catch (e) {}
  });
  try { neu.prototype = orig.prototype; } catch (e) {}
  Object.defineProperty(neu, '__psGuard', { value: true });
  try { fb.firestore = neu; } catch (e) {}
  if (fb.firestore !== neu) {
    try { Object.defineProperty(fb, 'firestore', { configurable: true, writable: true, value: neu }); } catch (e) {}
  }
  D.firestoreSchutz = fb.firestore === neu;
  if (!D.firestoreSchutz) D.fehler = 'firestore-guard: konnte nicht installiert werden';
})();
