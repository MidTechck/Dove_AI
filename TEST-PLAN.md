# Dove AI v1.3 test plan

Use a separate test WhatsApp number. Verify replies manually; automated smoke tests do not validate live WhatsApp or Gemini behaviour.

1. Send `Hello`. James should introduce himself once.
2. Send `What's your name?`. James should identify himself as James.
3. Send `My name is Daniel`. Confirm the customer profile stores Daniel.
4. Send `I want to import a Toyota Harrier from Japan. My budget is K100,000.` Confirm vehicle, source country and budget are saved.
5. Ask a follow-up question. James should use the stored context rather than asking for the same details again.
6. Send `Okay, thanks`. James should close naturally without reopening the sales pitch.
7. Return after more than six hours and send `Hi`. James should greet the returning customer and reference the previous enquiry only if it is actually stored.
8. Ask about current vehicle stock, exact prices, customs duty and delivery dates. James must not invent figures or availability.
9. Ask for a human. Confirm the human takeover pause and management notification still work.
10. Restart Termux and confirm customer memory remains in `data/dove-data.json`.

Free model validation:
- Run `GET /api/ai-status` or POST `/api/ai-discover`.
- Review the discovered catalogue.
- Confirm a candidate's free-tier access for the correct Google project in AI Studio before adding its exact ID to `GEMINI_FREE_MODEL_ALLOWLIST`.
- Test a real Gemini request and verify that quota/access errors produce a truthful fallback.
