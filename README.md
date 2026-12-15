# Dove AI v1.3 — James

James is the WhatsApp customer-service and sales assistant for Dove Car Dealership Clearing And Forwarding LTD.

## v1.3 improvements
- Personal identity: James, working for Dove.
- Natural conversation behaviour: no repeated "How can I help?" prompts during an active conversation; acknowledges thanks and respects customers who are not interested.
- Context-aware replies: Gemini receives recent messages and stored customer memory.
- Persistent customer profiles: name, enquiry facts and preferences are saved in the existing JSON database.
- Returning-customer greeting: when a customer returns after a six-hour gap, James can refer to the previous enquiry where available.
- Existing human takeover, pause persistence, WhatsApp connection and tokenless same-Wi-Fi QR page are retained.
- No additional runtime dependencies have been added.

## Customer memory
Customer records are stored in `data/dove-data.json`. Memory includes customer-provided name, vehicle, budget, source country, destination and stated preferences. These are not independently verified company facts. Existing `data/` is preserved during upgrades.

The conversation history is retained in the JSON store with the existing bounded message log. Do not delete `data/` if you want to preserve customer memory. Back up the folder securely and restrict access to it because it contains customer information.

## Gemini
The app uses Google's Gemini REST API through Node's built-in `fetch`; no Gemini SDK is installed.
- `GEMINI_API_KEYS` accepts comma-separated keys.
- The app discovers models through Google's ListModels endpoint.
- `GEMINI_FREE_MODEL_ALLOWLIST` must contain only model IDs that the operator has confirmed as free for the relevant Google AI Studio project and region.
- The ListModels API reports model IDs and supported methods; it does not reliably declare project-specific free-tier status. The app cannot truthfully infer that a model is free from discovery alone.
- When no allowlisted model is configured or usable, unknown questions receive a transparent human-confirmation fallback. It does not automatically try unapproved models.

## Accuracy limits
No generative AI can be guaranteed never to hallucinate. James is instructed not to invent stock, prices, duties, shipping schedules, delivery promises, policies or company actions. The supplied project data does not include a live stock feed, official price list, duty calculator, verified delivery schedule or complete company policy. Staff must confirm business-critical details.

## Configuration
Keep API keys private in `.env`. Do not send keys in WhatsApp or screenshots, and do not commit `.env` to source control.

```env
GEMINI_API_KEYS=YOUR_API_KEY
GEMINI_FREE_MODEL_ALLOWLIST=
```

Fill the model allowlist only after confirming the model's free-tier access in Google AI Studio.

## Upgrade from v1.2
Stop Dove AI with CTRL+C. Back up `data/`, `auth/` and `.env`. Copy the v1.3 application files over the existing project, but do not overwrite or delete those three folders/files. Existing WhatsApp pairing and customer memory are retained.

## Run
```bash
npm install
npm run check
npm run test:smoke
npm start
```

QR page: `http://PHONE-LAN-IP:3000/qr` on the same trusted Wi-Fi. The QR page is tokenless by design. Anyone on the same reachable network can access the pairing and reconnect controls; do not expose port 3000 to the public internet.

## Endpoints
- `GET /health`
- `GET /api/ai-status`
- `POST /api/ai-discover`


## v1.4 WhatsApp connection and customer-data protection

- Customer data remains in `data/dove-data.json`; WhatsApp linked-device credentials remain separately in `auth/`.
- A normal reconnect reuses the saved `auth/` session and does not erase customer records or credentials.
- If WhatsApp reports that the linked session has been logged out/unlinked (401/loggedOut), the connection manager clears only `auth/` and starts fresh pairing automatically.
- The QR page has a separate **Pair a new device** action. It asks for confirmation and removes only the WhatsApp authentication directory. It does not delete `data/`, `.env`, Gemini keys, customer memory or lead records.
- If no QR is emitted within 30 seconds, the connection manager restarts the socket and retries; the page reports the recovery state instead of waiting forever.
- QR render updates are version-guarded so an older asynchronous QR image cannot overwrite a newer one.
- The QR page updates over Server-Sent Events. Refreshing the page does not restart pairing.

### Important data safety
Back up `data/` and `.env` regularly. Do not delete `data/` during a WhatsApp re-pair. The customer database is independent of the WhatsApp linked-device session, so unlinking WhatsApp does not by itself delete stored customer information. Data received while WhatsApp is disconnected cannot be captured by the bot until it reconnects; customers' messages may still be visible in WhatsApp after relinking, but Baileys history sync is disabled in this project and those missed messages are not guaranteed to be imported automatically.

### QR page endpoints
- `POST /api/reconnect` — reconnect with existing saved WhatsApp credentials.
- `POST /api/pair-new` — after browser confirmation, clear only WhatsApp auth and start a fresh pairing.
- `GET /api/status` and `/events` — live connection state and QR image.

