import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './src/database/store.js';
import { processCustomerMessage } from './src/intelligence/engine.js';
import { askGemini, askOwnerGemini, discoverModels, geminiStatus } from './src/ai/gemini.js';
import { detectHumanCommand, shouldAlertLead } from './src/sales/pipeline.js';
import { WhatsAppConnection } from './src/whatsapp/connection.js';
import QRCode from 'qrcode';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const AUTH_DIR = path.resolve(process.env.AUTH_DIR || './auth');
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Dove Car Dealership Clearing And Forwarding LTD';
const OWNER_NUMBERS = (process.env.OWNER_NOTIFY_NUMBERS || '').split(',').map(v => v.trim()).filter(Boolean);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(AUTH_DIR, { recursive: true });

const store = new Store(path.join(DATA_DIR, 'dove-data.json'));
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use('/public', express.static(path.join(__dirname, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-store, max-age=0')
}));


let status = { status: 'starting', message: 'Starting WhatsApp connection…', qr: null, changedAt: Date.now() };
const clients = new Set();
let qrDataUrl = null;
let qrRenderVersion = 0;
function publish(next) {
  status = { ...next, changedAt: Date.now() };
  if (status.qr) {
    const renderVersion = ++qrRenderVersion;
    QRCode.toDataURL(status.qr, { width: 360, margin: 2, errorCorrectionLevel: 'M' })
      .then(url => {
        if (renderVersion !== qrRenderVersion) return;
        qrDataUrl = url;
        broadcast();
      })
      .catch(err => console.error('[QR RENDER]', err.message));
  } else {
    qrRenderVersion++;
    qrDataUrl = null;
    broadcast();
  }
}
function broadcast() {
  const payload = JSON.stringify({
    status: status.status, message: status.message, qrImage: qrDataUrl,
    changedAt: status.changedAt, connected: status.status === 'connected'
  });
  for (const res of clients) {
    try { res.write(`event: status\\ndata: ${payload}\\n\\n`); } catch {}
  }
}

app.get('/qr', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'QR-code.html'));
});
app.get('/api/status', (req, res) => res.json({
  status: status.status, message: status.message, qrImage: qrDataUrl,
  changedAt: status.changedAt, connected: status.status === 'connected'
}));
app.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  clients.add(res);
  res.write(`event: status\\ndata: ${JSON.stringify({ status: status.status, message: status.message, qrImage: qrDataUrl, changedAt: status.changedAt, connected: status.status === 'connected' })}\\n\\n`);
  const heartbeat = setInterval(() => { try { res.write(': keepalive\\n\\n'); } catch {} }, 20000);
  req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
});
app.post('/api/reconnect', async (req, res) => {
  const result = await whatsapp.reconnect();
  res.status(result.ok ? 202 : 409).json(result);
});
app.post('/api/pair-new', async (req, res) => {
  const result = await whatsapp.pairNewDevice();
  res.status(result.ok ? 202 : 409).json(result);
});

