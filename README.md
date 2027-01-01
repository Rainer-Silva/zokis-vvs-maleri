# Zokis VVS & Måleri

Webbplats för Zokis VVS & Måleri med formuläret **Begär kontakt**, en lösenordsskyddad inkorg på `/admin` och valfria e-postaviseringar.

## Köra lokalt

```bash
npm install
ADMIN_PASSWORD=valj-ett-losenord PORT=8080 npm start
```

Öppna http://localhost:8080 och http://localhost:8080/admin.

## Railway

Tjänsten byggs från `Dockerfile` (Node 20). Servern lyssnar på `PORT` om Railway sätter den, annars på port 80 (samma `targetPort: 80` som tidigare).

### Miljövariabler

| Variabel | Krävs | Beskrivning |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Ja, för `/admin` | Lösenord till inkorgen. Om den saknas visar `/admin` ett konfigurationsmeddelande och ingen kommer åt förfrågningarna. |
| `NOTIFY_EMAIL` | För e-post | Adress som får en avisering när en ny förfrågan kommer in. |
| `RESEND_API_KEY` | Alternativ A | Skickar aviseringen via Resend (`https://api.resend.com/emails`). |
| `NOTIFY_FROM` | Nej | Avsändare. Standard för Resend: `Zokis VVS & Måleri <onboarding@resend.dev>`. För SMTP används `SMTP_USER` om inget anges. |
| `SMTP_HOST` | Alternativ B | SMTP-server, används om Resend inte är konfigurerat. |
| `SMTP_PORT` | Nej | Standard 587 (465 ger TLS direkt). |
| `SMTP_SECURE` | Nej | `true`/`false` för att styra TLS manuellt. |
| `SMTP_USER` | Alternativ B | SMTP-användarnamn. |
| `SMTP_PASS` | Alternativ B | SMTP-lösenord. |
| `DATA_DIR` | Nej | Mapp där `inquiries.json` sparas. Standard: `data/` i appen. |
| `PORT` | Nej | Sätts normalt av Railway. |

Om varken Resend eller SMTP är konfigurerat sparas förfrågningarna ändå i `/admin`, och kunden får sitt tack-meddelande som vanligt.

### Spara förfrågningar permanent

Filsystemet i en Railway-tjänst nollställs vid ny deploy. Koppla en **Volume** till tjänsten, till exempel monterad på `/data`, och sätt `DATA_DIR=/data`. Då ligger inkorgen kvar mellan deployer.

## Admin

- `/admin` – logga in, filtrera på Alla / Nya / Kontaktade / Klara, ring eller mejla kunden, byt status, skriv intern anteckning eller ta bort en förfrågan.
- Sessionen är en signerad, HttpOnly-cookie (14 dagar).

## API

- `GET /health`
- `POST /api/inquiries` – publikt formulär (honeypot `website`, max 10 förfrågningar per 15 minuter och IP)
- `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/session`
- `GET /api/admin/inquiries`, `PATCH /api/admin/inquiries/:id`, `DELETE /api/admin/inquiries/:id`
