# Umzug Pencil Selling Telekom → ps.hetec-gmbh.de – Analyse, Risiken, Sicherheit

Stand 30.11.2026. Betrieb und Abläufe: siehe [HOSTING-HETEC.md](HOSTING-HETEC.md).

## 1. Ausgangsstand
- Commit vor Beginn: `c1a9b37f15f499dd65dce45a9743d6a809609a5e` („TV-Preise aktualisiert“), App-Version 57.12, SW-Cache v38.
- Sicherung: Branch `backup/vor-hosting-umzug-20261130` (unverändert).
- GitHub Pages (`main`) bleibt während und nach dem Umzug online.

## 2. Architektur (analysiert)
| Bereich | Befund | Bedeutung für den Umzug |
|---|---|---|
| App | eine `index.html` (3,6 MB, React 18 vorkompiliert, Tailwind-CDN), `archive-queue.js`, `ps-stats.js` | alle lokalen Pfade relativ → keine Pfadänderung nötig |
| Externe Bibliotheken | jsDelivr (React, html2pdf), cdnjs (pdf-lib, pdf.js 2.16.105), gstatic (Firebase 10.12.5 compat), cdn.tailwindcss.com | unverändert nutzbar |
| PWA | `manifest.webmanifest` (relativ), `sw.js` (network-first, Cache `pencil-tcr-vNN`), Apple bewusst ohne Manifest/SW | Manifest-ID + Cache-Namen je Umgebung ergänzt (Build) |
| Anmeldung | Firebase Auth E-Mail/Passwort (Projekt `pencil-selling-telekom`), Freigabe über Admin | kein OAuth-Redirect → keine Callback-URLs; ggf. API-Key-Referrer prüfen |
| Daten zentral | Firestore: `users`, `analytics` (Statistik v5, Zähl-ID je Beratung), `pdf_index`/`pdf_index_backup` (Kundensuche), `archiv_jobs`, `saved_offers`, `skip_limits`, `tool_usage`, `news` | unverändert, kein Datenumzug |
| Daten lokal | LocalStorage (`tps_*`, `ps_tcr_*`, Statistik-Warteschlange), IndexedDB (`PencilSellingOffersTelekom`, `PencilSellingParkedTelekom`, `PencilSellingArchivQueue_telekom`, Firebase-Sitzung), SessionStorage | domaingebunden → Tablet-Umstellung (HOSTING-HETEC.md §8) |
| Power Automate | Upload-Flow (`no-cors`, Bestätigung erst nach Fund in SharePoint via V3 `exists`), Flow „PDF Archiv API V3 Telekom“ (CORS `*`) | funktioniert von jeder Domain, keine Flow-Änderung |
| Archiv-Rückmeldung | „erfolgreich“ erst nach serverseitigem Fund in SharePoint; Wiederholungen mit eindeutigen Dateinamen/`archiveId`; lokaler Ausgang bei Ausfall | in E2E (26 Fälle) für Quellstand **und** Hosting-Build grün |
| Statistik | Zählung genau einmal beim Wechsel Seite 1 → 2, idempotent (`set merge` auf Zähl-ID) | domainunabhängig; E2E (14 Fälle) grün für beide Builds |
| GitHub-Domain-Abhängigkeiten | keine feste URL der eigenen App; Links auf andere Apps (Admin-Telekom, Aktionsmappe, FwF) bleiben extern | `ADMIN_DASHBOARD_URL` zeigt auf das zur Löschung vorgesehene Repo *Pencil-Selling-Administration-Telekom* |
| Preis-Bots | committen JSON auf `main` per `GITHUB_TOKEN` (löst keine Push-Workflows aus) | Deploy hängt per `workflow_run` an den Bots |

