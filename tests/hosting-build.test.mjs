// Hosting-Build (deploy/build.mjs) + Laufzeit-Namensraum (deploy/inject/runtime-guard.js) – ohne Browser.
//   node --test tests/hosting-build.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { baue, CONFIG, REPO, ersetzeEinmal } from '../deploy/build.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-build-'));
const B = {};
for (const z of Object.keys(CONFIG.ziele)) B[z] = baue({ ziel: z, out: path.join(tmp, z), sha: '0123456789abcdef', ref: 'test' });
const lese = (z, f) => fs.readFileSync(path.join(tmp, z, f), 'utf8');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Inline-<script> ohne type (bzw. JavaScript) – Syntaxprüfung ohne Ausführung. */
function inlineSkripte(html) {
  const out = [];
  const re = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attr = m[1] || '';
    if (/\ssrc=/i.test(attr)) continue;
    const t = (attr.match(/type=["']?([^"'\s>]+)/i) || [])[1];
    if (t && !/^(text|application)\/javascript$|^module$/i.test(t)) continue;
    out.push(m[2]);
  }
  return out;
}

test('nur freigegebene Dateien (keine .git, Doku, Tests, Skripte, Debug, Zugangsdaten)', () => {
  for (const z of Object.keys(B)) {
    const ist = fs.readdirSync(path.join(tmp, z)).sort();
    const soll = [...CONFIG.files, 'version.json', '.htaccess'].sort();
    assert.deepEqual(ist, soll, z);
    for (const f of ist) {
      assert.ok(!/(^\.git|\.md$|\.mjs$|debug|\.env|secret|credential|\.pem$|\.key$|firestore\.rules|test)/i.test(f) || f === '.htaccess', `${z}: unzulässig ${f}`);
    }
  }
});

test('JavaScript-Syntax: Inline-Skripte (Quelle + Builds) und JS-Dateien', () => {
  const quellen = [['quelle', fs.readFileSync(path.join(REPO, 'index.html'), 'utf8')], ...Object.keys(B).map(z => [z, lese(z, 'index.html')])];
  for (const [name, html] of quellen) {
    const sk = inlineSkripte(html);
    assert.ok(sk.length >= 10, `${name}: Inline-Skripte gefunden (${sk.length})`);
    sk.forEach((code, i) => assert.doesNotThrow(() => new vm.Script(code, { filename: `${name}#${i}` }), `${name} Skript #${i}`));
  }
  for (const z of Object.keys(B)) for (const f of CONFIG.files.filter(f => f.endsWith('.js'))) {
    assert.doesNotThrow(() => new vm.Script(lese(z, f), { filename: `${z}/${f}` }), `${z}/${f}`);
  }
});

test('JSON-Dateien, Manifest, version.json', () => {
  for (const z of Object.keys(B)) {
    for (const f of CONFIG.files.filter(f => /\.(json|webmanifest)$/.test(f))) assert.doesNotThrow(() => JSON.parse(lese(z, f)), `${z}/${f}`);
    const m = JSON.parse(lese(z, 'manifest.webmanifest'));
    assert.equal(m.id, '/' + CONFIG.ziele[z].verzeichnis + '/');
    assert.equal(m.scope, './'); assert.equal(m.start_url, './'); assert.equal(m.display, 'standalone');
    assert.ok(m.icons.some(i => i.sizes === '192x192') && m.icons.some(i => i.sizes === '512x512'));
    for (const i of m.icons) assert.ok(CONFIG.files.includes(i.src), `Icon ${i.src} wird veröffentlicht`);
    const v = JSON.parse(lese(z, 'version.json'));
    assert.equal(v.umgebung, z); assert.equal(v.commit, '0123456789abcdef'); assert.match(v.release, /^\d{8}T\d{6}Z-0123456$/);
    assert.equal(v.appVersion, B[z].appVersion);
    for (const f of CONFIG.files) assert.ok(v.dateien[f] && v.dateien[f].sha256.length === 64, `Prüfsumme ${f}`);
  }
});

test('Pfade: alle von index.html / sw.js geladenen lokalen Dateien werden veröffentlicht', () => {
  const html = lese('live', 'index.html');
  const lokal = new Set();
  for (const m of html.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"#:]+?)(?:\?[^"]*)?"/g)) if (!m[1].startsWith('data')) lokal.add(m[1]);
  for (const m of html.matchAll(/fetch\('([a-z0-9-]+\.json)/g)) lokal.add(m[1]);
  for (const m of html.matchAll(/'([a-z0-9-]+-preise\.json|pixel-geraete\.json)'/g)) lokal.add(m[1]);
  for (const m of html.matchAll(/(manifest\.webmanifest|sw\.js)\?v=/g)) lokal.add(m[1]);
  const sw = lese('live', 'sw.js');
  const shell = JSON.parse(sw.match(/const SHELL = (\[[^\]]*\]);/)[1].replace(/'/g, '"'));
  for (const s of shell) if (s !== './') lokal.add(s.replace(/^\.\//, '').replace(/\?.*$/, ''));
  assert.ok(lokal.size >= 8, [...lokal].join(','));
  for (const f of lokal) assert.ok(CONFIG.files.includes(f), `fehlt in config.files: ${f}`);
  assert.ok(!/https:\/\/hetec-it\.github\.io\/PS-Dashboard-Telekom/i.test(html), 'keine feste GitHub-Pages-Adresse der eigenen App');
});

test('Live/Beta getrennt: Namensraum, Cache-Namen, Beta-Schutz nur in Beta', () => {
  const L = CONFIG.ziele.live, Bt = CONFIG.ziele.beta;
  assert.notEqual(L.namensraum, Bt.namensraum);
  assert.ok(!L.namensraum.startsWith(Bt.namensraum) && !Bt.namensraum.startsWith(L.namensraum), 'kein Präfix-Verhältnis');
  assert.ok(!L.verzeichnis.startsWith(Bt.verzeichnis + '/') && !Bt.verzeichnis.startsWith(L.verzeichnis + '/'));
  for (const z of ['live', 'beta']) {
    const sw = lese(z, 'sw.js'), html = lese(z, 'index.html'), ns = CONFIG.ziele[z].namensraum;
    assert.match(sw, new RegExp(`const CACHE = "pencil-tcr-${ns}-v\\d+";`));
    assert.ok(sw.includes(`k.startsWith("pencil-tcr-${ns}-")`));
    assert.ok(html.includes(`var __PS_CACHE_PREFIX = 'pencil-tcr-${ns}-';`));
    assert.ok(html.indexOf('window.__PS_DEPLOY') < html.indexOf("localStorage.removeItem('ps_autosave_v1')"), 'Namensraum vor jedem Speicherzugriff');
  }
  assert.ok(!lese('live', 'index.html').includes('Beta-Schreibschutz'), 'Live ohne Firestore-Sperre');
  assert.ok(lese('beta', 'index.html').includes('Beta-Schreibschutz'), 'Beta mit Firestore-Sperre');
  assert.ok(B.beta.deploy.gesperrteUrls.length === 1 && B.live.deploy.gesperrteUrls.length === 0);
  const fsPos = lese('beta', 'index.html').indexOf('Beta-Schreibschutz');
  assert.ok(fsPos > lese('beta', 'index.html').indexOf('firebase-auth-compat.js') && fsPos < lese('beta', 'index.html').indexOf('src="archive-queue.js'), 'Sperre nach SDK, vor App-Code');
});

test('.htaccess: Platzhalter ersetzt, nur IfModule-gekapselte Direktiven', () => {
  for (const z of Object.keys(B)) {
    const h = lese(z, '.htaccess');
    assert.ok(!/__[A-Z]+__/.test(h), 'Platzhalter');
    const tiefe = h.split('\n').reduce((a, l) => {
      const t = l.trim();
      if (/^<IfModule/.test(t)) a.d++; else if (/^<\/IfModule>/.test(t)) a.d--;
      else if (t && !t.startsWith('#') && a.d === 0) a.frei.push(t);
      return a;
    }, { d: 0, frei: [] });
    assert.deepEqual(tiefe.frei, [], 'Direktiven außerhalb von IfModule');
  }
});

test('keine Zugangsdaten/Schlüssel im veröffentlichten Inhalt', () => {
  for (const z of Object.keys(B)) for (const f of fs.readdirSync(path.join(tmp, z))) {
    const t = fs.readFileSync(path.join(tmp, z, f), 'latin1');
    assert.ok(!/-----BEGIN [A-Z ]*PRIVATE KEY|"private_key"|FTP_PASSWORD|ftp:\/\/[^\s"']*@/i.test(t), `${z}/${f}`);
  }
});

test('ersetzeEinmal bricht bei 0 oder >1 Treffern ab', () => {
  assert.throws(() => ersetzeEinmal('a', 'b', 'c', 'x'));
  assert.throws(() => ersetzeEinmal('bb', 'b', 'c', 'x'));
  assert.equal(ersetzeEinmal('abc', 'b', 'X', 'x'), 'aXc');
});

// ── Laufzeit-Namensraum in einer simulierten Browserumgebung ─────────────────────────────────────────────
function browserSim(gemeinsam) {
  class Storage {
    constructor(m) { Object.defineProperty(this, '_m', { value: m }); }
    getItem(k) { return this._m.has(String(k)) ? this._m.get(String(k)) : null; }
    setItem(k, v) { this._m.set(String(k), String(v)); }
    removeItem(k) { this._m.delete(String(k)); }
    key(i) { return [...this._m.keys()][i] ?? null; }
    clear() { this._m.clear(); }
    get length() { return this._m.size; }
  }
  class IDBFactory {
    constructor(s) { this._s = s; }
    open(n) { this._s.add(n); return { name: n }; }
    deleteDatabase(n) { this._s.delete(n); return {}; }
    databases() { return Promise.resolve([...this._s].map(name => ({ name, version: 1 }))); }
  }
  const ctx = { console, Promise, Object, Array, String, location: { origin: 'https://ps.hetec-gmbh.de' }, document: { readyState: 'complete', body: null } };
  ctx.window = ctx; ctx.Storage = Storage; ctx.IDBFactory = IDBFactory;
  ctx.localStorage = new Storage(gemeinsam.ls); ctx.indexedDB = new IDBFactory(gemeinsam.idb);
  return vm.createContext(ctx);
}
function guardFuer(z) {
  const html = lese(z, 'index.html');
  const a = html.indexOf('<script>\n') + 9;
  return html.slice(a, html.indexOf('</script>', a));
}

test('Namensraum: LocalStorage/IndexedDB von Live und Beta trennen sich trotz gleicher Domain', async () => {
  const gemeinsam = { ls: new Map([['fremd', 'x']]), idb: new Set(['fremdeDB']) };
  const L = browserSim(gemeinsam), Bt = browserSim(gemeinsam);
  vm.runInContext(guardFuer('live'), L); vm.runInContext(guardFuer('beta'), Bt);
  const run = (c, code) => vm.runInContext(code, c);
  run(L, "localStorage.setItem('tps_shop','crailsheim'); localStorage.setItem('a','1'); indexedDB.open('PencilSellingParkedTelekom', 1)");
  run(Bt, "localStorage.setItem('tps_shop','beta'); indexedDB.open('PencilSellingParkedTelekom', 1)");
  assert.equal(run(L, "localStorage.getItem('tps_shop')"), 'crailsheim');
  assert.equal(run(Bt, "localStorage.getItem('tps_shop')"), 'beta');
  assert.equal(run(Bt, "localStorage.getItem('a')"), null);
  assert.equal(run(L, 'localStorage.length'), 2);
  assert.deepEqual(JSON.parse(run(L, 'JSON.stringify([localStorage.key(0), localStorage.key(1), localStorage.key(2)])')).sort(), ['a', 'tps_shop', null].sort());
  run(Bt, 'localStorage.clear()');
  assert.equal(run(L, "localStorage.getItem('tps_shop')"), 'crailsheim', 'clear() der Beta löscht nichts in Live');
  assert.equal(gemeinsam.ls.get('fremd'), 'x', 'fremde Schlüssel unberührt');
  run(L, "localStorage.removeItem('a')");
  assert.equal(run(L, 'localStorage.length'), 1);
  const nsL = CONFIG.ziele.live.namensraum, nsB = CONFIG.ziele.beta.namensraum;
  assert.ok(gemeinsam.idb.has(nsL + ':PencilSellingParkedTelekom') && gemeinsam.idb.has(nsB + ':PencilSellingParkedTelekom'));
  const dbs = await run(L, 'indexedDB.databases()');
  assert.deepEqual(JSON.parse(JSON.stringify(dbs.map(d => d.name))), ['PencilSellingParkedTelekom']);
  assert.ok(!run(L, 'window.__PS_DEPLOY.fehler'), 'kein Fehler im Guard');
});
