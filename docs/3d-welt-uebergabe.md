# Übergabe: 3D-Welt aus WaterRowerStudio → KickrStudio

Stand 04.12.2026. Quelle: `C:\Users\jensk\Projects\water-rower-studio` (gleicher Aufbau wie KickrStudio: Electron 33, React 18, TS, Vite 6).
Ziel: dieselbe 3D-Ansicht fürs Radtraining – beim Workout ein Rundkurs, bei **Touren** die echte GPS-Strecke mit Höhenprofil.

Diese Datei ist für eine Claude-Session im kickr-studio-Projekt geschrieben. Erst die Quelldateien lesen, dann portieren – nicht blind kopieren.

## Was es im Ruder-Projekt gibt

| Datei (water-rower-studio) | Inhalt | Für Kickr |
|---|---|---|
| `src/engine/world.ts` | `createWorld(container, {world, time, quality}) → {setTime, dispose}`: Szene, Kurs, Gelände, Bäume, Bojen/Tafeln, Brücken, Coach-Boot, Tore, Verfolgerkamera, adaptive Qualität | Hauptdatei; Wasser/Boot-Teile durch Straße/Rad ersetzen |
| `src/engine/worlds.ts` | Strecken-Definitionen (Waldsee/Fluss/Fjord), Tageszeiten, Qualitätsstufen, Prefs in localStorage | fast 1:1 (Strecken ggf. „Hügelland/Wald/Alpen“) |
| `src/engine/atmosphere.ts` | Himmelskuppel (Sonne, Glühen, Sterne), Wolken-Sprites, Wasser-Shader mit Spiegelung (`Reflector`), `applyTime` | Himmel/Wolken/applyTime 1:1; Wasser optional (Seen am Rand) |
| `src/engine/rower.ts` | IK-Ruderer (Zweigelenk-IK für Arme/Beine) | als Vorlage für einen **Radfahrer** (Kurbel → Pedal → Bein-IK; einfacher als Rudern) |
| `src/engine/ghost.ts` | Coach-Boot: Modus Ziel-Pace / Bestleistung / aus, `ghostInfo`, `gateInfo`, `pickBest` | Ziel-**Leistung** statt Pace; Geschwindigkeit über Kickrs Physikmodell |
| `src/engine/coach.ts` | Coach-Tipps: Regeln (Abschnitt, Halbzeit, letzte 30 s, Pace/Puls/Schlagzahl, Abstand zum Coach-Boot, Tipps), Sprechpause 12 s, Sprachausgabe (deutsche Windows-Stimme) | Pace → Watt/Zone, Schlagzahl → Trittfrequenz |
| `src/components/RowingWorld3D.tsx` | React-Container, Auswahl Strecke/Zeit/Grafik, „Lädt Landschaft …“ | 1:1 umbenennen |
| `src/components/CoachBubble.tsx` + CSS in `src/styles.css` (`.coach-bubble3d`, `.coach-line`, `.world3d*`) | Sprechblase über dem Coach-Boot bzw. Zeile in der Zahlenansicht | 1:1 |
| `src/assets/scenery.glb` (+ `assets/scenery.blend`) | Low-Poly-Modelle: `PineTree`, `LeafTree`, `BirchTree`, `Rock`, `Reeds`, `Boathouse`, `Boat` (mit `Rower`, `Seat`, `Footboard`) | Bäume/Felsen weiterverwenden; Rad + Fahrer neu in Blender (Blender-MCP ist verfügbar) |
| `src/pages/TrainPage.tsx` (RowingView) | Umschalter 3D/Zahlen, Coach-Modus-Knopf, Tipps-Knopf, HUD-Kacheln über dem Bild | Muster für Kickrs TrainPage und TourRideView |
| `src/state.ts` | `coachMsg: CoachMsg \| null` im globalen State | übernehmen |

Abhängigkeit: `three` ^0.187 (dependencies), `@types/three` (devDependencies). Kickr hat three noch nicht.

## Technische Eckpunkte (bewährt, bitte beibehalten)

