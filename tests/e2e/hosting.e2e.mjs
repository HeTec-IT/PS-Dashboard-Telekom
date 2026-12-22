// Hosting ps.hetec-gmbh.de – Browser-E2E gegen die GEBAUTEN Live- und Beta-Dateien (deploy/build.mjs), beide unter
// derselben Domain wie später auf dem HeTec-Webserver (/telekom/ und /telekom-beta/). Synthetische Daten, Firebase-Ersatz.
//   PS_BRAND=telekom node --test tests/e2e/hosting.e2e.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { staticServer, BRANDS, PW, flows, launch, context, page } from './harness.mjs';
import { baue, CONFIG } from '../../deploy/build.mjs';

const B = BRANDS.telekom;
const SH = 'telekom-crailsheim';
const LIVE = '/' + CONFIG.ziele.live.verzeichnis + '/';
const BETA = '/' + CONFIG.ziele.beta.verzeichnis + '/';
const prof = (name, extra = {}) => ({ name, vorname: name.split(' ')[0], nachname: name.split(' ')[1], role: 'verkaeufer', active: true, status: 'approved', shopId: SH, ...extra });
const ACC = [['uidA', 'test.anna@hetec-gmbh.de', prof('Anna Archiv')]];
const SEED = { accounts: ACC.map(([uid, email]) => ({ uid, email, password: PW })), docs: Object.fromEntries(ACC.map(([uid, email, p]) => [B.ns + '|users/' + uid, { ...p, email }])) };

let srv, browser, root;
before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-hosting-'));
  baue({ ziel: 'live', out: path.join(root, CONFIG.ziele.live.verzeichnis), sha: 'e2e0000live' });
  baue({ ziel: 'beta', out: path.join(root, CONFIG.ziele.beta.verzeichnis), sha: 'e2e0000beta' });
  // Prüfseite OHNE Namensraum: zeigt die ROHEN Schlüssel/Datenbanken der Domain
  fs.writeFileSync(path.join(root, 'probe.html'), '<!doctype html><title>probe</title><script>' +
    'window.roh=async()=>{const ls=[];for(let i=0;i<localStorage.length;i++)ls.push(localStorage.key(i));' +
    'const db=indexedDB.databases?(await indexedDB.databases()).map(d=>d.name):[];return{ls,db,caches:await caches.keys()};};</script>');
  srv = await staticServer(root);
  browser = await launch();
});
after(async () => { if (browser) await browser.close(); if (srv) await srv.close(); if (root) fs.rmSync(root, { recursive: true, force: true }); });

const fl = flows();
const tap = async (loc, n = 1) => { await loc.waitFor({ state: 'attached', timeout: 5000 }); await loc.evaluate((b, k) => { for (let i = 0; i < k; i++) b.click(); }, n); };
async function login(pg, dir) {
  await pg.goto(srv.url + dir);
  await pg.waitForSelector('#ps-gate-email', { timeout: 30000 });
  await pg.fill('#ps-gate-email', ACC[0][1]); await pg.fill('#ps-gate-pw', PW); await pg.click('#ps-gate-submit');
  await pg.waitForFunction(() => window.__PS_USER_UID === 'uidA' && window.PSZaehler, null, { timeout: 40000 });
  await pg.waitForTimeout(1200);
}
async function seite2(pg) {
  // wie tests/e2e/statistik.e2e.mjs → seite1(): Schnellauswahl + Pflichtfelder
  for (const t of ['o2', 'iPhone', '< 10 GB', 'Kabel', 'Ja', 'Tablet', 'Streaming', 'Netflix', '< 1 J.']) {
    try { await tap(pg.locator('button:visible', { hasText: new RegExp('^' + t.replace(/[.*+?^${}()|[\]\\<]/g, '\\$&') + '$') }).first()); } catch (e) {}
  }
  for (const t of ['Neukunde', 'Junge Leute']) { try { await tap(pg.locator('button:visible', { hasText: t }).first()); } catch (e) {} }
  try { await tap(pg.locator('button:visible', { hasText: /^Telekom$/ }).last()); } catch (e) {}
  await pg.waitForTimeout(200);
  await tap(pg.locator('button:visible', { hasText: 'Zum Angebot' }).first());
  await pg.waitForFunction(() => window.__currentView === 'offer', null, { timeout: 8000 });
  await pg.evaluate(async () => { for (let i = 0; i < 3; i++) await PSZaehler.flush(); });
}
const analytics = pg => pg.evaluate(ns => Object.keys(firebase.__state().docs).filter(k => k.startsWith(ns + '|analytics/')).length, B.ns);

