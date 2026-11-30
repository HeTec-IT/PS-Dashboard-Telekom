// FTPS-Hilfen (explizites TLS, Zertifikatsprüfung immer aktiv, keine unverschlüsselte Rückfallebene).
// Zugangsdaten kommen ausschließlich aus Umgebungsvariablen (GitHub Actions Secrets) und werden nie ausgegeben.
import { Client } from 'basic-ftp';
import tls from 'node:tls';
import net from 'node:net';
import { Readable, Writable } from 'node:stream';
import { CONFIG } from './build.mjs';

export function zugang() {
  const host = (process.env.FTP_SERVER || '').trim();
  const user = (process.env.FTP_USERNAME || '').trim();
  const password = process.env.FTP_PASSWORD || '';
  const fehlt = [!host && 'FTP_SERVER', !user && 'FTP_USERNAME', !password && 'FTP_PASSWORD'].filter(Boolean);
  if (fehlt.length) throw new Error(`GitHub-Secret(s) fehlen oder sind leer: ${fehlt.join(', ')} (Repository → Settings → Secrets and variables → Actions)`);
  // Das FTPS-Zertifikat von DomainFactory ist auf den Servernamen des Hosters ausgestellt (nicht auf ps.hetec-gmbh.de).
  // Die Prüfung bleibt VOLLSTÄNDIG aktiv (Zertifikatskette + Name); geprüft wird gegen den in deploy/config.json
  // hinterlegten Zertifikatsnamen des Hosters ("ftpZertifikatName"), überschreibbar per Repository-Variable FTP_TLS_SERVERNAME.
  const zertName = (process.env.FTP_TLS_SERVERNAME || '').trim() || CONFIG.ftpZertifikatName || host;
  const port = Number(process.env.FTP_PORT || 21); // nur für lokale Tests abweichend
  return { host, user, password, zertName, port };
}

export async function verbinde(z = zugang()) {
  const c = new Client(120000);
  c.ftp.verbose = false;
  await c.access({
    host: z.host, port: z.port, user: z.user, password: z.password,
    secure: true, // explizites FTPS (AUTH TLS) für Steuer- UND Datenverbindung (PROT P)
    secureOptions: {
      rejectUnauthorized: true, minVersion: 'TLSv1.2',
      ...(net.isIP(z.host) ? {} : { servername: z.host }),
      checkServerIdentity: (_h, cert) => tls.checkServerIdentity(z.zertName, cert)
    }
  });
  if (!c.ftp.socket || !c.ftp.socket.encrypted) { c.close(); throw new Error('Verbindung ist nicht verschlüsselt – Abbruch'); }
  // Alle Pfade sind absolut ab dem FTP-Stammverzeichnis des Subdomain-Zugangs (= Webverzeichnis von ps.hetec-gmbh.de).
  const pwd = await c.pwd();
  if (pwd !== '/') { c.close(); throw new Error(`Unerwartetes FTP-Startverzeichnis "${pwd}" (erwartet "/") – Abbruch, um keine falschen Pfade zu beschreiben`); }
  return c;
}

export function tlsInfo(c) {
  const s = c.ftp.socket;
  const cert = s.getPeerCertificate ? s.getPeerCertificate() : {};
  return {
    protokoll: s.getProtocol ? s.getProtocol() : '', chiffre: (s.getCipher && s.getCipher() || {}).name || '',
    autorisiert: s.authorized === true, zertifikat: cert && cert.subject ? {
      cn: cert.subject.CN, san: cert.subjectaltname || '', aussteller: cert.issuer && (cert.issuer.O || cert.issuer.CN), gueltigBis: cert.valid_to
    } : null
  };
}

// ── Verzeichnisgrenzen: Schreib-/Lösch-/Umbenenn-Operationen nur in ausdrücklich erlaubten Pfaden ─────────
export function grenzen(ziel) {
  const Z = CONFIG.ziele[ziel];
  if (!Z) throw new Error('Unbekanntes Ziel ' + ziel);
  if (!/^[a-z0-9-]+$/.test(Z.verzeichnis) || !/^[a-z0-9-]+$/.test(CONFIG.app)) throw new Error('Unzulässiger Verzeichnisname');
  const ablage = `/${CONFIG.deployRoot}/${CONFIG.app}/${ziel}`;
  return {
    live: `/${Z.verzeichnis}`, ablage, releases: `${ablage}/releases`, deployRoot: `/${CONFIG.deployRoot}`,
    erlaubt(p) {
      const n = String(p);
      if (n.includes('..') || n.includes('//')) return false;
      return n === `/${Z.verzeichnis}` || n === ablage || n.startsWith(ablage + '/') || n === `/${CONFIG.deployRoot}/${CONFIG.app}` ||
        n === `/${CONFIG.deployRoot}` || n === `/${CONFIG.deployRoot}/.htaccess`;
    }
  };
}
export function pruefe(g, p, was) { if (!g.erlaubt(p)) throw new Error(`Verzeichnisgrenze: "${was}" auf ${p} ist nicht erlaubt`); }

export async function existiert(c, dir, name) {
  try { return (await c.list(dir)).some(e => e.name === name); } catch (e) { return false; }
}
export async function liesText(c, pfad) {
  const teile = [];
  const w = new Writable({ write(ch, _e, cb) { teile.push(ch); cb(); } });
  await c.downloadTo(w, pfad);
  return Buffer.concat(teile).toString('utf8');
}
export async function schreibeText(c, pfad, text) { await c.uploadFrom(Readable.from([Buffer.from(text, 'utf8')]), pfad); }

/** Legt Verzeichnisse an (ohne in sie zu wechseln, Arbeitsverzeichnis bleibt /). */
export async function mkdirs(c, g, pfad) {
  pruefe(g, pfad, 'mkdir');
  await c.ensureDir(pfad);
  await c.cd('/');
}

/** /_deploy mit Sperr-.htaccess sicherstellen (nur anlegen, nie fremde Dateien anfassen). */
export async function sichereAblage(c, g, htaccessGesperrt) {
  await mkdirs(c, g, g.releases);
  if (!(await existiert(c, g.deployRoot, '.htaccess'))) await schreibeText(c, `${g.deployRoot}/.htaccess`, htaccessGesperrt);
}

export async function versionVon(c, dir) {
  try { return JSON.parse(await liesText(c, `${dir}/version.json`)); } catch (e) { return null; }
}
