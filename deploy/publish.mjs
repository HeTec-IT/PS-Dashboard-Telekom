#!/usr/bin/env node
// Veröffentlicht einen Build atomar auf dem HeTec-Webserver:
//   1) vollständiger Upload in eine NICHT öffentliche Staging-Ablage (/_deploy/<app>/<ziel>/staging-<release>)
//   2) Prüfung (Dateiliste + Größen)
//   3) Umschalten per Umbenennen: aktuelles Verzeichnis → Sicherung (releases/<alte-release>), Staging → aktuelles Verzeichnis
//   4) ältere Sicherungen über "behalteReleases" hinaus entfernen (nur innerhalb der eigenen Ablage)
//   node deploy/publish.mjs --ziel beta --quelle dist/beta [--nur-bei-aenderung]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './build.mjs';
import { verbinde, grenzen, pruefe, existiert, sichereAblage, versionVon, tlsInfo } from './ftp.mjs';

const HIER = path.dirname(fileURLToPath(import.meta.url));
const a = Object.fromEntries(process.argv.slice(2).map((v, i, l) => v.startsWith('--') ? [v.slice(2), l[i + 1] && !l[i + 1].startsWith('--') ? l[i + 1] : true] : null).filter(Boolean));
const ziel = a.ziel;
const quelle = path.resolve(a.quelle || `dist/${ziel}`);
const ausgabe = (k, v) => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
const log = (...x) => console.log('[deploy]', ...x);

const neu = JSON.parse(fs.readFileSync(path.join(quelle, 'version.json'), 'utf8'));
if (neu.umgebung !== ziel) throw new Error(`Build ist für "${neu.umgebung}", nicht für "${ziel}"`);
const lokal = fs.readdirSync(quelle).filter(f => fs.statSync(path.join(quelle, f)).isFile());

// Vorabprüfung: Ohne gültiges HTTPS-Zertifikat wird NICHT veröffentlicht (Service Worker/PWA, Datenschutz).
// (Nur die lokalen Tests gegen den FTPS-Testserver setzen PS_TEST_OHNE_HTTPS_VORAB=1.)
if (process.env.PS_TEST_OHNE_HTTPS_VORAB !== '1') try {
  await fetch(CONFIG.ziele[ziel].url + '?vorab=' + Date.now(), { redirect: 'manual', cache: 'no-store' });
} catch (e) {
  const code = (e.cause && e.cause.code) || e.message;
  console.error(`::error::HTTPS für ${CONFIG.host} ist nicht gültig (${code}). Keine Veröffentlichung. ` +
    'Abhilfe: Im DomainFactory-Kundenmenü für die Subdomain ein SSL-Zertifikat (z. B. Let\'s Encrypt) aktivieren – siehe docs/HOSTING-HETEC.md.');
  process.exit(2);
}

// Unverändert? (nur Inhalt vergleichen, Versionsmetadaten ignorieren) – über HTTPS, ohne FTP-Anmeldung
if (a['nur-bei-aenderung']) {
  try {
    const r = await fetch(CONFIG.ziele[ziel].url + 'version.json?t=' + Date.now(), { cache: 'no-store' });
    if (r.ok) {
      const alt = await r.json();
      const gleich = JSON.stringify(alt.dateien) === JSON.stringify(neu.dateien) && alt.sperreStatistik === neu.sperreStatistik && alt.sperreArchiv === neu.sperreArchiv;
      if (gleich) { log(`Keine Änderung gegenüber ${alt.release} – nichts zu veröffentlichen.`); ausgabe('veroeffentlicht', 'false'); ausgabe('vorher', alt.release); process.exit(0); }
    }
  } catch (e) { log('Vergleich mit dem Server nicht möglich, veröffentliche:', e.message); }
}