- **GLB einbinden**: `import glb from '../assets/scenery.glb?inline'` → `GLTFLoader.parse` auf den base64-Daten. Braucht `assetsInclude: ['**/*.glb']` in `vite.config.ts` und eine Deklaration in `src/vite-env.d.ts`.
- **Kurs**: geschlossener CatmullRom-Loop, auf `loopM` skaliert; Gelände-Höhe aus dem Abstand zur Kurslinie (Grid-beschleunigte Segment-Distanz). Bäume als `InstancedMesh` in 400-m-Kacheln, damit Frustum-Culling greift.
- **Spiegelung**: `Reflector` mit eigenem Shader, Render-Target halbe Größe, multisample 0; Fog-Uniforms einmischen.
- **Adaptive Qualität**: misst fps, senkt pixelRatio, dann Spiegelung aus. Bringt eine Stufe < 12 % fps, wird zurückgenommen und eingefroren – sonst stuft der Browser-Preview (auf 30 fps gedeckelt) sinnlos ab. Die echte App läuft mit 60 fps.
- **Kamera**: dt-Cap 0,5 s (bei 0,1 hinkt die Kamera bei niedriger fps hinterher). Himmel folgt der Kamera.
- **Coach-Marker**: Sprite auf Layer 1 (Kamera sieht Layer 1, Reflektor-Kamera nicht). Die Welt schreibt `--coach-x/--coach-y` und `data-coach="1|0"` auf das HUD-Element; die Sprechblase positioniert sich darüber, sonst oben rechts.
- **Coach Ziel-Modus**: startet jeden Arbeitsabschnitt neben dem Fahrer (stepD0), fährt die Mitte des Zielbereichs; in Erholungsphasen ausgeblendet; ohne Ziel (freies Fahren) mit GA1-Wert. **Bestleistung**: nur vollständige Einheiten desselben Workouts (frei: ab 5 min); Cache-Key `workoutId|startTs`.

## Anpassungen für Kickr

1. **Touren (der eigentliche Gewinn)**: `src/engine/tour.ts` hat schon `lat/lng/alt/grade` alle 20 m. Daraus die 3D-Strecke bauen: lat/lng → lokale Meter (equirektangular um den Startpunkt), `alt` als Straßenhöhe, Gelände links/rechts aus Straßenhöhe + Hügelfunktion mit Abstand (wie `terrain()` in worlds.ts, nur relativ zur Straße statt zum Wasser). Offene Strecke statt Loop – Kurs-Code muss Anfang/Ende ohne Schließen können. Position = `tr.distM` aus TourRideView.
2. **Workouts ohne GPS**: synthetischer Rundkurs wie im Ruder-Projekt, Straße statt Wasser (flaches Band mit Asphalt-Material, Mittellinie, Randstreifen); Steigung optional aus einer Höhenfunktion.
3. **Geschwindigkeit**: Kickr hat ein Physikmodell (Leistung → Geschwindigkeit) – für Fahrer **und** Coach nutzen (Coach mit Ziel-Watt des Abschnitts).
4. **Radfahrer-Animation**: Kurbelwinkel aus Trittfrequenz integrieren, Pedalpositionen auf dem Kreis, Bein-Zweigelenk-IK (Hüfte am Sattel, Fuß am Pedal) analog `rower.ts`; Oberkörper leicht wippen; im Wiegetritt optional.
5. **Coach-Tipps**: Regeln auf Watt-Zielbereich, Puls und Trittfrequenz umstellen; „Bergauf: gleichmäßig treten“ bei Steigung > 5 % in Touren.
6. **Namenskonflikt**: Kickr hat bereits eine `CoachPage` (KI-Coach). Den Mitfahrer evtl. anders nennen (z. B. „Schrittmacher“) – vorher den Nutzer fragen.

## Vorgehen (Vorschlag)

- Stufe 1: three + GLB-Setup, Rundkurs mit Straße, Rad als einfaches Modell, Verfolgerkamera, Umschalter 3D/Zahlen in TrainPage.
- Stufe 2: Tour-Strecke aus GPS in TourRideView, Schrittmacher/Coach, Tore.
- Stufe 3: Radfahrer-IK, Coach-Tipps mit Sprechblase und Stimme, Tageszeiten/Qualität.

## Testen / Fallstricke

- Browser-Preview mit Simulator; danach alle Test-Entwürfe, die die App im echten Datenordner anlegt, löschen – nur eigene.
- Installer läuft nicht, solange die App offen ist: App nicht killen, Nutzer bitten sie zu schließen (oder nur `build:app`).