The QR page is tokenless on the local network by design. Only use a trusted private Wi-Fi and do not expose port 3000 to the public internet.


## v1.5 terminal and human-takeover corrections
- Baileys protocol logging is quiet by default (`LOG_LEVEL=silent`); concise Dove AI operational messages remain visible.
- Human takeover is triggered only by a non-empty outgoing text/caption in a live `notify` event whose timestamp is at or after the current WhatsApp socket connection. Old/synchronised history notifications, empty stubs and appended history are ignored.
- `/resume` is now handled before the active-pause gate. A customer or operator can send `/resume` in that chat to clear its pause and resume James.
- Customer messages received during a genuine human pause are still saved and not answered automatically.

After updating, send `/resume` to the affected chat once to clear the false pause created by the older version. Then test a normal customer message. The new filter prevents historical outbound messages from creating new false pauses.

`pino` is added as a direct dependency to suppress verbose Baileys protocol logs. `LOG_LEVEL=silent` is the default; use `LOG_LEVEL=warn` if you need protocol warnings for troubleshooting.


## v1.6 shorter replies and owner-controlled resume
- Local replies have been shortened.
- Gemini is instructed to use brief WhatsApp-style replies, normally 1–2 sentences and at most 35 words. A final output guard limits replies to 35 words and two sentences. Actual visual line wrapping varies by phone.
- Customers cannot resume a staff pause by sending `/resume`.
- Configure `OWNER_NOTIFY_NUMBERS` in `.env` with the owner's personal WhatsApp number, country code and digits only (for example `260XXXXXXXXX`, replaced with the real number).
- While the owner is using that personal number, send this message to the Dove AI WhatsApp account: `/resume 260CUSTOMERNUMBER`. Use the customer's full international number without a plus sign or spaces.
- James clears only that customer's pause and confirms to the owner. Other senders cannot use this command.
- If the owner number is not in `OWNER_NOTIFY_NUMBERS`, the command is ignored as an owner control.

Example:
`/resume 260971234567`

Keep the owner's number private and do not put API keys in this setting.


## v1.7 clean owner control panel

The `/qr` page is now the Dove AI Owner Control Panel:
- Overview of WhatsApp, Gemini, saved customers and active human takeovers.
- Individual Resume James controls and a confirmed Resume All action.
- Customer search and read-only conversation history.
- Private browser chat with James, separate from customer WhatsApp chats.
- WhatsApp reconnect and fresh-pairing controls remain available in their own section.
- Dashboard refreshes periodically and receives WhatsApp status updates live.

Customer pause records and owner-chat history are stored in the existing `data/dove-data.json`. No customer or WhatsApp session data is deleted by the dashboard.

The owner chat uses Gemini and receives only dashboard status, customer counts and active takeover summaries as context. It does not execute actions from natural-language instructions; use the explicit Resume buttons for actions. If Gemini is unavailable, the dashboard controls continue to work.

SECURITY: The control panel and its owner APIs are available to devices that can reach the local server on the same network. Use only a trusted private Wi-Fi. Do not forward port 3000 to the internet or use an untrusted public hotspot. The panel currently has no separate login/PIN.


## v1.8 responsive owner workspace

The `/qr` route now opens a redesigned owner workspace with separate navigation views for:
- Overview
- Human takeovers
- Customers and saved conversation history
- Private owner chat with James
- WhatsApp connection and QR pairing

The layout uses a desktop sidebar and compact mobile navigation. Static assets and the HTML page are served with no-store cache headers, and CSS/JS URLs carry a version query so an older stylesheet is not reused by the browser.

No customer records, WhatsApp auth credentials, Gemini keys, or existing `.env` settings are intentionally reset by this update.


## v1.9 verified customer phone identity

WhatsApp Baileys v7 can deliver a direct-chat remoteJid as an opaque `@lid` identifier. That value is not a telephone number and must not be displayed as one.

v1.9:
- Uses `remoteJidAlt` when WhatsApp provides the phone-number JID.
- Otherwise tries Baileys' cached `signalRepository.lidMapping.getPNForLID()` mapping.
- Keeps the original JID for WhatsApp routing and conversation identity.
- Stores a phone number only when a phone-number JID is actually available.
- Displays `Phone number unavailable` when WhatsApp does not expose a phone number.
- Ignores messages from a configured owner phone number so self-tests do not create customer leads.

WhatsApp does not guarantee that every LID can be resolved to a phone number. In those cases the correct behaviour is to retain the conversation under its LID identity and not fabricate a phone number.

A regression smoke test confirms that a numeric-looking `@lid` is not stored as a phone number, while an explicitly supplied verified PN mapping is stored.
# Dove_AI
