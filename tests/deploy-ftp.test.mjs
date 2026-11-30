// Deployment gegen einen LOKALEN FTPS-Testserver (pyftpdlib, TLS erzwungen, selbstsigniertes Test-Zertifikat):
// Upload in Staging, atomares Umschalten, Sicherungen, Aufräumen, Rollback, Verzeichnisgrenzen, Zertifikatsprüfung.
//   pip install pyftpdlib pyopenssl && node --test tests/deploy-ftp.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { baue, CONFIG, REPO } from '../deploy/build.mjs';

const hatPython = spawnSync('python3', ['-c', 'import pyftpdlib, OpenSSL'], { stdio: 'ignore' }).status === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ftp-'));
const root = path.join(tmp, 'server');
const PORT = 2100 + Math.floor(Math.random() * 800);
let srv;
const cert = path.join(tmp, 'cert.pem'), key = path.join(tmp, 'key.pem');
const env = (extra = {}) => ({ ...process.env, FTP_SERVER: '127.0.0.1', FTP_PORT: String(PORT), FTP_USERNAME: 'test@ps.local', FTP_PASSWORD: 'Geheim-123', FTP_TLS_SERVERNAME: 'localhost', NODE_EXTRA_CA_CERTS: cert, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', PS_TEST_OHNE_HTTPS_VORAB: '1', ...extra });
const run = (skript, args, e = env()) => spawnSync(process.execPath, [path.join(REPO, 'deploy', skript), ...args], { env: e, encoding: 'utf8', timeout: 120000 });
let n = 0;
const build = ziel => { const out = path.join(tmp, `b${++n}-${ziel}`); const r = baue({ ziel, out, sha: `${String(n).padStart(7, '0')}deadbeef`, jetzt: new Date(Date.UTC(2026, 10, 30, 12, 0, n)) }); return { out, id: r.releaseId }; };
const ls = p => fs.existsSync(path.join(root, p)) ? fs.readdirSync(path.join(root, p)).sort() : null;
const ver = p => JSON.parse(fs.readFileSync(path.join(root, p, 'version.json'), 'utf8'));

before(async () => {
  if (!hatPython) return;
  fs.mkdirSync(path.join(root, 'cgi-bin'), { recursive: true });
  fs.writeFileSync(path.join(root, '.ftpquota'), '1 2\n');
  fs.writeFileSync(path.join(root, 'cgi-bin', 'fremd.pl'), '#!/usr/bin/perl\n');
  spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  srv = spawn('python3', [path.join(REPO, 'tests', 'ftp', 'ftps-server.py'), root, String(PORT), cert, key], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((res, rej) => { srv.stdout.on('data', d => String(d).includes('bereit') && res()); srv.on('exit', c => rej(new Error('FTP-Testserver beendet ' + c))); setTimeout(() => rej(new Error('FTP-Testserver startet nicht')), 15000); });
});
after(() => { if (srv) srv.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('FTPS-Deployment, Rollback, Grenzen', { skip: !hatPython && 'pyftpdlib nicht installiert', timeout: 300000 }, async t => {
  const L = CONFIG.ziele.live.verzeichnis, Bv = CONFIG.ziele.beta.verzeichnis, D = CONFIG.deployRoot, A = CONFIG.app;

  await t.test('Zertifikatsprüfung ist aktiv (fremdes Zertifikat → Abbruch, nichts geschrieben)', () => {
    const b = build('beta');
    const r = run('publish.mjs', ['--ziel', 'beta', '--quelle', b.out], env({ NODE_EXTRA_CA_CERTS: '' }));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /self[- ]signed|certificate|UNABLE_TO_VERIFY|DEPTH_ZERO/i);
    assert.equal(ls(Bv), null);
  });

  await t.test('falscher Zertifikatsname → Abbruch', () => {
    const b = build('beta');
    const r = run('publish.mjs', ['--ziel', 'beta', '--quelle', b.out], env({ FTP_TLS_SERVERNAME: 'ps.hetec-gmbh.de' }));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /altnames|ERR_TLS_CERT_ALTNAME_INVALID|Hostname/i);
  });

  await t.test('fehlende Secrets → klare Meldung ohne Werte', () => {
    const b = build('beta');
    const r = run('publish.mjs', ['--ziel', 'beta', '--quelle', b.out], env({ FTP_PASSWORD: '' }));
    assert.notEqual(r.status, 0); assert.match(r.stderr, /FTP_PASSWORD/); assert.ok(!r.stderr.includes('Geheim-123'));
  });

  let b1, b2;
  await t.test('Erstveröffentlichung Beta', () => {
    b1 = build('beta');
    const r = run('publish.mjs', ['--ziel', 'beta', '--quelle', b1.out]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(ls(Bv), fs.readdirSync(b1.out).sort());
    assert.equal(ver(Bv).release, b1.id);
    assert.ok(fs.existsSync(path.join(root, D, '.htaccess')), 'Ablage gesperrt');
    assert.deepEqual(ls(`${D}/${A}/beta`), ['releases'], 'kein Staging-Rest');
    assert.equal(ls(L), null, 'Live unberührt');
    assert.ok(!(r.stdout + r.stderr).includes('Geheim-123'), 'Passwort nie im Log');
  });

  await t.test('zweite Veröffentlichung: alter Stand wird Sicherung', () => {
    b2 = build('beta');
    const r = run('publish.mjs', ['--ziel', 'beta', '--quelle', b2.out]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(ver(Bv).release, b2.id);
    assert.deepEqual(ls(`${D}/${A}/beta/releases`), [b1.id]);
  });

  await t.test('Aufräumen: höchstens behalteReleases Sicherungen', () => {
    for (let i = 0; i < CONFIG.behalteReleases + 2; i++) { const b = build('beta'); assert.equal(run('publish.mjs', ['--ziel', 'beta', '--quelle', b.out]).status, 0); }
    assert.equal(ls(`${D}/${A}/beta/releases`).length, CONFIG.behalteReleases);
  });

  await t.test('Rollback --liste / --vorherige / --release', () => {
    const vorher = ls(`${D}/${A}/beta/releases`);
    const aktuell = ver(Bv).release;
    let r = run('rollback.mjs', ['--ziel', 'beta', '--liste']);
    assert.equal(r.status, 0, r.stderr); assert.ok(r.stdout.includes(vorher[0]));
    r = run('rollback.mjs', ['--ziel', 'beta', '--vorherige']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(ver(Bv).release, vorher[vorher.length - 1], 'neueste Sicherung aktiv');
    assert.ok(ls(`${D}/${A}/beta/releases`).some(x => x.startsWith(aktuell + '-ersetzt')), 'ersetzter Stand gesichert');
    r = run('rollback.mjs', ['--ziel', 'beta', '--release', vorher[0]]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(ver(Bv).release, vorher[0]);
    r = run('rollback.mjs', ['--ziel', 'beta', '--release', 'gibtsnicht']);
    assert.notEqual(r.status, 0); assert.equal(ver(Bv).release, vorher[0], 'unverändert bei Fehler');
  });

  await t.test('Live-Veröffentlichung lässt Beta, cgi-bin und .ftpquota unberührt', () => {
    const betaVorher = ver(Bv).release;
    const b = build('live');
    const r = run('publish.mjs', ['--ziel', 'live', '--quelle', b.out]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(ver(L).release, b.id); assert.equal(ver(Bv).release, betaVorher);
    assert.deepEqual(ls('cgi-bin'), ['fremd.pl']); assert.equal(fs.readFileSync(path.join(root, '.ftpquota'), 'utf8'), '1 2\n');
  });

  await t.test('fremder Inhalt im Zielordner → Abbruch, nichts verändert', () => {
    fs.rmSync(path.join(root, Bv), { recursive: true });
    fs.mkdirSync(path.join(root, Bv)); fs.writeFileSync(path.join(root, Bv, 'fremd.html'), 'x');
    const b = build('beta');
    const r = run('publish.mjs', ['--ziel', 'beta', '--quelle', b.out]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /fremde Dateien/);
    assert.deepEqual(ls(Bv), ['fremd.html']);
  });

  await t.test('ohne gültiges HTTPS wird nicht veröffentlicht', () => {
    const b = build('beta');
    const r = run('publish.mjs', ['--ziel', 'beta', '--quelle', b.out], env({ PS_TEST_OHNE_HTTPS_VORAB: '' }));
    if (r.status === 0) return; // nur falls der Testrechner ps.hetec-gmbh.de mit gültigem Zertifikat erreicht
    assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, /HTTPS/); assert.deepEqual(ls(Bv), ['fremd.html']);
  });

  await t.test('Build für falsches Ziel wird abgelehnt', () => {
    const b = build('beta');
    const r = run('publish.mjs', ['--ziel', 'live', '--quelle', b.out]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /nicht für "live"/);
  });
});
