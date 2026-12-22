# Pencil Selling Telekom – Hosting auf dem HeTec-Webserver (ps.hetec-gmbh.de)

Stand: 30.11.2026 · Pilot für den späteren Umzug von Pencil Selling o2

| Umgebung | Adresse | Branch | Veröffentlichung |
|---|---|---|---|
| **Live** | https://ps.hetec-gmbh.de/telekom/ | `main` | automatisch nach Merge – **erst nach der ersten manuellen Live-Freigabe** |
| **Beta** | https://ps.hetec-gmbh.de/telekom-beta/ | `beta` | automatisch bei jedem Push auf `beta` |
| GitHub Pages (bisher) | https://hetec-it.github.io/PS-Dashboard-Telekom/ | `main` | unverändert, bleibt online |

FileZilla wird im regulären Betrieb nicht mehr gebraucht. Arbeitsweise mit Claude.ai bleibt gleich:
Patch → `beta` (testen unter /telekom-beta/) → Freigabe → Merge nach `main` → GitHub Actions veröffentlicht Live.

---

## 1. Hosting-Struktur auf dem Server

FTP-Stammverzeichnis des Zugangs `diego@ps.hetec-gmbh.de` = Webverzeichnis von `https://ps.hetec-gmbh.de/` (per Testdatei verifiziert).

```
/                         ← Webverzeichnis ps.hetec-gmbh.de
├── cgi-bin/              ← DomainFactory, wird nie angefasst
├── .ftpquota             ← DomainFactory, wird nie angefasst
├── telekom/              ← LIVE (nur App-Dateien + version.json + .htaccess)
├── telekom-beta/         ← BETA
└── _deploy/              ← NICHT öffentlich (.htaccess „Require all denied“)
    └── telekom/
        ├── live/releases/<release>/   ← die letzten 5 Live-Versionen (Rollback)
        └── beta/releases/<release>/
```

Veröffentlicht werden **nur** die Dateien aus `deploy/config.json → files` (index.html, sw.js, Manifest, Icons,
archive-queue.js, ps-stats.js, Preis-JSONs) plus `version.json` und `.htaccess`. Keine `.git`, Doku, Tests, Skripte,
Debug-Dateien, Firestore-Regeln oder Zugangsdaten.

### Atomares Umschalten
DomainFactory unterstützt kein Symlink-Umschalten per FTP. Stattdessen:
1. Kompletter Upload in `/_deploy/telekom/<ziel>/staging-<release>` (nicht öffentlich) und Größenprüfung.
2. Umbenennen `telekom/` → `_deploy/…/releases/<alte-release>` und sofort `staging-…` → `telekom/`.

Zwischen den beiden Umbenennungen liegen Millisekunden (kurzzeitig 404 möglich, nie ein Mischstand alter/neuer Dateien).
Schlägt das zweite Umbenennen fehl, wird der alte Stand sofort zurückbenannt. Alle Schreib-/Lösch-/Umbenenn-Operationen
sind im Code auf `telekom/`, `telekom-beta/` und `_deploy/telekom/` begrenzt (`deploy/ftp.mjs → grenzen`). Liegt im
Zielordner fremder Inhalt ohne passende `version.json`, bricht das Deployment ab.

## 2. GitHub-Einstellungen

### Secrets (Repository → Settings → Secrets and variables → Actions)
| Secret | Inhalt |
|---|---|
| `FTP_SERVER` | `ps.hetec-gmbh.de` |
| `FTP_USERNAME` | `diego@ps.hetec-gmbh.de` |
| `FTP_PASSWORD` | FTP-Passwort |

Sind gesetzt (verifiziert: Verbindung erfolgreich). Werte werden nie ausgegeben; GitHub maskiert sie in Logs.

### FTPS / Zertifikat
Nur explizites FTPS (TLS ≥ 1.2, Steuer- und Datenverbindung verschlüsselt), **Zertifikatsprüfung immer aktiv**, kein
unverschlüsselter Rückfall. Das FTP-Zertifikat von DomainFactory lautet auf `*.prod.sxb1.secureserver.net`
(GoDaddy, gültig bis 02.05.2027) – geprüft wird deshalb gegen diesen Namen (`deploy/config.json → ftpZertifikatName`).
Ändert der Hoster das Zertifikat, schlägt die Verbindung fehl → neuen Namen in `config.json` eintragen oder
Repository-Variable `FTP_TLS_SERVERNAME` setzen (Settings → Variables). Der Name steht im Log der Host-Prüfung.