## 3. Risiken und Maßnahmen
| Risiko | Maßnahme |
|---|---|
| Live und Beta teilen sich Storage/IndexedDB/Caches (gleiche Domain) | Namensraum `tk-live:`/`tk-beta:` vor jedem Speicherzugriff, eigene Cache-Namen, SW-Liste gefiltert (getestet) |
| Beta verfälscht Statistik / schreibt Kundendaten / archiviert Test-PDFs | Beta-Schreibsperre für 7 Sammlungen + Archiv-Flow-Sperre (mit echtem Firebase-SDK getestet) |
| Halbfertiger Upload ist live | Upload in nicht öffentliche Staging-Ablage, Umschalten per Umbenennen, Rückweg bei Fehler |
| Fehlerhafte Version | Tests vor Deployment, Smoke-Test inkl. Browser, automatischer Rollback, 5 Sicherungen |
| Fremde Dateien überschrieben | Pfadgrenzen im Code, Abbruch bei fremdem Zielordner, `cgi-bin`/`.ftpquota` nie berührt (getestet) |
| Zugangsdaten | nur GitHub-Secrets, TLS-Prüfung immer aktiv, kein FTP-Fallback, keine Ausgabe |
| Ungültiges HTTPS | Vorabprüfung bricht Veröffentlichung ab (**aktuell aktiv: Zertifikat selbstsigniert**) |
| Daten auf alten Tablets | Umstellungs-Checkliste; alte Adresse bleibt online |
| Update während Beratung | kein erzwungener Neustart (bestehende Logik v54.7 beibehalten) |

## 4. Sicherheitsbefunde
| # | Schwere | Befund | Status |
|---|---|---|---|
| S1 | **kritisch (Blocker)** | `https://ps.hetec-gmbh.de` liefert ein **selbstsigniertes** Zertifikat | offen – SSL in DomainFactory aktivieren |
| S2 | hoch | Repository ist **öffentlich**: Power-Automate-Trigger-URLs inkl. Signatur (`sig=`) und `PA_SHARED_KEY` stehen im Code und in der Git-Historie. Wer sie kennt, kann die Flows aufrufen. | offen – Empfehlung: nach Live-Umstellung Repo auf *privat* (GitHub Pages wird dann nicht mehr gebraucht), Flow-URLs neu erzeugen, im Flow das mitgesendete Firebase-ID-Token serverseitig prüfen |
| S3 | hoch | pdf.js 2.16.105: CVE-2024-4367 (Code-Ausführung über präparierte PDF-Schriften) | **behoben** in v57.13 (`isEvalSupported: false`); mittelfristig pdf.js ≥ 4.2 |
| S4 | mittel | CDN-Skripte ohne Subresource Integrity; Tailwind „Play CDN“ ist nicht für Produktion gedacht | offen – mit eigenem Hosting können Bibliotheken jetzt lokal mit festen Versionen ausgeliefert werden |
| S5 | mittel | Standort-/Rollenrechte der Kundensuche sind clientseitig nur Filter; die Durchsetzung liegt in den Firestore-Regeln (`firestore/firestore.rules`, im Emulator getestet) | prüfen, ob die produktiven Regeln dem Repo-Stand entsprechen (Firebase Console → Firestore → Regeln) |
| S6 | mittel | Übersetzungsfunktion sendet Feldtexte an `api.mymemory.translated.net` (Drittanbieter, ggf. Kundendaten) | Datenschutz prüfen / Hinweis an Mitarbeiter |
| S7 | niedrig | QR-Codes über `api.qrserver.com` (enthält Mitarbeiter-Kontakt-vCard) | lokal erzeugen (später) |
| S8 | info | Firebase-Web-Config im Frontend | normal und unkritisch, Schutz über Regeln |
| S9 | info | Hosting allein schafft keine DSGVO-Konformität | AVV mit DomainFactory, Datenschutzhinweise |

Neu umgesetzt: Sicherheits-Header (`nosniff`, `Referrer-Policy`, `X-Frame-Options`, `noindex`), HTTP→HTTPS-Umleitung,
gesperrte Deploy-Ablage, versteckte Dateien gesperrt, keine Debug-Dateien veröffentlicht (z. B. `telekom-tv-debug.txt`).