test('Hosting: Live/Beta unter einer Domain', { timeout: 600000 }, async t => {
  const ctx = await context(browser, srv, 'telekom', SEED, fl, B.archiveFlow);
  const live = await page(ctx);
  const beta = await page(ctx);

  await t.test('Live: Login, Seite 2 → genau eine Statistik-Zählung (Live schreibt normal)', async () => {
    await login(live, LIVE);
    await seite2(live);
    assert.equal(await analytics(live), 1);
    const d = await live.evaluate(() => window.__PS_DEPLOY);
    assert.equal(d.umgebung, 'live'); assert.equal(d.namensraum, CONFIG.ziele.live.namensraum);
    assert.equal(await live.locator('#ps-beta-kennung').count(), 0, 'keine Beta-Kennung in Live');
  });

  await t.test('Beta: eigene Anmeldung (Live-Sitzung wird NICHT übernommen)', async () => {
    await beta.goto(srv.url + BETA);
    await beta.waitForSelector('#ps-gate-email', { timeout: 30000 });
    assert.equal(await beta.evaluate(() => window.__PS_USER_UID || ''), '');
  });

  await t.test('Beta: Seite 2 → KEINE produktive Statistik, Kennung sichtbar', async () => {
    await login(beta, BETA);
    await seite2(beta);
    assert.equal(await analytics(beta), 0, 'Beta darf nichts in "analytics" schreiben');
    const d = await beta.evaluate(() => window.__PS_DEPLOY);
    assert.equal(d.umgebung, 'beta'); assert.ok(d.firestoreSchutz, 'Firestore-Schutz aktiv'); assert.ok(d.unterdrueckt >= 1, 'Schreibzugriff unterdrückt');
    assert.ok(!d.fehler, 'kein Guard-Fehler: ' + d.fehler);
    assert.match(await beta.locator('#ps-beta-kennung').innerText(), /BETA/);
  });

  await t.test('Beta: Archiv-Upload wird blockiert, Live nicht', async () => {
    const u = 'https://example.invalid/powerautomate/automations/direct/cu/22/workflows/' + B.archiveFlow + '/triggers/manual/paths/invoke';
    const rb = await beta.evaluate(async u => { try { await fetch(u, { method: 'POST', mode: 'no-cors', body: '{}' }); return 'ok'; } catch (e) { return String(e.message); } }, u);
    assert.match(rb, /BETA/);
    const vorher = fl.payloads.length;
    const rl = await live.evaluate(async u => { try { await fetch(u, { method: 'POST', mode: 'no-cors', body: '{}' }); return 'ok'; } catch (e) { return String(e.message); } }, u);
    assert.equal(rl, 'ok'); assert.equal(fl.payloads.length, vorher + 1, 'Live erreicht den (Test-)Flow');
  });

  await t.test('Trennung: rohe LocalStorage-Schlüssel, IndexedDB und Caches tragen den Namensraum', async () => {
    const pr = await page(ctx);
    await pr.goto(srv.url + '/probe.html');
    const r = await pr.evaluate(() => window.roh());
    const ns = [CONFIG.ziele.live.namensraum + ':', CONFIG.ziele.beta.namensraum + ':'];
    const fremd = r.ls.filter(k => !ns.some(n => k.startsWith(n)));
    assert.deepEqual(fremd, [], 'LocalStorage ohne Namensraum: ' + fremd.join(', '));
    assert.ok(r.ls.some(k => k.startsWith(ns[0])) && r.ls.some(k => k.startsWith(ns[1])), 'beide Umgebungen haben eigene Schlüssel');
    const dbFremd = r.db.filter(n => !ns.some(p => String(n).startsWith(p)));
    assert.deepEqual(dbFremd, [], 'IndexedDB ohne Namensraum: ' + dbFremd.join(', '));
    await pr.close();
  });

  await t.test('Beta-Logout lässt Live angemeldet', async () => {
    await beta.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
    await live.reload();
    await live.waitForFunction(() => window.__PS_USER_UID === 'uidA', null, { timeout: 40000 });
  });

  await t.test('Keine Skriptfehler', async () => {
    assert.deepEqual(live.errs, []); assert.deepEqual(beta.errs, []);
  });
  await ctx.close();
});