### Optional (empfohlen): Umgebungsschutz
Settings → Environments → `telekom-live` → *Required reviewers*: Diego. Dann muss jede Live-Veröffentlichung
zusätzlich in GitHub bestätigt werden. Ohne diese Einstellung gilt: erste Live-Freigabe manuell, danach automatisch.

## 3. Workflows (Actions)

| Workflow | Auslöser | Zweck |
|---|---|---|
| **HeTec Deploy** | Push `beta`/`main`, Preis-Bots, manuell | Tests → Build → FTPS → Umschalten → Smoke-Test (→ autom. Rollback) |
| **HeTec Tests** | von Deploy, Pull Requests | Unit, Build/Isolation, lokaler FTPS-Server, Browser-E2E (Tablets) |
| **HeTec Rollback** | manuell | gesicherte Version wiederherstellen |
| **HeTec Host-Prüfung** | manuell, Änderungen an deploy/ftp | FTPS, Webverzeichnis, HTTPS, .htaccess mit Testdatei |
| **HeTec Überwachung** | alle 30 Min. (+ täglich 06:17 im Browser) | Erreichbarkeit, Statuscodes, Manifest, SW, Version |

Externe Actions sind auf Commit-SHAs gepinnt (nur offizielle `actions/*`). Die FTPS-Übertragung nutzt **keine**
Dritt-Action, sondern `basic-ftp` (npm, gepinnt per package-lock, 0 bekannte Schwachstellen).
Parallele Deployments desselben Ziels sind ausgeschlossen (`concurrency`, auch mit Rollback).

## 4. Beta-Veröffentlichung
Push auf `beta` → Tests → Veröffentlichung unter `/telekom-beta/` → Smoke-Test. Live bleibt unberührt.

**Beta schreibt keine produktiven Daten** (gleiches Firebase-Projekt für Login/Benutzer):
- Firestore-Schreibzugriffe auf `analytics`, `tool_usage`, `pdf_index`, `pdf_index_backup`, `archiv_jobs`,
  `saved_offers`, `skip_limits` werden unterdrückt (Lesen funktioniert) → keine Statistik-Verfälschung, keine
  Kundendaten aus Tests.
- Der Archiv-Upload-Flow wird blockiert (keine Test-PDFs im produktiven SharePoint). Archivierungen landen in der Beta
  im lokalen „Archiv-Ausgang“ mit Fehlermeldung – das ist gewollt.
- Unten in der Mitte steht „BETA 57.x · Statistik/Archiv gesperrt“ (blockiert keine Eingaben).
- Schalter: `deploy/config.json → ziele.beta.sperreStatistik / sperreArchiv`.

## 5. Live-Veröffentlichung

### Erste Freigabe (einmalig, durch Diego)
1. Pull Request `beta` → `main` prüfen und mergen (GitHub Pages bekommt dabei nur die App-Änderungen dieses Standes).
   Der Push auf `main` startet „HeTec Deploy“, Live wird aber noch **übersprungen** (Hinweis im Lauf).
2. Actions → **HeTec Deploy** → *Run workflow* → Ziel `live`, Feld `freigabe` = `LIVE` → Start.
3. Nach erfolgreichem Lauf entsteht das Tag `telekom-live-<release>`. Ab jetzt ist Live-Autodeploy aktiv.

### Danach
Jeder Merge nach `main` (bzw. jeder Push von Claude auf `main` nach Freigabe) → Tests → Live-Deployment.
Die Preis-Bots (Pixel, Netflix, Disney+, Kabel, TV) aktualisieren Live automatisch, aber nur wenn sich Dateien
tatsächlich geändert haben. **Not-Aus:** `deploy/config.json → "liveAutoDeploy": false`.

Kein Deployment bei fehlgeschlagenen Tests. Jede Version ist zuordenbar über:
`https://ps.hetec-gmbh.de/telekom/version.json` (App-Version, Release, Commit, Zeitpunkt, Umgebung, Prüfsummen),
Kopfzeile `X-PS-Release`, `<meta name="ps-release">`, Build-Artefakt (90 Tage), Tag `telekom-live-*`,
Zusammenfassung im Actions-Lauf.

## 6. Rollback
- **Automatisch:** Schlägt der Smoke-Test nach dem Umschalten fehl, wird die vorherige Version sofort wiederhergestellt.
- **Manuell (Sekunden):** Actions → **HeTec Rollback** → Ziel wählen, `sicherung` leer lassen → Lauf listet alle
  Sicherungen. Erneut starten mit `sicherung` = Ordnername (oder `vorherige`), bei Live `freigabe` = `ROLLBACK`.
