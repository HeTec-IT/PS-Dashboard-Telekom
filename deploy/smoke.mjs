#!/usr/bin/env node
// Smoke-Test einer veröffentlichten Umgebung über HTTPS (ohne Anmeldung, ohne Beratung, ohne Archivierung).
//   node deploy/smoke.mjs --ziel beta [--release <id>] [--quelle dist/beta] [--browser] [--leicht]
// --leicht: nur Erreichbarkeit/Statuscodes/Manifest/Service Worker/Version (für die regelmäßige Überwachung)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONFIG } from './build.mjs';

const a = Object.fromEntries(process.argv.slice(2).map((v, i, l) => v.startsWith('--') ? [v.slice(2), l[i + 1] && !l[i + 1].startsWith('--') ? l[i + 1] : true] : null).filter(Boolean));
const ziel = a.ziel;
const Z = CONFIG.ziele[ziel];
const URL0 = a.url || Z.url;
const fehler = [], warn = [], ok = [];
const pruef = (bed, text, nurWarnung) => { (bed ? ok : nurWarnung ? warn : fehler).push(text); return bed; };
const holen = async (u, opt = {}) => {
  let letzte;
  for (let i = 0; i < 4; i++) {
    try { return await fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store', redirect: 'manual', ...opt }); } catch (e) { letzte = e; await new Promise(r => setTimeout(r, 2000 * (i + 1))); }
  }
  throw new Error(`${u}: nicht erreichbar (${letzte && (letzte.cause && letzte.cause.code || letzte.message)})`);
};
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

async function http() {
  const idx = await holen(URL0);
  if (!pruef(idx.status === 200, `index: HTTP ${idx.status}`)) return null;
  pruef(/text\/html/.test(idx.headers.get('content-type') || ''), `index: Content-Type ${idx.headers.get('content-type')}`);
  const html = await idx.text();
  pruef(html.includes('window.__PS_DEPLOY') && html.includes(`"umgebung":"${ziel}"`), 'index: Hosting-Build für diese Umgebung');
  pruef(idx.headers.get('x-content-type-options') === 'nosniff', 'Sicherheits-Header (mod_headers) aktiv', true);

  const vr = await holen(URL0 + 'version.json');
  pruef(vr.status === 200, `version.json: HTTP ${vr.status}`);
  const v = vr.status === 200 ? await vr.json() : {};
  pruef(v.app === CONFIG.app && v.umgebung === ziel, `version.json: ${v.app}/${v.umgebung} ${v.release} (App ${v.appVersion}, Commit ${String(v.commit || '').slice(0, 7)})`);
  if (a.release) pruef(v.release === a.release, `erwartete Release ${a.release}, Server liefert ${v.release}`);
  pruef(html.includes(`content="${CONFIG.app} ${ziel} ${v.appVersion} ${v.release}"`), 'index.html gehört zu version.json');

  const mr = await holen(URL0 + 'manifest.webmanifest');
  pruef(mr.status === 200, `Manifest: HTTP ${mr.status}`);
  if (mr.status === 200) { const m = JSON.parse(await mr.text()); pruef(m.id === '/' + Z.verzeichnis + '/' && m.scope === './', `Manifest: id ${m.id}, scope ${m.scope}`); }
  pruef(/json/.test(mr.headers.get('content-type') || ''), `Manifest Content-Type ${mr.headers.get('content-type')}`, true);
  const sr = await holen(URL0 + 'sw.js');
  const swText = sr.status === 200 ? await sr.text() : '';
  pruef(sr.status === 200 && swText.includes(`pencil-tcr-${Z.namensraum}-`), `Service Worker: HTTP ${sr.status}, eigener Cache-Name`);
  pruef(/javascript/.test(sr.headers.get('content-type') || ''), `Service Worker Content-Type ${sr.headers.get('content-type')}`);

  // Alle Dateien mit Prüfsumme (bei --leicht nur Erreichbarkeit der wichtigsten)
  const dateien = Object.keys(v.dateien || {});
  for (const f of (a.leicht ? dateien.filter(f => /\.(js|png)$/.test(f)) : dateien)) {
    const r = await holen(URL0 + f);
    if (!pruef(r.status === 200, `${f}: HTTP ${r.status}`)) continue;
    if (!a.leicht) { const b = Buffer.from(await r.arrayBuffer()); pruef(sha(b) === v.dateien[f].sha256, `${f}: Prüfsumme`); }
  }
  // Nicht öffentlich: versteckte Dateien und Deploy-Ablage
  const ht = await holen(URL0 + '.htaccess');
  pruef(ht.status !== 200, `.htaccess nicht abrufbar (HTTP ${ht.status})`);
  const host = new URL(URL0).origin;
  for (const p of [`/${CONFIG.deployRoot}/`, `/${CONFIG.deployRoot}/.htaccess`, `/${CONFIG.deployRoot}/${CONFIG.app}/${ziel}/releases/`]) {
    const r = await holen(host + p);
    pruef(r.status !== 200, `Deploy-Ablage ${p} nicht öffentlich (HTTP ${r.status})`);
  }
  if (a.vorher) {
    const r = await holen(`${host}/${CONFIG.deployRoot}/${CONFIG.app}/${ziel}/releases/${a.vorher}/version.json`);
    pruef(r.status !== 200, `Sicherung ${a.vorher} nicht öffentlich (HTTP ${r.status})`);
  }
  // HTTP → HTTPS
  try {
    const r = await fetch(URL0.replace(/^https:/, 'http:') + '?t=' + Date.now(), { redirect: 'manual' });
    pruef([301, 302, 307, 308].includes(r.status) && /^https:/.test(r.headers.get('location') || ''), `HTTP leitet auf HTTPS um (HTTP ${r.status})`, true);
  } catch (e) { warn.push('HTTP-Umleitung nicht prüfbar: ' + e.message); }
  return v;
}

async function browser(v) {
  const { chromium } = await import('playwright');
  const b = await chromium.launch({ executablePath: process.env.PW_CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  try {
    for (const g of [
      { n: 'Galaxy Tab S9 FE', vp: { width: 1280, height: 800 }, ua: 'Mozilla/5.0 (Linux; Android 14; SM-X510) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', apple: false },
      { n: 'iPad', vp: { width: 1180, height: 820 }, ua: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', apple: true }
    ]) {
      const ctx = await b.newContext({ viewport: g.vp, userAgent: g.ua, hasTouch: true });
      const pg = await ctx.newPage();
      const errs = [];
      pg.on('pageerror', e => errs.push(String(e).slice(0, 200)));
      await pg.goto(URL0, { waitUntil: 'load', timeout: 60000 });
      const ergebnis = await pg.waitForFunction(() => document.querySelector('#ps-gate-email') || window.__PS_USER_UID, null, { timeout: 45000 }).then(() => true, () => false);
      await pg.waitForTimeout(2500);
      const st = await pg.evaluate(async () => ({
        d: window.__PS_DEPLOY, modus: window.__PENCIL_INSTALL_MODE,
        sw: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).map(r => r.scope) : []
      }));
      pruef(ergebnis, `${g.n}: Anmeldemaske geladen`);
      pruef(st.d && st.d.release === v.release && !st.d.fehler, `${g.n}: Laufzeit ${st.d && st.d.release}${st.d && st.d.fehler ? ' Fehler: ' + st.d.fehler : ''}`);
      if (ziel === 'beta') pruef(st.d && st.d.firestoreSchutz === true, `${g.n}: Beta-Schreibschutz aktiv`);
      if (!g.apple) pruef(st.sw.length === 1 && st.sw[0] === URL0, `${g.n}: Service Worker registriert mit Scope ${st.sw.join(',') || '—'}`);
      else pruef(st.modus === 'apple-shortcut' && st.sw.length === 0, `${g.n}: Apple-Verknüpfungsmodus ohne Service Worker`);
      pruef(errs.length === 0, `${g.n}: keine JavaScript-Laufzeitfehler ${errs.join(' | ')}`);
      await ctx.close();
    }
  } finally { await b.close(); }
}

let v = null;
try {
  v = await http();
  if (v && a.browser && !fehler.length) await browser(v);
} catch (e) { fehler.push(e.message); }
const bericht = [`## Smoke-Test ${CONFIG.app} ${ziel} – ${URL0}`, '', ...ok.map(x => `- ✅ ${x}`), ...warn.map(x => `- ⚠️ ${x}`), ...fehler.map(x => `- ❌ ${x}`), ''].join('\n');
console.log(bericht);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, bericht + '\n');
if (a.json) fs.writeFileSync(a.json, JSON.stringify({ ziel, url: URL0, ok, warn, fehler, version: v }, null, 2));
process.exit(fehler.length ? 1 : 0);
