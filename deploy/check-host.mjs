#!/usr/bin/env node
// Prüft den HeTec-Webserver, BEVOR die App veröffentlicht wird – mit einer temporären, nicht sensiblen Testdatei:
//   - FTPS (explizites TLS, Zertifikat geprüft), Startverzeichnis, vorhandene Einträge (nur Namen)
//   - FTP-Stammverzeichnis = öffentliches Webverzeichnis von https://ps.hetec-gmbh.de/ ?
//   - HTTPS-Zertifikat, .htaccess-Unterstützung (Header, Sperren, Umleitung), Umbenennen von Verzeichnissen (atomares Umschalten)
//   - räumt den Testordner vollständig wieder ab (nur diesen einen Ordner)
//   node deploy/check-host.mjs
import fs from 'node:fs';
import tls from 'node:tls';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './build.mjs';
import { verbinde, tlsInfo, schreibeText, existiert } from './ftp.mjs';

const HIER = path.dirname(fileURLToPath(import.meta.url));
const zeilen = [];
let fehler = 0;
const melde = (ok, t, nurInfo) => { zeilen.push(`- ${nurInfo ? 'ℹ️' : ok ? '✅' : '❌'} ${t}`); if (!ok && !nurInfo) fehler++; console.log((nurInfo ? 'INFO ' : ok ? 'OK   ' : 'FEHLER ') + t); };
const host = CONFIG.host;
const id = `_ps-hostcheck-${process.env.GITHUB_RUN_ID || Date.now()}`;
const token = crypto.randomBytes(12).toString('hex');
const holen = (u, o = {}) => fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store', redirect: 'manual', ...o });

function httpsZertifikat() {
  return new Promise(res => {
    const s = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false }, () => {
      const c = s.getPeerCertificate();
      res({ autorisiert: s.authorized, grund: s.authorizationError || '', cn: c.subject && c.subject.CN, san: c.subjectaltname, aussteller: c.issuer && (c.issuer.O || c.issuer.CN), bis: c.valid_to, protokoll: s.getProtocol() });
      s.end();
    });
    s.on('error', e => res({ autorisiert: false, grund: e.code || e.message }));
    s.setTimeout(15000, () => { s.destroy(); res({ autorisiert: false, grund: 'Zeitüberschreitung' }); });
  });
}