app.get('/api/dashboard', (req, res) => {
  const takeovers = store.listActiveHumanPauses();
  res.json({
    whatsapp: { status: status.status, message: status.message, connected: status.status === 'connected' },
    gemini: geminiStatus(),
    takeovers,
    customers: store.listCustomers(80),
    ownerChat: store.getOwnerChat(30)
  });
});
app.get('/api/customers/:number/messages', (req, res) => {
  const number = normaliseNumber(req.params.number);
  const customer = store.listCustomers(500).find(c => normaliseNumber(c.number) === number);
  if (!customer) return res.status(404).json({ error: 'Customer not found.' });
  res.json({ customer, messages: store.getRecentMessages(customer.jid, 60) });
});
app.post('/api/takeovers/:number/resume', (req, res) => {
  const number = normaliseNumber(req.params.number);
  const entry = store.listActiveHumanPauses().find(p => normaliseNumber(p.number) === number);
  if (!entry) return res.status(404).json({ ok: false, error: 'No active takeover for this customer.' });
  const cleared = store.clearHumanPause(entry.jid);
  if (cleared) {
    console.log(`[OWNER PANEL] James resumed for ${number}.`);
    res.json({ ok: true, number, message: `James is back online for ${number}.` });
  } else res.status(409).json({ ok: false, error: 'The takeover was already cleared.' });
});
app.post('/api/takeovers/resume-all', (req, res) => {
  const entries = store.listActiveHumanPauses();
  for (const entry of entries) store.clearHumanPause(entry.jid);
  res.json({ ok: true, resumed: entries.length, message: `James resumed for ${entries.length} customer(s).` });
});
app.post('/api/owner-chat', async (req, res) => {
  const message = String(req.body?.message || '').trim().slice(0, 1800);
  if (!message) return res.status(400).json({ error: 'Enter a message.' });
  store.addOwnerChat('user', message);
  const context = {
    whatsapp: status.status,
    activeTakeovers: store.listActiveHumanPauses().map(p => ({ number: p.number, name: p.name, remainingMinutes: Math.max(0, Math.ceil((p.until - Date.now()) / 60000)) })),
    customerCount: store.listCustomers(10000).length,
    gemini: geminiStatus()
  };
  const result = await askOwnerGemini({
    businessName: BUSINESS_NAME,
    history: store.getOwnerChat(20).slice(0, -1),
    ownerMessage: message,
    dashboardContext: context
  });
  const reply = result.ok ? result.reply :
    'I cannot reach Gemini right now. You can still manage takeovers using the controls on this page.';
  store.addOwnerChat('assistant', reply);
  res.json({ ok: true, reply, model: result.model || null, fallback: !result.ok });
});

app.get('/health', (req, res) => res.json({ ok: true, service: 'Dove AI', whatsapp: status.status, gemini: geminiStatus() }));
app.get('/api/ai-status', (req, res) => res.json(geminiStatus()));
app.post('/api/ai-discover', async (req, res) => {
  const models = await discoverModels(true);
  res.json({ ok: true, models, status: geminiStatus() });
});

const botMessageIds = new Set();
const botOutgoingBodies = new Map();
const buffers = new Map();
const processing = new Set();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const randomBetween = (min, max) => Math.floor(min + Math.random() * (max - min + 1));
const jidNumber = jid => String(jid || '').endsWith('@s.whatsapp.net')
  ? String(jid).split('@')[0].split(':')[0] : null;
const customerPhone = jid => store.ensureCustomer(jid).number || 'Phone number unavailable';
const normaliseNumber = value => String(value || '').replace(/\D/g, '').replace(/^00/, '');
const isOwnerJid = jid => OWNER_NUMBERS.some(number => normaliseNumber(number) === normaliseNumber(jidNumber(jid)));

