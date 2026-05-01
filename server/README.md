# USDZ Mail Server

Dieser kleine Node-Server nimmt die USDZ-Datei aus dem Frontend entgegen und versendet sie als E-Mail-Anhang.

## 1) Starten

Im Projektroot:

```bash
npm run mail-server
```

Standard-Port ist `8787`.

## 2) Benoetigte Umgebungsvariablen

Setze diese Variablen in deiner Shell (oder in einem Prozess-Manager):

- `SMTP_HOST` (z. B. `smtp.office365.com`)
- `SMTP_PORT` (meist `587` oder `465`)
- `SMTP_USER`
- `SMTP_PASS`
- `SMTP_FROM` (optional, faellt auf `SMTP_USER` zurueck)
- `MAIL_SERVER_PORT` (optional, Default `8787`)
- `MAIL_SERVER_CORS_ORIGIN` (optional, z. B. `http://localhost:3000`)

## 3) Frontend Endpoint

Im Frontend wird automatisch folgender Endpoint verwendet:

- `REACT_APP_USDZ_MAIL_ENDPOINT` (optional)
- Falls nicht gesetzt: `http://localhost:8787/send-usdz`

## 4) Health Check

```bash
curl http://localhost:8787/health
```

Antwort:

```json
{"ok":true}
```
