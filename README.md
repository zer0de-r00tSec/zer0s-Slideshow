# zer0s Slideshow

theslideshow.net, nur 2027 und ohne Werbung.
Suchbegriff eingeben → die gefundenen Bilder laufen als Vollbild-Slideshow.
Selbst gehostet, kein Tracking, keine Dependencies (reines Node.js).

## Bildquellen – im Frontend umschaltbar

| Quelle | Was sie findet | Voraussetzung |
|---|---|---|
| **Websuche: Alle Suchmaschinen** | Normale Websuche wie früher, Ergebnisse von Google, Bing, DuckDuckGo, Brave … gemischt | eigene SearXNG-Instanz (liegt als Compose/Template bei) |
| **Websuche: Google / Bing / DuckDuckGo / Brave …** | Gezielt nur eine Suchmaschine. Die Liste kommt live aus deinem SearXNG, nach SearXNG-Updates erscheinen neue automatisch | dito |
| **Frei (Commons + Openverse)** | Mischung aus beiden freien Archiven | nichts |
| **Wikimedia Commons** | > 100 Mio. freie Bilder, stark bei Kunst, Geschichte, Fotografen wie Atget oder Sander | nichts |
| **Openverse** | Creative-Commons-Bilder (Flickr u. a.), englische Begriffe finden mehr | nichts |

Die Quelle wählst du direkt neben dem Suchfeld. Die Wahl wird im Browser gespeichert und steht auch in der URL. Die erweiterte Suche zeigt nur die Filter, die die gewählte Quelle kann.

> **Warum nicht direkt DuckDuckGo oder Google?** DuckDuckGo schützt seine Bildersuche inzwischen mit Tokens gegen automatisierte Abfragen. Googles Custom Search API nimmt keine neuen Kunden an und wird am 1. 1. 2027 abgeschaltet. SearXNG ist der saubere Weg zur „großen“ Websuche.

## Features

- Erweiterte Suche: Website, SafeSearch, Größe, Format, Bildtyp, Dateityp, Nutzungsrechte, Anzahl (je nach Quelle)
- Bis zu 200 Bilder pro Slideshow
- Steuerung: zurück, Pause/Play, weiter, 5 Geschwindigkeiten (infralangsam 20 s … schnell 2,5 s), Zufall, Ken-Burns-Zoom, Original öffnen, Vollbild, Übersicht
- Bildinfo mit Urheber und Lizenz (wichtig bei CC-Bildern)
- Tastatur: `←` `→` · `Leertaste` · `1–5` · `F` · `S` · `K` · `G` · `I` · `O` · `Esc`
- Handy: wischen zum Blättern, tippen blendet die Steuerung ein/aus
- Die URL enthält Suche und Quelle, du kannst sie also teilen oder als Lesezeichen speichern
- Defekte Bilder werden übersprungen. Ein Bild-Proxy hilft bei Hotlink-Sperren und sperrt private IPs.

## Unraid

Bei jedem Push auf `main` baut die GitHub Action `ghcr.io/zer0de-r00tsec/zer0s-slideshow:latest` (amd64 + arm64).

> **Einmalig:** Auf GitHub unter *Profil → Packages → zer0s-slideshow → Package settings → Change visibility* auf **Public** stellen.

### Variante A – Docker Compose Manager (empfohlen, inkl. SearXNG)

1. Im Unraid-Terminal die SearXNG-Konfiguration ablegen:
   ```bash
   mkdir -p /mnt/user/appdata/zer0s-searxng
   wget -O /mnt/user/appdata/zer0s-searxng/settings.yml \
     https://raw.githubusercontent.com/zer0de-r00tSec/zer0s-Slideshow/main/unraid/searxng/settings.yml
   ```
2. *Docker → Add New Stack* → Inhalt von [`unraid/docker-compose.yml`](unraid/docker-compose.yml) einfügen. Bei `SEARXNG_SECRET` eine lange Zufallszeichenkette eintragen (`openssl rand -hex 32`).
3. *Compose Up* → `http://<unraid-ip>:8080`