function extractText(message) {
  if (!message) return '';
  const m = message.ephemeralMessage?.message || message.viewOnceMessage?.message || message;
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption ||
    m.videoMessage?.caption || m.documentMessage?.caption || m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title || '';
}
function delayFor(text) {
  const min = Number(process.env.MIN_REPLY_DELAY_MS || 2500);
  const max = Number(process.env.MAX_REPLY_DELAY_MS || 9000);
  const perChar = Number(process.env.TYPING_MS_PER_CHARACTER || 15);
  return Math.min(max, Math.max(min, text.length * perChar + randomBetween(350, 1000)));
}
async function sendBot(jid, text) {
  const signature = `${jid}|${text}`;
  botOutgoingBodies.set(signature, Date.now());
  const cleanup = setTimeout(() => botOutgoingBodies.delete(signature), 30000);
  let sent;
  try { sent = await whatsapp.sendText(jid, text); }
  catch (error) { clearTimeout(cleanup); botOutgoingBodies.delete(signature); throw error; }
  if (sent?.key?.id) {
    botMessageIds.add(sent.key.id);
    if (botMessageIds.size > 600) botMessageIds.delete(botMessageIds.values().next().value);
  }
  return sent;
}
async function notifyManagement(message) {
  if (!OWNER_NUMBERS.length) return;
  for (const number of OWNER_NUMBERS) {
    try { await sendBot(`${number.replace(/\D/g, '')}@s.whatsapp.net`, message); }
    catch (error) { console.error('[MANAGEMENT ALERT]', error.message); }
  }
}
async function processBatch(jid) {
  if (processing.has(jid)) return;
  processing.add(jid);
  try {
    while (buffers.has(jid)) {
      const batch = buffers.get(jid);
      buffers.delete(jid);
      const text = batch.map(item => item.text).join('\\n').trim();
      if (!text) continue;
      const pause = store.getHumanPause(jid);
      if (pause) {
        store.addMessage(jid, 'user', text);
        store.save();
        console.log(`[HUMAN PAUSE] Saved but did not answer ${customerPhone(jid)}.`);
        continue;
      }
      const result = processCustomerMessage(store, jid, text);
      if (result.kind === 'silent') continue;
      if (result.needsAI) {
        const ai = await askGemini({
          businessName: BUSINESS_NAME,
          customerNumber: customerPhone(jid),
          customerName: store.ensureCustomer(jid).name,
          customerMemory: store.getCustomerMemory(jid),
          history: store.getRecentMessages(jid, 13).slice(0, -1),
          customerMessage: text
        });
        result.reply = ai.ok ? ai.reply :
          'I cannot verify that information from the details available. I do not want to give you an inaccurate answer. A member of the Dove team will need to confirm it.';
        if (!ai.ok) console.warn('[GEMINI FALLBACK]', ai.reason, ai.error || '');
        else console.log('[GEMINI]', ai.model);
      }
      // Final output guard: keep WhatsApp replies short and conversational.
      result.reply = String(result.reply || '').replace(/\s+/g, ' ').trim();
      const replyWords = result.reply.split(/\s+/);
      if (replyWords.length > 35) result.reply = replyWords.slice(0, 35).join(' ').replace(/[,:;\-]+$/, '') + '…';
      const replySentences = result.reply.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [result.reply];
      if (replySentences.length > 2) result.reply = replySentences.slice(0, 2).join(' ').trim();

      try {
        await whatsapp.composing(jid, 'composing');
        await wait(delayFor(result.reply));
        if (store.getHumanPause(jid)) {
          await whatsapp.composing(jid, 'paused');
          continue;
        }
        await sendBot(jid, result.reply);
        await whatsapp.composing(jid, 'paused');
        store.addMessage(jid, 'assistant', result.reply);
        store.save();
        if (shouldAlertLead(result.leadAlert)) await notifyManagement(result.leadAlert.text);
      } catch (error) {
        console.error('[REPLY ERROR]', error.message);
      }
    }
  } finally {
    processing.delete(jid);
    if (buffers.has(jid)) void processBatch(jid);
  }
}
function queueIncoming(jid, text) {
  if (!buffers.has(jid)) buffers.set(jid, []);
  const list = buffers.get(jid);
  list.push({ text, at: Date.now() });
  clearTimeout(list.timer);
  list.timer = setTimeout(() => void processBatch(jid), Number(process.env.MESSAGE_BATCH_WINDOW_MS || 1800));
}

