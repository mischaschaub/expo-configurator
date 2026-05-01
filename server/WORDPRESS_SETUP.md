# WordPress Setup fuer USDZ-Versand

Ziel:
- Frontend (`https://fabets.builders/expo-configurator`) sendet USDZ-Dateien an WordPress.
- WordPress versendet die Datei per E-Mail.

## 1) Plugin installieren

1. Datei `server/wordpress-usdz-plugin.php` auf deinen Rechner kopieren.
2. In WordPress unter `wp-content/plugins/` als z. B. `fabets-usdz-mail-endpoint.php` ablegen.
3. Im WordPress Admin das Plugin **Fabets USDZ Mail Endpoint** aktivieren.

## 2) API-Key setzen

Im Plugin die Konstante anpassen:

- `FABETS_USDZ_API_KEY`

Nutze einen langen Zufallswert (mind. 32 Zeichen).

Der gleiche Wert muss im Frontend in `.env` stehen:

- `REACT_APP_USDZ_MAIL_API_KEY=<DEIN_GLEICHER_KEY>`

## 3) Endpoint URL im Frontend

In `.env`:

- `REACT_APP_USDZ_MAIL_ENDPOINT=https://fabets.builders/wp-json/fabets/v1/send-usdz`

Dann Frontend neu starten / neu deployen.

## 4) Mailversand in WordPress/Hosting

Auf Shared Hosting klappt `wp_mail()` oft direkt. Falls nicht:
- SMTP-Plugin in WordPress installieren (z. B. WP Mail SMTP)
- SMTP vom Provider kreativmedia konfigurieren
- Testmail im SMTP-Plugin senden

## 5) Server Limits prüfen

In PHP/Hosting mindestens:
- `upload_max_filesize >= 25M`
- `post_max_size >= 30M`
- `max_execution_time >= 60`

## 6) End-to-End testen

1. In der App eine Ziel-E-Mail eingeben.
2. `USDZ per E-Mail senden` klicken.
3. Erwartete Antwort: Erfolgsmeldung in der App und E-Mail mit `.usdz` Anhang.

## 7) Optional absichern (empfohlen)

- CORS nur auf `https://fabets.builders` und ggf. `https://www.fabets.builders` begrenzen.
- Einfaches Rate-Limit (pro IP / Minute) im Plugin ergänzen.
- Logging von Fehlern in Datei oder WP-Log aktivieren.