- **Beliebiger älterer Commit:** Actions → **HeTec Deploy** → Ziel, `ref` = Commit-SHA, (Live: `LIVE`).

Ein Rollback tauscht nur App-Dateien. Firebase, Statistik, Archiv (SharePoint) und Kundendaten bleiben unverändert.

## 7. PWA, Updates, Trennung Live/Beta
- Manifest je Umgebung mit eigener `id` (`/telekom/` bzw. `/telekom-beta/`), `scope`/`start_url` = `./`, eigener Name.
- Service Worker liegt im jeweiligen Ordner → Scope `/telekom/` bzw. `/telekom-beta/` (überschneiden sich nicht).
- Gleiche Domain ⇒ LocalStorage, SessionStorage, IndexedDB und Cache Storage wären gemeinsam. Deshalb fügt der Build
  ganz oben in `index.html` eine Namensraum-Trennung ein (`tk-live:` / `tk-beta:`) – für alle Schlüssel,
  Datenbanken (inkl. Firebase-Anmeldung), Cache-Namen (`pencil-tcr-tk-live-…`) und die Service-Worker-Liste.
  Beta-Abmeldung meldet Live nicht ab. (Getestet in `tests/e2e/hosting.e2e.mjs`.)
- Updates: HTML/JS werden immer beim Server nachgefragt (`Cache-Control: no-cache`, SW network-first). Ein Update
  löst **keinen** erzwungenen Neustart aus – eine laufende Beratung wird nicht unterbrochen; die neue Version greift
  beim nächsten Start bzw. über den Update-Knopf im Header.
- Apple: wie bisher ohne Manifest/Service Worker (personalisierte Home-Bildschirm-Verknüpfung mit `?agent=…`).

## 8. Tablet-Umstellung (GitHub Pages → ps.hetec-gmbh.de)
Neue Domain = neuer Browser-Ursprung. Lokale Daten werden **nicht** übernommen:

| Daten | Wo | Nach Umstellung |
|---|---|---|
| Anmeldung | Firebase (lokal gespeicherte Sitzung) | einmal neu anmelden |
| Mitarbeiter-/Shop-Zuordnung, freigegebene Shops | Firestore `users` + lokal | kommt nach Anmeldung wieder |
| Statistik | Firestore `analytics` (zentral) | vollständig vorhanden |
| Archiv, Kundensuche | SharePoint + Firestore `pdf_index` (zentral) | vollständig vorhanden |
| **Offener Archiv-Ausgang / geparkte Abschlüsse** | nur lokal (IndexedDB) | **vorher auf der alten Adresse abschließen** |
| Statistik-Warteschlange (offline gezählt) | nur lokal | alte Adresse einmal online öffnen |
| Lokal gespeicherte Angebote | IndexedDB | bleiben unter der alten Adresse abrufbar |
| Pausierte Beratung (5 Min.) | lokal | nicht relevant |

**Ablauf je Tablet** (keine Export-/Import-Funktion nötig, keine Übertragung von Kundendaten):
1. Alte App öffnen (online), in *Meine Statistik → Archiv* prüfen: keine offenen/fehlgeschlagenen Vorgänge.
2. Personalisierten Link notieren (Parameter `?agent=…&shop=…`); neuen Link bilden:
   `https://ps.hetec-gmbh.de/telekom/?<gleiche Parameter>`.
3. Neue Adresse öffnen, anmelden, prüfen (Shop, Statistik, Kundensuche).
4. Samsung: über Chrome-Menü „App installieren“; iPad: Teilen → „Zum Home-Bildschirm“ (aus der personalisierten URL).
5. Altes Symbol entfernen. Die alte Adresse bleibt online (Rückfall/Altbestand).

Doppelzählungen entstehen nicht: Jede Beratung hat eine eindeutige Zähl-ID und existiert nur in einem Ursprung;
Archivierungen haben eindeutige `archiveId`s.