let c;
try {
  c = await verbinde();
  const t = tlsInfo(c);
  melde(t.autorisiert, `FTPS ${t.protokoll} (${t.chiffre}), Zertifikat geprüft: CN=${t.zertifikat && t.zertifikat.cn}, SAN=${t.zertifikat && t.zertifikat.san}, Aussteller=${t.zertifikat && t.zertifikat.aussteller}, gültig bis ${t.zertifikat && t.zertifikat.gueltigBis}`);
  melde(true, `FTP-Startverzeichnis: ${await c.pwd()}`);
  const wurzel = await c.list('/');
  melde(true, `Einträge im FTP-Stammverzeichnis: ${wurzel.map(e => e.name + (e.isDirectory ? '/' : '')).join(', ') || '—'}`, true);
  for (const z of Object.keys(CONFIG.ziele)) melde(true, `/${CONFIG.ziele[z].verzeichnis}/ vorhanden: ${wurzel.some(e => e.name === CONFIG.ziele[z].verzeichnis) ? 'ja' : 'nein (wird beim ersten Deployment angelegt)'}`, true);

  // Testordner mit Testdatei, App-.htaccess und gesperrtem Unterordner
  if (await existiert(c, '/', id)) throw new Error(`${id} existiert bereits`);
  await c.ensureDir(`/${id}/gesperrt`); await c.cd('/'); await c.ensureDir(`/${id}/app`); await c.cd('/');
  await schreibeText(c, `/${id}/check.txt`, `ps-hostcheck ${token}\n`);
  await schreibeText(c, `/${id}/app/index.html`, `<!doctype html><title>ps-hostcheck</title>${token}`);
  await schreibeText(c, `/${id}/app/.htaccess`, fs.readFileSync(path.join(HIER, 'htaccess-app.txt'), 'utf8').replaceAll('__ZIEL__', 'hostcheck').replaceAll('__RELEASE__', id).replaceAll('__BASIS__', `/${id}/app/`));
  await schreibeText(c, `/${id}/gesperrt/.htaccess`, fs.readFileSync(path.join(HIER, 'htaccess-gesperrt.txt'), 'utf8'));
  await schreibeText(c, `/${id}/gesperrt/geheim.txt`, 'nicht öffentlich\n');
  melde(true, 'Testordner per FTPS hochgeladen');

  const z = await httpsZertifikat();
  melde(z.autorisiert, `HTTPS-Zertifikat https://${host}/: ${z.autorisiert ? 'gültig' : 'UNGÜLTIG (' + z.grund + ')'} – CN=${z.cn}, SAN=${z.san}, Aussteller=${z.aussteller}, bis ${z.bis}, ${z.protokoll}`);

  // Bei ungültigem HTTPS-Zertifikat: Zuordnung FTP ↔ Webverzeichnis trotzdem diagnostizieren – nur über HTTP und nur mit
  // der nicht sensiblen Testdatei. Die Zertifikatsprüfung wird dafür NICHT abgeschaltet; HTTPS bleibt als Fehler markiert.
  const proto = z.autorisiert ? 'https' : 'http';
  if (!z.autorisiert) melde(false, 'HTTPS nicht nutzbar → Diagnose der Verzeichniszuordnung ersatzweise über HTTP (nur Testdatei). Die App wird NICHT veröffentlicht, solange HTTPS ungültig ist.', true);
  const basis = `${proto}://${host}/${id}/`;
  let r = await holen(basis + 'check.txt');
  const txt = r.status === 200 ? await r.text() : '';
  melde(r.status === 200 && txt.includes(token), `FTP-Stammverzeichnis ist das Webverzeichnis: ${basis}check.txt → HTTP ${r.status}${txt.includes(token) ? ', Inhalt stimmt' : ''}`);
  r = await holen(basis + 'app/');
  if (proto === 'https') {
    const idx = r.status === 200 ? await r.text() : '';
    melde(r.status === 200 && idx.includes(token), `App-.htaccess wird akzeptiert (kein Serverfehler): ${basis}app/ → HTTP ${r.status}`);
    melde(r.headers.get('x-ps-release') === id, `mod_headers aktiv (X-PS-Release): ${r.headers.get('x-ps-release') || 'fehlt'}`, r.headers.get('x-ps-release') !== id);
    melde(true, `Cache-Control index.html: ${r.headers.get('cache-control') || '—'}; Server: ${r.headers.get('server') || '—'}`, true);
  } else {
    const loc = r.headers.get('location') || '';
    melde(r.status !== 500, `App-.htaccess verursacht keinen Serverfehler: HTTP ${r.status}`);
    melde([301, 302].includes(r.status) && loc.startsWith('https://'), `mod_rewrite aktiv: HTTP → HTTPS-Umleitung (${r.status} ${loc})`, true);
  }
  r = await holen(basis + 'app/.htaccess');
  melde(r.status !== 200, `.htaccess nicht abrufbar: HTTP ${r.status}`);
  r = await holen(basis + 'gesperrt/geheim.txt');
  melde(r.status !== 200, `Gesperrter Ordner (Deploy-Ablage) nicht öffentlich: HTTP ${r.status}`);
  if (z.autorisiert) {
    try {
      r = await fetch(`http://${host}/${id}/check.txt`, { redirect: 'manual' });
      melde([301, 302, 307, 308].includes(r.status), `HTTP → HTTPS: HTTP ${r.status} ${r.headers.get('location') || ''}`, true);
    } catch (e) { melde(false, 'HTTP (Port 80) nicht erreichbar: ' + (e.cause && e.cause.code || e.message), true); }
  }

  // Verzeichnis umbenennen (Grundlage für das atomare Umschalten)
  await c.ensureDir(`/${id}/a`); await c.cd('/');
  await schreibeText(c, `/${id}/a/x.txt`, token);
  await c.rename(`/${id}/a`, `/${id}/b`);
  r = await holen(basis + 'b/x.txt');
  melde(r.status === 200 && (await r.text()) === token, `Verzeichnis-Umbenennung (RNFR/RNTO) funktioniert: HTTP ${r.status}`);
} catch (e) {
  melde(false, 'Abbruch: ' + (e.code ? e.code + ' ' : '') + e.message);
} finally {
  if (c && !c.closed) {
    try { if (await existiert(c, '/', id)) { await c.removeDir(`/${id}`); melde(true, `Testordner /${id} entfernt`); } } catch (e) { melde(false, `Testordner /${id} konnte nicht entfernt werden: ${e.message}`); }
    c.close();
  }
}
const bericht = `## Host-Prüfung ${host}\n\n${zeilen.join('\n')}\n`;
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, bericht);
process.exit(fehler ? 1 : 0);
