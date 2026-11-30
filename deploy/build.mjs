#!/usr/bin/env node
// Baut ein veröffentlichungsfertiges Verzeichnis für ps.hetec-gmbh.de (Live oder Beta).
//   node deploy/build.mjs --ziel beta [--out dist/beta] [--sha <commit>] [--ref <branch>]
// Nur die Dateien aus deploy/config.json → "files" werden übernommen (keine .git, Doku, Tests, Skripte, Debug-Dateien).
// Die Quelldateien im Repository bleiben unverändert (GitHub Pages läuft unverändert weiter).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HIER = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HIER, '..');
export const CONFIG = JSON.parse(fs.readFileSync(path.join(HIER, 'config.json'), 'utf8'));

// Sammlungen, in die die Beta NICHT schreibt (Statistik, Werkzeug-Nutzung, Archiv-Index/-Status, Kundendaten, Limits)
export const BETA_GESPERRTE_SAMMLUNGEN = ['analytics', 'tool_usage', 'pdf_index', 'pdf_index_backup', 'archiv_jobs', 'saved_offers', 'skip_limits'];

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  return o;
}

/** Genau eine Ersetzung – sonst Abbruch (schützt vor stillen Fehlbuilds nach Code-Änderungen). */
export function ersetzeEinmal(text, suche, neu, was) {
  const n = text.split(suche).length - 1;
  if (n !== 1) throw new Error(`Build: "${was}" wurde ${n}× gefunden (erwartet genau 1×). Muster: ${suche}`);
  return text.replace(suche, () => neu);
}

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');