## 9. Einstellungen außerhalb von GitHub
1. **BLOCKER – DomainFactory: SSL für `ps.hetec-gmbh.de` aktivieren.** Aktuell liefert der Server ein
   **selbstsigniertes** Zertifikat (CN ps.hetec-gmbh.de, ausgestellt am 26.11.2026). Tablets zeigen eine
   Warnung, Service Worker/PWA-Installation funktionieren nicht, das Deployment veröffentlicht deshalb nicht.
   Kundenmenü → Domains/SSL → für die Subdomain `ps.hetec-gmbh.de` (und `www.ps…`, falls angeboten)
   ein Zertifikat (Let's Encrypt, kostenfrei) aktivieren. Danach: Actions → *HeTec Host-Prüfung* starten,
   anschließend *HeTec Deploy* (Ziel beta) neu starten oder einen Push auf `beta` machen.
2. **Google Cloud Console (Projekt pencil-selling-telekom) → APIs & Dienste → Anmeldedaten → Browser-API-Schlüssel:**
   Falls HTTP-Referrer-Beschränkungen gesetzt sind, `https://ps.hetec-gmbh.de/*` ergänzen (sonst schlägt die
   Anmeldung auf der neuen Domain fehl). Firebase Auth „Autorisierte Domains“ ist für E-Mail/Passwort nicht nötig,
   kann aber vorsorglich um `ps.hetec-gmbh.de` ergänzt werden (Firebase Console → Authentication → Settings).
3. **Power Automate:** keine Änderung nötig. Archiv-Upload läuft `no-cors`, der Flow „PDF Archiv API V3 Telekom“
   antwortet mit `Access-Control-Allow-Origin: *` – beides funktioniert von jeder Domain.
4. **DSGVO:** Auftragsverarbeitungsvertrag (AVV) mit DomainFactory prüfen/abschließen; Zugriffsprotokolle des
   Webhostings (IP-Adressen) in die Datenschutzhinweise aufnehmen.

## 10. Fehlerbehebung
| Meldung | Ursache / Lösung |
|---|---|
| `HTTPS für … ist nicht gültig` | SSL in DomainFactory aktivieren/erneuern (Abschnitt 9.1) |
| `ERR_TLS_CERT_ALTNAME_INVALID` (FTP) | Hoster-Zertifikat geändert → Name aus Fehlermeldung in `config.json → ftpZertifikatName` |
| `GitHub-Secret(s) fehlen` | Secrets prüfen (Abschnitt 2) |
| `… enthält aber keine telekom/…-Version` | Fremde Dateien im Zielordner – per FileZilla prüfen; nichts wurde verändert |
| `Build: "…" wurde 0× gefunden` | Code-Stelle in index.html/sw.js geändert, die der Build anpasst → `deploy/build.mjs` anpassen |
| Smoke-Test rot | Automatischer Rollback ist gelaufen; Details in der Lauf-Zusammenfassung |
| Issue „Überwachung: … gestört“ | Seite/Datei nicht erreichbar; Lauf-Link im Issue; ggf. HeTec Rollback |
| Live-Push wird „übersprungen“ | Erste Live-Freigabe fehlt (Abschnitt 5) oder `liveAutoDeploy: false` |

Lokal testen: `npm ci --prefix deploy && ln -s deploy/node_modules node_modules && node --test tests/*.test.mjs`
(Browser-Tests: `PS_BRAND=telekom node --test tests/e2e/*.e2e.mjs`, FTPS-Test braucht `pip install pyftpdlib pyopenssl`).

## 11. Übertragung auf Pencil Selling o2 (HeTec-IT/PS-Dashboard)
1. `deploy/`, `tests/hosting-build.test.mjs`, `tests/deploy-ftp.test.mjs`, `tests/ftp/`, `tests/e2e/hosting.e2e.mjs`,
   `tests/e2e/firestore-guard-echt.e2e.mjs` und die fünf `hetec-*.yml` kopieren.
2. `deploy/config.json`: `"app": "o2"`, Verzeichnisse `o2` / `o2-beta`, Namensräume z. B. `o2-live` / `o2-beta`
   (dürfen mit `tk-…` kein Präfix teilen), `files`-Liste prüfen (z. B. `index-neu.html`/`rollout.json`, falls benötigt).
3. `build.mjs`: Cache-Präfix `pencil-o2-` statt `pencil-tcr-`, Workflow-Namen der o2-Preis-Bots in `hetec-deploy.yml`,
   Brand `o2` in den Tests (`BRANDS.o2` ist im Harness vorhanden), Tag-Präfix `o2-live-`.
4. Gleiche Secrets im o2-Repository anlegen. Server-Struktur `_deploy/o2/…` ist bereits vorgesehen; beide Apps
   bleiben durch Verzeichnisgrenzen, Namensräume und getrennte Cache-Namen sauber getrennt.