const g = grenzen(ziel);
const c = await verbinde();
let umgeschaltet = false;
try {
  const t = tlsInfo(c);
  log(`FTPS verbunden: ${t.protokoll}, Zertifikat geprüft=${t.autorisiert}`);
  await sichereAblage(c, g, fs.readFileSync(path.join(HIER, 'htaccess-gesperrt.txt'), 'utf8'));

  // 1) Upload in Staging
  const staging = `${g.ablage}/staging-${neu.release}`;
  pruefe(g, staging, 'upload');
  if (await existiert(c, g.ablage, `staging-${neu.release}`)) await c.removeDir(staging);
  await c.ensureDir(staging); await c.cd('/');
  for (const f of lokal) {
    await c.uploadFrom(path.join(quelle, f), `${staging}/${f}`);
  }
  // 2) Prüfen
  const liste = new Map((await c.list(staging)).map(e => [e.name, e.size]));
  for (const f of lokal) {
    const soll = fs.statSync(path.join(quelle, f)).size;
    if (!liste.has(f)) throw new Error(`Upload unvollständig: ${f} fehlt in Staging`);
    if (liste.get(f) !== soll) throw new Error(`Upload fehlerhaft: ${f} hat ${liste.get(f)} statt ${soll} Bytes`);
  }
  log(`Staging vollständig: ${lokal.length} Dateien`);

  // 3) Umschalten
  const name = g.live.slice(1);
  let vorher = '';
  if (await existiert(c, '/', name)) {
    const alt = await versionVon(c, g.live);
    if (!alt || alt.app !== CONFIG.app || alt.umgebung !== ziel) {
      if (!a.uebernehmen) throw new Error(`${g.live} existiert, enthält aber keine ${CONFIG.app}/${ziel}-Version (version.json). Abbruch, um fremde Dateien nicht zu verändern. (Bewusst übernehmen: --uebernehmen)`);
    }
    vorher = (alt && alt.release) || `unbekannt-${neu.release}`;
    let ziel2 = `${g.releases}/${vorher}`;
    if (await existiert(c, g.releases, vorher)) ziel2 = `${g.releases}/${vorher}-x${Date.now()}`;
    pruefe(g, g.live, 'rename'); pruefe(g, ziel2, 'rename');
    await c.rename(g.live, ziel2);
    try {
      await c.rename(staging, g.live);
    } catch (e) {
      await c.rename(ziel2, g.live); // Rückweg: alter Stand sofort wieder aktiv
      throw new Error('Umschalten fehlgeschlagen, alter Stand wiederhergestellt: ' + e.message);
    }
    log(`Umgeschaltet: ${vorher} → ${neu.release} (Sicherung: ${ziel2})`);
    ausgabe('sicherung', ziel2.split('/').pop());
  } else {
    pruefe(g, g.live, 'rename');
    await c.rename(staging, g.live);
    log(`Erstveröffentlichung: ${g.live} → ${neu.release}`);
  }
  umgeschaltet = true;
  ausgabe('vorher', vorher); ausgabe('veroeffentlicht', 'true'); ausgabe('release', neu.release);

  // 4) Aufräumen (nur eigene Sicherungen / verwaiste Staging-Ordner)
  const rel = (await c.list(g.releases)).filter(e => e.isDirectory).map(e => e.name).sort();
  const weg = rel.slice(0, Math.max(0, rel.length - CONFIG.behalteReleases));
  for (const d of weg) { pruefe(g, `${g.releases}/${d}`, 'remove'); await c.removeDir(`${g.releases}/${d}`); await c.cd('/'); log('Alte Sicherung entfernt:', d); }
  for (const e of await c.list(g.ablage)) {
    if (e.isDirectory && e.name.startsWith('staging-')) { pruefe(g, `${g.ablage}/${e.name}`, 'remove'); await c.removeDir(`${g.ablage}/${e.name}`); await c.cd('/'); }
  }
} finally {
  c.close();
  if (!umgeschaltet) log('Nicht umgeschaltet – der bisherige Stand bleibt unverändert online.');
}
