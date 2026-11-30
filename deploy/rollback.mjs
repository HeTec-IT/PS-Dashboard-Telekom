#!/usr/bin/env node
// Rollback auf eine gesicherte, zuvor veröffentlichte Version (Umbenennen, kein Neu-Upload, keine Datenänderung).
//   node deploy/rollback.mjs --ziel live --liste
//   node deploy/rollback.mjs --ziel live --release 20261130T160608Z-abcdef1
//   node deploy/rollback.mjs --ziel live --vorherige        (neueste Sicherung – nach fehlgeschlagenem Smoke-Test)
// Firebase-, Kunden-, Statistik- und Archivdaten werden dabei NICHT berührt (es werden nur App-Dateien getauscht).
import fs from 'node:fs';
import { CONFIG } from './build.mjs';
import { verbinde, grenzen, pruefe, existiert, versionVon } from './ftp.mjs';

const a = Object.fromEntries(process.argv.slice(2).map((v, i, l) => v.startsWith('--') ? [v.slice(2), l[i + 1] && !l[i + 1].startsWith('--') ? l[i + 1] : true] : null).filter(Boolean));
const ziel = a.ziel;
const g = grenzen(ziel);
const ausgabe = (k, v) => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
const zusammenfassung = t => { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, t + '\n'); };

const c = await verbinde();
try {
  const aktuell = await versionVon(c, g.live);
  const namen = (await c.list(g.releases).catch(() => [])).filter(e => e.isDirectory).map(e => e.name).sort().reverse();
  const liste = [];
  for (const n of namen) { const v = await versionVon(c, `${g.releases}/${n}`); liste.push({ ordner: n, ...(v ? { release: v.release, appVersion: v.appVersion, commit: v.commit, gebaut: v.gebaut } : {}) }); }
  const tab = ['| Sicherung | App-Version | Commit | gebaut |', '|---|---|---|---|', ...liste.map(x => `| \`${x.ordner}\` | ${x.appVersion || '?'} | ${(x.commit || '').slice(0, 7)} | ${x.gebaut || ''} |`)].join('\n');
  console.log(`Aktuell ${g.live}: ${aktuell ? `${aktuell.release} (App ${aktuell.appVersion}, ${String(aktuell.commit).slice(0, 7)})` : '— (leer)'}`);
  console.log(tab);
  zusammenfassung(`### ${CONFIG.app} ${ziel}: aktuell \`${aktuell ? aktuell.release : '—'}\`\n\nVerfügbare Sicherungen:\n\n${tab}\n`);
  if (a.liste) process.exit(0);

  const wahl = a.vorherige ? namen[0] : a.release;
  if (!wahl) throw new Error('Keine Sicherung angegeben bzw. vorhanden (--release <Ordner> oder --vorherige)');
  if (!namen.includes(wahl)) throw new Error(`Sicherung "${wahl}" gibt es nicht. Verfügbar: ${namen.join(', ') || '—'}`);
  const quelle = `${g.releases}/${wahl}`;
  const ver = await versionVon(c, quelle);
  if (!ver || ver.app !== CONFIG.app || ver.umgebung !== ziel) throw new Error(`Sicherung ${wahl} ist keine ${CONFIG.app}/${ziel}-Version`);

  let parken = '';
  if (await existiert(c, '/', g.live.slice(1))) {
    parken = `${g.releases}/${(aktuell && aktuell.release) || 'unbekannt'}-ersetzt${Date.now()}`;
    pruefe(g, g.live, 'rename'); pruefe(g, parken, 'rename');
    await c.rename(g.live, parken);
  }
  try {
    pruefe(g, quelle, 'rename');
    await c.rename(quelle, g.live);
  } catch (e) {
    if (parken) await c.rename(parken, g.live);
    throw new Error('Rollback fehlgeschlagen, vorheriger Stand wiederhergestellt: ' + e.message);
  }
  console.log(`Rollback: ${g.live} → ${ver.release} (App ${ver.appVersion}). Ersetzter Stand gesichert als ${parken || '—'}`);
  zusammenfassung(`**Rollback ausgeführt:** ${g.live} → \`${ver.release}\` (App ${ver.appVersion}, Commit ${String(ver.commit).slice(0, 7)})`);
  ausgabe('release', ver.release); ausgabe('commit', ver.commit || '');
} finally {
  c.close();
}