export function baue({ ziel, out, sha = '', ref = '', runId = '', jetzt = new Date() }) {
  const Z = CONFIG.ziele[ziel];
  if (!Z) throw new Error(`Unbekanntes Ziel "${ziel}" (erlaubt: ${Object.keys(CONFIG.ziele).join(', ')})`);
  const basisPfad = '/' + Z.verzeichnis + '/';
  const quelle = name => {
    const p = path.join(REPO, name);
    if (!fs.existsSync(p)) throw new Error(`Build: Pflichtdatei fehlt: ${name}`);
    return fs.readFileSync(p);
  };
  for (const f of CONFIG.files) if (f.includes('/') || f.startsWith('.')) throw new Error(`Build: unzulässiger Dateiname in config.files: ${f}`);

  let html = quelle('index.html').toString('utf8');
  const appVersion = (html.match(/window\.APP_VERSION\s*=\s*'([^']+)'/) || [])[1];
  if (!appVersion) throw new Error('Build: window.APP_VERSION nicht gefunden');
  const sha7 = String(sha || 'lokal').slice(0, 7);
  const stempel = jetzt.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const releaseId = `${stempel}-${sha7}`;

  const gesperrteUrls = [];
  if (Z.sperreArchiv) {
    const m = html.match(/const PA_UPLOAD_URL = '[^']*?\/workflows\/([0-9a-f]{32})\//);
    if (!m) throw new Error('Build: Archiv-Flow (PA_UPLOAD_URL) nicht gefunden – Beta-Archivsperre nicht möglich');
    gesperrteUrls.push('/workflows/' + m[1] + '/');
  }
  const deploy = {
    app: CONFIG.app, umgebung: ziel, namensraum: Z.namensraum, basisPfad, appVersion, release: releaseId,
    commit: sha || '', sperreStatistik: !!Z.sperreStatistik, sperreArchiv: !!Z.sperreArchiv,
    gesperrteSammlungen: Z.sperreStatistik ? BETA_GESPERRTE_SAMMLUNGEN : [], gesperrteUrls
  };
  const guard = fs.readFileSync(path.join(HIER, 'inject', 'runtime-guard.js'), 'utf8')
    .replace('__PS_DEPLOY_JSON__', () => JSON.stringify(deploy));
  if (!/^<!DOCTYPE html>\s*<html[^>]*>\s*<head>/i.test(html)) throw new Error('Build: Dokumentanfang (<!DOCTYPE html><html><head>) unerwartet');
  html = html.replace(/<head>/i, () => `<head>\n<meta name="ps-release" content="${CONFIG.app} ${ziel} ${appVersion} ${releaseId}">\n<script>\n${guard}</script>`);

  if (Z.sperreStatistik) {
    const fsg = fs.readFileSync(path.join(HIER, 'inject', 'firestore-guard.js'), 'utf8');
    const tag = '<script src="https://www.gstatic.com/firebasejs/10.12.5/firebase-auth-compat.js"></script>';
    html = ersetzeEinmal(html, tag, `${tag}\n<script>\n${fsg}</script>`, 'firebase-auth-compat Skript');
  }
  // Cache-Namen pro Umgebung (Cache Storage ist pro Domain gemeinsam)
  const cachePrefix = `pencil-tcr-${Z.namensraum}-`;
  html = ersetzeEinmal(html, "var __PS_CACHE_PREFIX = 'pencil-tcr-';", `var __PS_CACHE_PREFIX = '${cachePrefix}';`, 'Cache-Präfix in index.html');

  let sw = quelle('sw.js').toString('utf8');
  sw = sw.replace(/const CACHE = "pencil-tcr-(v\d+)";/, (m0, v) => `const CACHE = "${cachePrefix}${v}";`);
  if (!sw.includes(`const CACHE = "${cachePrefix}`)) throw new Error('Build: Cache-Name in sw.js nicht gefunden');
  sw = ersetzeEinmal(sw, 'k.startsWith("pencil-tcr-")', `k.startsWith("${cachePrefix}")`, 'Cache-Aufräumen in sw.js');
  sw = `// ${CONFIG.app} ${ziel} ${releaseId}\n` + sw;

  const man = JSON.parse(quelle('manifest.webmanifest').toString('utf8'));
  Object.assign(man, { id: basisPfad, start_url: './', scope: './', name: Z.appName, short_name: Z.kurzName });

  const version = {
    app: CONFIG.app, umgebung: ziel, appVersion, release: releaseId, commit: sha || '', ref: ref || '', run: runId || '',
    gebaut: jetzt.toISOString(), url: Z.url, sperreStatistik: !!Z.sperreStatistik, sperreArchiv: !!Z.sperreArchiv, dateien: {}
  };
  const ausgabe = new Map();
  for (const f of CONFIG.files) {
    let b;
    if (f === 'index.html') b = Buffer.from(html, 'utf8');
    else if (f === 'sw.js') b = Buffer.from(sw, 'utf8');
    else if (f === 'manifest.webmanifest') b = Buffer.from(JSON.stringify(man, null, 2) + '\n', 'utf8');
    else b = quelle(f);
    ausgabe.set(f, b);
    version.dateien[f] = { bytes: b.length, sha256: sha256(b) };
  }
  ausgabe.set('version.json', Buffer.from(JSON.stringify(version, null, 2) + '\n', 'utf8'));
  const ht = fs.readFileSync(path.join(HIER, 'htaccess-app.txt'), 'utf8')
    .replaceAll('__ZIEL__', ziel).replaceAll('__RELEASE__', releaseId).replaceAll('__BASIS__', basisPfad);
  ausgabe.set('.htaccess', Buffer.from(ht, 'utf8'));

  if (out) {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    for (const [f, b] of ausgabe) fs.writeFileSync(path.join(out, f), b);
  }
  return { releaseId, appVersion, deploy, version, dateien: [...ausgabe.keys()], ausgabe };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = args(process.argv.slice(2));
  const ziel = a.ziel || 'beta';
  const out = path.resolve(a.out || path.join(REPO, 'dist', ziel));
  const r = baue({ ziel, out, sha: a.sha || process.env.GITHUB_SHA || '', ref: a.ref || process.env.GITHUB_REF_NAME || '', runId: process.env.GITHUB_RUN_ID || '' });
  console.log(JSON.stringify({ ziel, out, release: r.releaseId, appVersion: r.appVersion, dateien: r.dateien.length }));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `release=${r.releaseId}\nappVersion=${r.appVersion}\nout=${out}\n`);
}
