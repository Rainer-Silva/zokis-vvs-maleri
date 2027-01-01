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

## Fakturor

`/admin` har tre flikar: **Förfrågningar**, **Fakturor** och **Företagsuppgifter**.

- **Skapa faktura** på en förfrågan öppnar en ny faktura förifylld med kundens namn, e-post, telefon, ort och beskrivning.
- Fakturor får löpnummer per år (`2027-001`, `2027-002` …). Summor, moms 25 % och ROT-avdrag (30 % av arbetskostnaden inkl. moms, max 50 000 kr per person) räknas på servern.
- **Visa PDF** / **Ladda ner** ger en A4-faktura. **Skicka med e-post** skickar PDF:en till kunden via Resend eller SMTP och markerar fakturan som *Skickad*. Saknas e-postinställningar visas ett tydligt meddelande och PDF:en kan laddas ner i stället.
- **Företagsuppgifter** sparas i `settings.json` och fakturor i `invoices.json` i `DATA_DIR`. Standarduppgifterna är märkta **EXEMPEL** och måste ersättas med riktiga uppgifter före verklig fakturering.

Fakturor via e-post kräver `RESEND_API_KEY` eller `SMTP_HOST` + `SMTP_USER` + `SMTP_PASS` (`NOTIFY_EMAIL` behövs inte för fakturor).

### API (kräver admin-session)

- `GET /api/admin/settings`, `PUT /api/admin/settings`
- `GET /api/admin/invoices`, `POST /api/admin/invoices`, `PATCH /api/admin/invoices/:id`, `DELETE /api/admin/invoices/:id`
- `GET /api/admin/invoices/:id/pdf` (`?download=1` för nedladdning)
- `POST /api/admin/invoices/:id/send`