### Variante B – Unraid-Templates (normaler Docker-Tab)

```bash
cd /boot/config/plugins/dockerMan/templates-user
wget https://raw.githubusercontent.com/zer0de-r00tSec/zer0s-Slideshow/main/unraid/my-zer0s-slideshow.xml
wget https://raw.githubusercontent.com/zer0de-r00tSec/zer0s-Slideshow/main/unraid/my-zer0s-searxng.xml
```
1. Optional für die Websuche: `settings.yml` wie in Variante A, Schritt 1, ablegen. Dann *Add Container → zer0s-searxng*, ein Secret eintragen und *Apply* (Port 8888).
2. *Add Container → zer0s-slideshow* → bei **SearXNG-URL** `http://<unraid-ip>:8888` eintragen (oder leer lassen, dann gibt es nur die freien Quellen) → *Apply*.

### Variante C – lokal bauen
```bash
git clone https://github.com/zer0de-r00tSec/zer0s-Slideshow.git && cd zer0s-Slideshow
docker compose up -d --build
```

## Updates

**Slideshow:** Jeder Push auf GitHub baut automatisch ein neues Image.
**SearXNG:** Das Image `searxng/searxng:latest` wird von den Entwicklern laufend aktualisiert. Das ist wichtig, denn wenn Google oder Bing etwas ändern, reparieren die SearXNG-Leute die Anbindung, und du bekommst das per Update. Deine `settings.yml` bleibt dabei erhalten. Dank `use_default_settings: true` kommen neue Standard-Suchmaschinen trotzdem mit.

So holst du Updates:

| Installiert als | Manuell | Automatisch |
|---|---|---|
| Unraid-Templates (Docker-Tab) | Docker-Tab → *Check for Updates* → *apply update* | Plugin **Auto Update Applications** (Community Apps) → beide Container auswählen, z. B. täglich |
| Compose Manager | Stack → *Update Stack* | Plugin **User Scripts**, Skript z. B. wöchentlich: siehe unten |

Skript für User Scripts (Compose-Variante):
```bash
#!/bin/bash
cd /boot/config/plugins/compose.manager/projects/zer0s-slideshow
docker compose pull && docker compose up -d && docker image prune -f
```

Wenn eine einzelne Suchmaschine meldet „antwortet gerade nicht (CAPTCHA)“, blockt sie gerade. Dann eine andere wählen oder SearXNG aktualisieren.

## Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `8080` | Port im Container |
| `SEARXNG_URL` | – | z. B. `http://192.168.1.10:8888`. Nur wenn gesetzt, erscheint „Web (SearXNG)“ im Frontend |
| `DEFAULT_ENGINE` | `searxng` falls URL gesetzt, sonst `mix` | Vorauswahl im Frontend: `searxng` (alle), `google`, `bing`, `duckduckgo`, `brave`, `mix`, `wikimedia`, `openverse` |
| `IMAGE_PROXY` | `true` | Bilder notfalls über den Server laden (`/api/img`) |
| `MAX_RESULTS` | `200` | Obergrenze Bilder pro Suche |
| `DEFAULT_SAFESEARCH` | `moderate` | `strict`, `moderate` oder `off` |
| `CACHE_TTL` | `900` | Cache für Suchergebnisse in Sekunden |
| `ENABLE_DEMO` | `false` | Offline-Testquelle einblenden |

Openverse erlaubt ohne Account 100 Anfragen pro Minute und 1000 pro Tag. Eine Slideshow mit 200 Bildern braucht etwa 11 Anfragen, der Cache fängt Wiederholungen ab.

## Hinter einem Reverse Proxy

Läuft hinter SWAG, NPM oder Traefik. Der Bild-Proxy ist für jeden erreichbar, der die Seite erreicht. Wenn du sie öffentlich ins Netz stellst, setz eine Authentifizierung davor oder `IMAGE_PROXY=false`.

## Lizenz

MIT
