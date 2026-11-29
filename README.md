# zer0s Slideshow

theslideshow.net, nur 2027 und ohne Werbung.

Suchbegriff eingeben → die gefundenen Bilder laufen als Vollbild-Slideshow.
Selbst gehostet, keine Werbung, kein Tracking, keine Dependencies (reines Node.js).

## Features

- **Suche** über DuckDuckGo (Standard, kein API-Key), eine eigene **SearXNG**-Instanz oder die **Google** Custom Search API
- **Erweiterte Suche:** Website, SafeSearch, Größe, Farbe/Schwarzweiß/Dominantfarbe, Bildtyp, Format, Dateityp, Nutzungsrechte, Anzahl
- **Bis zu 200 Bilder** pro Slideshow (das Original hört bei 64 auf)
- **Steuerung:** zurück, Pause/Play, weiter, 5 Geschwindigkeiten (infralangsam 20 s … schnell 2,5 s), Zufall, Ken-Burns-Zoom, Original öffnen, Vollbild, Übersicht aller Bilder
- Unscharfer Hintergrund aus dem aktuellen Bild, Überblendungen, Fortschrittsbalken, UI blendet sich automatisch aus
- **Tastatur:** `←` `→` · `Leertaste` · `1–5` · `F` · `S` · `K` · `G` · `I` · `O` · `Esc`
- **Handy:** wischen zum Blättern, tippen blendet die Steuerung ein und aus
- Die **URL enthält die Suche**, also kannst du Slideshows als Lesezeichen speichern oder teilen
- Defekte oder gesperrte Bilder werden übersprungen; bei Hotlink-Sperren lädt der eingebaute **Bild-Proxy** sie über den Server (mit Sperre für private IP-Adressen)
- Verlauf und Einstellungen bleiben lokal im Browser

## Schnellstart

```bash
docker compose up -d --build
# → http://<unraid-ip>:8080
```

Ohne Docker: `node server.js` (Node ≥ 20). Zum Testen der Oberfläche ohne Internet: `PROVIDER=demo node server.js`.

## Unraid

Bei jedem Push auf `main` baut die GitHub Action das Image
`ghcr.io/zer0de-r00tsec/zer0s-slideshow:latest` (amd64 + arm64).

> **Einmalig:** Auf GitHub unter *Profil → Packages → zer0s-slideshow → Package settings → Change visibility* auf **Public** stellen. Sonst kann Unraid das Image nicht ohne Login ziehen.

**Variante A – Unraid-Template (normaler Docker-Tab)**

Im Unraid-Terminal:
```bash
wget -O /boot/config/plugins/dockerMan/templates-user/my-zer0s-slideshow.xml \
  https://raw.githubusercontent.com/zer0de-r00tSec/zer0s-Slideshow/main/unraid/my-zer0s-slideshow.xml
```
Dann *Docker → Add Container → Template: zer0s-slideshow → Apply*.

**Variante B – Docker Compose Manager (Plugin)**

*Docker → Add New Stack* → Inhalt von [`unraid/docker-compose.yml`](unraid/docker-compose.yml) einfügen → *Compose Up*.

**Variante C – lokal bauen**
```bash
git clone https://github.com/zer0de-r00tSec/zer0s-Slideshow.git /mnt/user/appdata/zer0s-slideshow
cd /mnt/user/appdata/zer0s-slideshow && docker compose up -d --build
```

Danach erreichst du die Oberfläche unter `http://<unraid-ip>:8080`.

## Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `8080` | Port im Container |
| `PROVIDER` | `duckduckgo` | `duckduckgo`, `searxng`, `google` oder `demo` |
| `IMAGE_PROXY` | `true` | Bilder notfalls über den Server laden (`/api/img`) |
| `MAX_RESULTS` | `200` | Obergrenze Bilder pro Suche |
| `DEFAULT_SAFESEARCH` | `moderate` | `strict`, `moderate` oder `off` |
| `CACHE_TTL` | `900` | Wie lange Suchergebnisse zwischengespeichert werden (Sekunden) |
| `SEARXNG_URL` | – | z. B. `http://192.168.1.10:8888` |
| `GOOGLE_API_KEY`, `GOOGLE_CX` | – | Programmable Search Engine mit aktivierter Bildsuche |

### Hinweise zu den Anbietern

- **DuckDuckGo** nutzt den inoffiziellen Bilder-Endpunkt (wie viele Open-Source-Tools). Bei sehr vielen Anfragen kann DDG kurzzeitig blocken. Der Cache (15 min) mindert das.
- **SearXNG** ist die robusteste Lösung, wenn du ohnehin eine Instanz auf Unraid hast. In der `settings.yml` muss `json` unter `search.formats` stehen.
- **Google** liefert höchstens 100 Ergebnisse pro Suche und 100 kostenlose Anfragen pro Tag. Eine Slideshow kostet bis zu 10 Anfragen.

## Hinter einem Reverse Proxy

Läuft problemlos hinter SWAG, NPM oder Traefik. Der Bild-Proxy ist für jeden erreichbar, der die Seite erreicht. Wenn du sie öffentlich ins Netz stellst, setz eine Authentifizierung davor oder `IMAGE_PROXY=false`.

## Lizenz

MIT