## 5. Vorbereitung Microsoft Entra ID / Ablösung Firebase (nicht Teil dieses Umzugs)
Voraussetzungen:
1. **App-Registrierung** in Entra (Tenant hetec-gmbh.de, „nur Konten dieses Verzeichnisses“), Plattform *Single-Page-App*,
   Umleitungs-URIs `https://ps.hetec-gmbh.de/telekom/` und `https://ps.hetec-gmbh.de/telekom-beta/` (später o2).
   Erst nach gültigem HTTPS möglich.
2. **App-Rollen** (z. B. `Admin`, `Verkaeufer`) und **Gruppen je Standort** (z. B. `PS-Telekom-Crailsheim`);
   Token-Konfiguration: Gruppen- bzw. Rollen-Claims.
3. Frontend: MSAL.js (`@azure/msal-browser`) statt Firebase Auth; Benutzerprofil aus Entra (Name, E-Mail `x.nachname@hetec-gmbh.de`).
4. **Serverseitige Prüfung bleibt Pflicht.** Statisches Hosting kann keine Rechte durchsetzen. Ersatz für Firestore +
   Regeln braucht ein Backend, das das Entra-Token prüft. Optionen ohne neue Cloud-Kosten:
   a) **SharePoint-Listen über Microsoft Graph** (vorhandenes M365, Rechte über Gruppen) – passt zu Archiv/Index;
   b) **PHP + MySQL bei DomainFactory** (im Tarif enthalten) mit JWT-Prüfung gegen die Entra-Schlüssel.
   Kostenpflichtige Azure-Dienste nur nach Freigabe.
5. Power-Automate-Flows: statt Firebase-ID-Token das Entra-Token prüfen (oder Flows hinter das Backend legen).
6. Datenmigration `users`, `analytics`, `pdf_index*`, `saved_offers` mit Zuordnung Firebase-UID → Entra-Objekt-ID
   (Zuordnung über E-Mail); Statistik-Zähl-IDs bleiben, dadurch keine Doppelzählung.
7. Reihenfolge: Entra-Anmeldung parallel einführen (Beta) → Benutzer zuordnen → Datenhaltung umstellen → Firebase abschalten.

## 6. Testabdeckung
Automatisiert (läuft vor jedem Deployment in GitHub Actions):
- HTML/JS-Syntax aller Inline-Skripte und JS-Dateien, JSON/Manifest, fehlende Dateien/ungültige Pfade, Build-Inhalt
- Service-Worker-Registrierung/Scope, Cache-Versionierung, Beta/Live-Isolation (Storage, IndexedDB, Caches, Anmeldung)
- Seitenwechsel, Pflichtfelder, Statistik-Zähllogik (14 Fälle), Archivierung inkl. Fehlern, Netzausfall,
  Wiederholungen, Mehr-Tablet-Suche, Berechtigungen clientseitig (26 Fälle), PDF-Erzeugung (html2pdf), lokale Speicherung
- Tablet-Ansichten Galaxy Tab S9 FE / iPad hoch+quer (Chromium-Emulation), JavaScript-Laufzeitfehler
- FTPS-Deployment, Rollback, Aufräumen, Grenzen, Zertifikatsprüfung (lokaler FTPS-Server)
- Beta-Schreibsperre mit dem echten Firebase-Compat-SDK 10.12.5

Nur auf echten Geräten / mit echten Konten abschließend prüfbar:
- PWA-Installation auf Galaxy Tab S9 FE (Chrome) und Home-Bildschirm-Verknüpfung auf iPad (Safari/WebKit)
- Stift-Eingabe, Zurück-Geste/CloseWatcher, App beenden/pausieren auf dem Gerät
- Anmeldung mit echtem Konto auf der neuen Domain (API-Key-Referrer), Archivierung in den echten SharePoint
  (nur Live, mit Testkunde nach Absprache), Firestore-Regeln in Produktion
