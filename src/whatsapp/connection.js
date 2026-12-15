import fs from 'node:fs/promises';
import pino from 'pino';

export class WhatsAppConnection {
  constructor({ authDir, onStatus, onMessage, onHumanMessage, onSend }) {
    this.authDir = authDir;
    this.onStatus = onStatus;
    this.onMessage = onMessage;
    this.onHumanMessage = onHumanMessage;
    this.onSend = onSend;
    this.socket = null;
    this.starting = false;
    this.reconnectTimer = null;
    this.qrWatchdog = null;
    this.stopped = false;
    this.generation = 0;
    this.lastQrAt = null;
    this.lastQrText = null;
    this.attempt = 0;
    this.manualRestart = false;
    this.lastBaileys = null;
    this.connectedAt = 0;
  }

  clearTimers() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.qrWatchdog) clearTimeout(this.qrWatchdog);
    this.reconnectTimer = null;
    this.qrWatchdog = null;
  }

  publish(status, message, extra = {}) {
    this.onStatus({ status, message, qr: null, ...extra });
  }

  armQrWatchdog(generation) {
    if (this.qrWatchdog) clearTimeout(this.qrWatchdog);
    this.qrWatchdog = setTimeout(() => {
      if (this.stopped || generation !== this.generation || this.socket?.user || this.lastQrAt) return;
      console.warn('[WHATSAPP] No QR was emitted within 30 seconds.');
      this.publish('error', 'WhatsApp has not provided a QR code yet. Retrying the connection automatically.');
      this.restartSocket(1200, 'QR generation timeout');
    }, 30000);
  }

  async start() {
    if (this.starting || this.stopped) return;
    this.starting = true;
    const generation = ++this.generation;
    this.lastQrAt = null;
    this.lastQrText = null;
    this.publish('starting', 'Starting WhatsApp connection…');

    try {
      const baileys = this.lastBaileys || await import('@whiskeysockets/baileys');
      this.lastBaileys = baileys;
      const makeWASocket = baileys.default;
      const { state, saveCreds } = await baileys.useMultiFileAuthState(this.authDir);
      if (this.stopped || generation !== this.generation) return;

      const socket = makeWASocket({
        auth: state,
        logger: pino({ level: process.env.LOG_LEVEL || 'silent' }),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 25000,
        defaultQueryTimeoutMs: 25000,
        keepAliveIntervalMs: 15000
      });
      this.socket = socket;
      this.armQrWatchdog(generation);
      socket.ev.on('creds.update', saveCreds);

      socket.ev.on('connection.update', async update => {
        if (this.stopped || generation !== this.generation || this.socket !== socket) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.lastQrAt = Date.now();
          this.lastQrText = qr;
          if (this.qrWatchdog) clearTimeout(this.qrWatchdog);
          this.qrWatchdog = null;
          this.attempt = 0;
          this.publish('qr', 'New WhatsApp QR code ready. Scan it using Linked Devices.', { qr });
        }

        if (connection === 'connecting' && !qr) {
          this.publish('connecting', 'Connecting to WhatsApp…');
        }

        if (connection === 'open') {
          this.clearTimers();
          this.connectedAt = Date.now();
          this.attempt = 0;
          this.publish('connected', 'WhatsApp connected. James is ready.');
          console.log('[WHATSAPP] Connected.');
        }

        if (connection === 'close') {
          this.clearTimers();
          const code = lastDisconnect?.error?.output?.statusCode;
          this.socket = null;

          if (this.manualRestart) {
            this.manualRestart = false;
            return;
          }

          if (code === baileys.DisconnectReason.loggedOut || code === 401) {
            console.warn('[WHATSAPP] Linked session is no longer authorised. Clearing only WhatsApp auth and requesting a fresh QR.');
            await this.resetAuthAndPair('WhatsApp was unlinked. Preparing a fresh QR code.');
            return;
          }

          if (code === baileys.DisconnectReason.restartRequired) {
            this.publish('connecting', 'WhatsApp requested a connection restart. Reconnecting…');
            this.scheduleReconnect(500);
          } else {
            this.publish('disconnected', `WhatsApp disconnected${code ? ` (code ${code})` : ''}. Trying to restore the saved session…`);
            this.scheduleReconnect(1800);
          }
        }
      });

      socket.ev.on('messages.upsert', async ({ messages, type }) => {
        // Only live notifications are actionable. History/appended messages must
        // never trigger a staff takeover or an automated customer reply.
        if (this.stopped || generation !== this.generation || type !== 'notify') return;
        for (const message of messages || []) {
          const jid = message.key?.remoteJid;
          if (!jid || !message.message || jid.endsWith('@g.us') || jid === 'status@broadcast') continue;
          if (message.messageStubType || message.key?.remoteJid?.endsWith('@broadcast')) continue;

          // WhatsApp may address a direct chat by an opaque @lid identifier.
          // Keep that JID for message routing, but store a phone number only
          // when WhatsApp supplies a verified PN alternate or cached mapping.
          let verifiedPhoneNumber = null;
          const remoteAlt = String(message.key?.remoteJidAlt || '');
          if (remoteAlt.endsWith('@s.whatsapp.net')) {
            verifiedPhoneNumber = remoteAlt.split('@')[0].split(':')[0];
          } else if (String(jid).endsWith('@s.whatsapp.net')) {
            verifiedPhoneNumber = String(jid).split('@')[0].split(':')[0];
          } else if (String(jid).endsWith('@lid')) {
            try {
              const mapped = await socket.signalRepository?.lidMapping?.getPNForLID?.(jid);
              if (String(mapped || '').endsWith('@s.whatsapp.net')) {
                verifiedPhoneNumber = String(mapped).split('@')[0].split(':')[0];
              }
            } catch (error) {
              console.warn('[WHATSAPP] Could not resolve LID to a phone number:', error.message);
            }
          }

          if (message.key.fromMe) {
            const body = message.message.conversation ||
              message.message.extendedTextMessage?.text ||
              message.message.imageMessage?.caption ||
              message.message.videoMessage?.caption ||
              message.message.documentMessage?.caption || '';
            const stamp = Number(message.messageTimestamp || 0) * 1000;

            // Baileys may emit account-history notifications as messages.upsert.
            // Accept staff takeover only for real text sent after this socket
            // became connected, and never for old/synchronised outbound records.
            const ageMs = Date.now() - stamp;
            if (!body.trim() || !stamp || !this.connectedAt ||
                stamp < this.connectedAt - 2000 || ageMs < -30000 || ageMs > 120000) {
              continue;
            }
            this.onHumanMessage(jid, message, verifiedPhoneNumber);
            continue;
          }
          await this.onMessage(jid, message, verifiedPhoneNumber);
        }
      });
    } catch (error) {
      if (generation !== this.generation || this.stopped) return;
      console.error('[WHATSAPP START ERROR]', error);
      this.publish('error', `WhatsApp startup error: ${error.message}`);
      this.scheduleReconnect(5000);
    } finally {
      this.starting = false;
    }
  }

  scheduleReconnect(delay) {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.start();
    }, delay);
  }

  async restartSocket(delay = 500, reason = 'restart requested') {
    if (this.stopped || this.reconnectTimer) return;
    console.log('[WHATSAPP] Restarting socket:', reason);
    const old = this.socket;
    this.socket = null;
    this.generation++;
    this.clearTimers();
    try { old?.end(new Error(reason)); } catch {}
    this.scheduleReconnect(delay);
  }

  async resetAuthAndPair(message = 'Preparing a fresh WhatsApp pairing session.') {
    if (this.stopped) return { ok: false, message: 'Dove AI is stopped.' };
    this.generation++;
    this.clearTimers();
    const old = this.socket;
    this.socket = null;
    try { old?.end(new Error('WhatsApp authentication reset')); } catch {}
    try {
      await fs.rm(this.authDir, { recursive: true, force: true });
      await fs.mkdir(this.authDir, { recursive: true });
      this.attempt = 0;
      this.publish('starting', message);
      await this.start();
      return { ok: true, message: 'Fresh pairing started. The QR page will display the new code automatically.' };
    } catch (error) {
      this.publish('error', `Could not prepare fresh pairing: ${error.message}`);
      return { ok: false, message: error.message };
    }
  }

  async sendText(jid, text) {
    if (!this.socket?.user) throw new Error('WhatsApp is not connected.');
    const sent = await this.socket.sendMessage(jid, { text });
    this.onSend(sent);
    return sent;
  }

  async composing(jid, state) {
    if (this.socket?.user) {
      try { await this.socket.sendPresenceUpdate(state, jid); } catch {}
    }
  }

  async read(messageKey) {
    if (this.socket?.user) {
      try { await this.socket.readMessages([messageKey]); } catch {}
    }
  }

  async reconnect() {
    if (this.socket?.user) return { ok: false, message: 'WhatsApp is already connected. No new QR is needed.' };
    if (this.starting) return { ok: false, message: 'Connection is already starting. Please wait for its status update.' };
    this.clearTimers();
    const old = this.socket;
    this.socket = null;
    this.generation++;
    try { old?.end(new Error('Manual reconnect requested')); } catch {}
    this.publish('connecting', 'Reconnecting with the saved WhatsApp session…');
    this.scheduleReconnect(250);
    return { ok: true, message: 'Reconnect requested. Existing WhatsApp credentials and customer data are being preserved.' };
  }

  async pairNewDevice() {
    return this.resetAuthAndPair('Starting a new WhatsApp device-linking session. Customer records will be preserved.');
  }

  stop() {
    this.stopped = true;
    this.generation++;
    this.clearTimers();
    try { this.socket?.end(new Error('Dove AI stopped')); } catch {}
    this.socket = null;
  }

  get connected() { return Boolean(this.socket?.user); }
}