const whatsapp = new WhatsAppConnection({
  authDir: AUTH_DIR,
  onStatus: publish,
  onSend: sent => { if (sent?.key?.id) botMessageIds.add(sent.key.id); },
  onHumanMessage: (jid, message, verifiedPhoneNumber = null) => {
    // Messages sent from the configured owner account (including self-chat tests)
    // are not customer messages and must never start a staff takeover.
    if ((verifiedPhoneNumber && OWNER_NUMBERS.some(n => normaliseNumber(n) === normaliseNumber(verifiedPhoneNumber))) || isOwnerJid(jid)) {
      console.log('[OWNER TEST] Ignored an outgoing message from the configured owner account.');
      return;
    }
    const body = extractText(message.message);
    const signature = `${jid}|${body}`;
    const sentAt = botOutgoingBodies.get(signature);
    if ((message.key?.id && botMessageIds.has(message.key.id)) || (sentAt && Date.now() - sentAt < 30000)) {
      botOutgoingBodies.delete(signature);
      return;
    }
    store.startHumanPause(jid, Number(process.env.HUMAN_PAUSE_MINUTES || 45));
    store.addMessage(jid, 'human', extractText(message.message) || '[Staff sent a message]');
    store.save();
    console.log(`[HUMAN TAKEOVER] ${customerPhone(jid)} — AI paused for 45 minutes from the latest staff message.`);
  },
  onMessage: async (jid, message, verifiedPhoneNumber = null) => {
    // Keep the WhatsApp JID as the conversation key. A PN is display metadata
    // only when Baileys explicitly provides it.
    store.ensureCustomer(jid, verifiedPhoneNumber);
    if (verifiedPhoneNumber && OWNER_NUMBERS.some(n => normaliseNumber(n) === normaliseNumber(verifiedPhoneNumber))) {
      console.log('[OWNER TEST] Ignored a message from the configured owner account; it will not create a customer lead.');
      return;
    }
    const text = extractText(message.message);
    if (!text.trim()) return;
    await whatsapp.read(message.key);
    // Only configured management numbers can resume a paused customer.
    // Owner sends /resume 260XXXXXXXXX to the Dove WhatsApp account.
    const ownerResume = text.trim().match(/^\/resume\s+(\+?[0-9][0-9\s-]{7,18})$/i);
    if (ownerResume && isOwnerJid(jid)) {
      const targetNumber = normaliseNumber(ownerResume[1]);
      const targetJid = `${targetNumber}@s.whatsapp.net`;
      const cleared = store.clearHumanPause(targetJid);
      const confirmation = cleared
        ? `James has been resumed for ${targetNumber}.`
        : `There is no active staff pause for ${targetNumber}.`;
      try { await sendBot(jid, confirmation); }
      catch (error) { console.error('[OWNER COMMAND]', error.message); }
      console.log(`[OWNER CONTROL] Resume ${targetNumber}: ${cleared ? 'pause cleared' : 'no active pause'}.`);
      return;
    }

    const activePause = store.getHumanPause(jid);
    if (activePause) {
      store.addMessage(jid, 'user', text);
      store.save();
      console.log(`[PAUSED] Saved customer message for ${customerPhone(jid)}; staff takeover is active.`);
      return;
    }
    if (detectHumanCommand(text) === 'human') {
      store.addMessage(jid, 'user', text);
      store.startHumanPause(jid, Number(process.env.HUMAN_PAUSE_MINUTES || 45));
      const reply = 'A member of our team will assist you. The automated assistant is paused for this conversation.';
      try { await sendBot(jid, reply); store.addMessage(jid, 'assistant', reply); store.save(); }
      catch (error) { console.error('[HUMAN REQUEST]', error.message); }
      await notifyManagement(`DOVE AI — HUMAN ASSISTANCE REQUEST\\nCustomer phone: ${customerPhone(jid)}\\nPlease take over this conversation.`);
      return;
    }
    queueIncoming(jid, text);
  }
});

const server = app.listen(PORT, HOST, () => {
  console.log(`\\n${BUSINESS_NAME}`);
  console.log(`Dove AI v1.9 server listening on port ${PORT}`);
  console.log('QR page: http://<THIS-DEVICE-LAN-IP>:' + PORT + '/qr');
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) console.log(`Network address (${name}): http://${item.address}:${PORT}/qr`);
    }
  }
  console.log('Keep Termux running while Dove AI is in use.\\n');
  void whatsapp.start();
  void discoverModels(true).then(models => {
    console.log(`[GEMINI] Discovered ${models.length} allowlisted model(s).`);
    if (!models.length) console.warn('[GEMINI] No allowlisted free-tier model is currently available.');
  }).catch(error => console.warn('[GEMINI MODEL DISCOVERY]', error.message));
});

process.on('SIGINT', () => { whatsapp.stop(); server.close(() => process.exit(0)); });
process.on('SIGTERM', () => { whatsapp.stop(); server.close(() => process.exit(0)); });
