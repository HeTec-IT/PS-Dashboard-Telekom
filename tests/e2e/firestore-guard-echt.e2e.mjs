// Beta-Schreibschutz gegen das ECHTE Firebase-Compat-SDK 10.12.5 (gleiche Version wie index.html, aus npm "firebase@10.12.5").
// Kein Netzwerk: alle Google-Anfragen werden abgebrochen; es wird nichts in ein echtes Projekt geschrieben.
//   npm i --no-save firebase@10.12.5 playwright && node --test tests/e2e/firestore-guard-echt.e2e.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './harness.mjs';
import { BETA_GESPERRTE_SAMMLUNGEN } from '../../deploy/build.mjs';

const NM = process.env.PS_NODE_MODULES || path.join(process.cwd(), 'node_modules');
const GUARD = fs.readFileSync(new URL('../../deploy/inject/firestore-guard.js', import.meta.url), 'utf8');
let browser;
before(async () => { browser = await launch(); });
after(async () => { if (browser) await browser.close(); });

test('Firestore-Guard mit echtem Compat-SDK', { timeout: 120000 }, async () => {
  const fb = n => fs.readFileSync(path.join(NM, 'firebase', n));
  const ctx = await browser.newContext();
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u === 'http://ps.test/') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>t</title>' +
      `<script>window.__PS_DEPLOY=${JSON.stringify({ umgebung: 'beta', sperreStatistik: true, gesperrteSammlungen: BETA_GESPERRTE_SAMMLUNGEN })};</script>` +
      '<script src="/app.js"></script><script src="/fs.js"></script><script src="/auth.js"></script>' +
      `<script>${GUARD}</script>` });
    if (u.endsWith('/app.js')) return r.fulfill({ contentType: 'text/javascript', body: fb('firebase-app-compat.js') });
    if (u.endsWith('/fs.js')) return r.fulfill({ contentType: 'text/javascript', body: fb('firebase-firestore-compat.js') });
    if (u.endsWith('/auth.js')) return r.fulfill({ contentType: 'text/javascript', body: fb('firebase-auth-compat.js') });
    return r.abort();
  });
  const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(String(e)));
  await pg.goto('http://ps.test/');
  const r = await pg.evaluate(async () => {
    const zeit = (p, ms) => Promise.race([p.then(() => 'erledigt', e => 'fehler:' + e.code), new Promise(x => setTimeout(() => x('offen'), ms))]);
    const app = firebase.initializeApp({ apiKey: 'demo', projectId: 'demo-guard', appId: '1:1:web:1' }, 'stats');
    const db = firebase.firestore(app);
    const out = { schutz: window.__PS_DEPLOY.firestoreSchutz, fehler: window.__PS_DEPLOY.fehler || '' };
    out.gleicheInstanz = firebase.firestore(app) === db;
    out.fieldValue = typeof firebase.firestore.FieldValue.serverTimestamp === 'function' && !!firebase.firestore.FieldValue.serverTimestamp();
    const ref = db.collection('analytics').doc('ps2-test');
    out.istDocRef = ref instanceof firebase.firestore.DocumentReference;
    out.pfad = ref.path;
    out.set = await zeit(ref.set({ a: 1 }, { merge: true }), 1500);
    out.update = await zeit(ref.update({ a: 2 }), 1500);
    out.add = await zeit(db.collection('tool_usage').add({ x: 1 }), 1500);
    out.sub = await zeit(db.collection('pdf_index').doc('a').collection('h').doc('b').set({}), 1500);
    out.query = typeof db.collection('analytics').where('userUid', '==', 'u').limit(5).get === 'function';
    // nicht gesperrte Sammlung → echtes SDK (ohne Netz bleibt der Schreibvorgang offen)
    out.users = await zeit(db.collection('users').doc('u1').set({ n: 1 }, { merge: true }), 1500);
    const b = db.batch();
    b.set(db.collection('analytics').doc('b1'), { a: 1 });
    b.set(db.collection('users').doc('u2'), { a: 1 });
    b.update(db.doc('skip_limits/x'), { a: 1 });
    out.batchOk = typeof b.commit === 'function';
    out.unterdrueckt = window.__PS_DEPLOY.unterdrueckt;
    return out;
  });
  assert.equal(r.schutz, true, r.fehler);
  assert.equal(r.gleicheInstanz, true);
  assert.equal(r.fieldValue, true);
  assert.equal(r.istDocRef, true);
  assert.equal(r.pfad, 'analytics/ps2-test');
  assert.equal(r.set, 'erledigt'); assert.equal(r.update, 'erledigt'); assert.equal(r.add, 'erledigt'); assert.equal(r.sub, 'erledigt');
  assert.equal(r.query, true);
  assert.equal(r.users, 'offen', 'nicht gesperrte Sammlung geht an das echte SDK');
  assert.equal(r.batchOk, true);
  assert.ok(r.unterdrueckt >= 6, 'unterdrückte Schreibzugriffe: ' + r.unterdrueckt);
  assert.deepEqual(errs, []);
  await ctx.close();
});