const GERAETE = [
  { name: 'Galaxy Tab S9 FE quer', viewport: { width: 1280, height: 800 }, ua: 'Mozilla/5.0 (Linux; Android 14; SM-X510) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', apple: false },
  { name: 'Galaxy Tab S9 FE hoch', viewport: { width: 800, height: 1280 }, ua: 'Mozilla/5.0 (Linux; Android 14; SM-X510) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', apple: false },
  { name: 'iPad quer', viewport: { width: 1180, height: 820 }, ua: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', apple: true },
  { name: 'iPad hoch', viewport: { width: 820, height: 1180 }, ua: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', apple: true }
];

for (const g of GERAETE) {
  test(`Tablet-Ansicht ${g.name}: Live + Beta laden, PWA-Modus korrekt`, { timeout: 180000 }, async () => {
    for (const dir of [LIVE, BETA]) {
      const c2 = await browser.newContext({ viewport: g.viewport, userAgent: g.ua, hasTouch: true, isMobile: false });
      // gleiche Netz-Attrappen wie im Harness, aber mit Geräte-UA/Viewport
      await c2.addInitScript(s => { window.__FAKE_FB_SEED = s; }, SEED);
      await c2.route(u => !u.href.startsWith(srv.url) && !/^(data|blob):/.test(u.href), r => {
        const u = r.request().url();
        if (/firebase-app-compat\.js/.test(u)) return r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(new URL('./fake-firebase-compat.js', import.meta.url), 'utf8') });
        if (/gstatic\.com\/firebasejs\//.test(u)) return r.fulfill({ contentType: 'text/javascript', body: '' });
        const nm = process.env.PS_NODE_MODULES || path.join(process.cwd(), 'node_modules');
        if (/react-dom@18/.test(u)) return r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(nm, 'react-dom/umd/react-dom.production.min.js')) });
        if (/react@18/.test(u)) return r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(nm, 'react/umd/react.production.min.js')) });
        if (/tailwindcss/.test(u)) return r.fulfill({ contentType: 'text/javascript', body: '' });
        return r.abort();
      });
      const pg = await page(c2);
      await pg.goto(srv.url + dir);
      await pg.waitForSelector('#ps-gate-email', { timeout: 30000 });
      const st = await pg.evaluate(async () => {
        await new Promise(r => setTimeout(r, 1500));
        const regs = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : [];
        return {
          mode: window.__PENCIL_INSTALL_MODE, manifest: !!document.querySelector('link[rel="manifest"]'),
          scopes: regs.map(r => new URL(r.scope).pathname), overflow: document.documentElement.scrollWidth > window.innerWidth + 2
        };
      });
      if (g.apple) {
        assert.equal(st.mode, 'apple-shortcut'); assert.equal(st.manifest, false, 'Apple: kein Manifest (personalisierte Verknüpfung)');
        assert.deepEqual(st.scopes, [], 'Apple: kein Service Worker');
      } else {
        assert.equal(st.mode, 'pwa'); assert.equal(st.manifest, true);
        assert.ok(st.scopes.every(s => s === dir), `Service Worker nur im eigenen Verzeichnis (${dir}): ${st.scopes}`);
      }
      assert.equal(st.overflow, false, 'kein waagrechtes Überlaufen');
      assert.deepEqual(pg.errs, [], 'keine Skriptfehler');
      await c2.close();
    }
  });
}

test('Manifest Live/Beta: eigene ID, Scope, Start-URL, Icons', async () => {
  for (const [ziel, dir] of [['live', LIVE], ['beta', BETA]]) {
    const r = await fetch(srv.url + dir + 'manifest.webmanifest'); assert.equal(r.status, 200);
    const m = await r.json();
    assert.equal(m.id, dir); assert.equal(m.scope, './'); assert.equal(m.start_url, './');
    assert.equal(m.name, CONFIG.ziele[ziel].appName);
    for (const ic of m.icons) assert.equal((await fetch(srv.url + dir + ic.src)).status, 200, ic.src);
    const v = await (await fetch(srv.url + dir + 'version.json')).json();
    assert.equal(v.umgebung, ziel);
  }
});
