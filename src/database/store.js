import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.data = { customers: {}, conversations: {}, leads: [], messages: [], humanPauses: {}, lastAlerts: {} };
    this.load();
  }
  load() {
    try {
      if (fs.existsSync(this.file)) this.data = { ...this.data, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch (err) { console.error('[STORE LOAD ERROR]', err.message); }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  ensureCustomer(jid, verifiedNumber = null) {
    if (!this.data.customers[jid]) this.data.customers[jid] = {
      jid, number: verifiedNumber || (String(jid).endsWith('@s.whatsapp.net') ? jid.split('@')[0].split(':')[0] : null), name: null, createdAt: Date.now(), preferences: {},
      memory: { facts: {}, preferences: {}, unresolvedQuestions: [], lastSummary: null },
      firstSeenAt: Date.now(), lastSeen: Date.now(), lastCustomerAt: null, lastAssistantAt: null
    };
    const customer = this.data.customers[jid];
    if (verifiedNumber) customer.number = String(verifiedNumber).replace(/\D/g, '').replace(/:\d+$/, '');
    customer.lastSeen = Date.now();
    customer.memory ||= { facts: {}, preferences: {}, unresolvedQuestions: [], lastSummary: null };
    customer.memory.facts ||= {};
    customer.memory.preferences ||= {};
    customer.memory.unresolvedQuestions ||= [];
    return customer;
  }
  getConversation(jid) {
    if (!this.data.conversations[jid]) this.data.conversations[jid] = {
      service: null, stage: 'new', leadStatus: 'new', facts: {}, pendingQuestions: [],
      lastAiReply: null, lastCustomerMessage: null, nextAction: 'identify_service',
      recentTemplates: [], updatedAt: Date.now()
    };
    return this.data.conversations[jid];
  }
  addMessage(jid, role, text, verifiedNumber = null) {
    this.ensureCustomer(jid, verifiedNumber);
    const c = this.getConversation(jid);
    this.data.messages.push({ jid, role, text, at: Date.now() });
    if (this.data.messages.length > 10000) this.data.messages.splice(0, 2000);
    const customer = this.ensureCustomer(jid);
    if (role === 'assistant') { c.lastAiReply = text; customer.lastAssistantAt = Date.now(); }
    if (role === 'human') { c.lastHumanReply = text; customer.lastAssistantAt = Date.now(); }
    if (role === 'user') {
      c.lastCustomerMessage = text;
      customer.lastCustomerAt = Date.now();
      customer.messageCount = (customer.messageCount || 0) + 1;
    }
    c.updatedAt = Date.now();
  }
  updateCustomerMemory(jid, patch = {}) {
    const customer = this.ensureCustomer(jid);
    const memory = customer.memory;
    if (patch.facts) Object.assign(memory.facts, patch.facts);
    if (patch.preferences) Object.assign(memory.preferences, patch.preferences);
    if (patch.unresolvedQuestions) memory.unresolvedQuestions = patch.unresolvedQuestions.slice(0, 12);
    if (patch.lastSummary !== undefined) memory.lastSummary = patch.lastSummary;
    memory.updatedAt = Date.now();
    this.save();
    return memory;
  }
  getCustomerMemory(jid) {
    const customer = this.ensureCustomer(jid);
    return customer.memory;
  }
  getRecentMessages(jid, limit = 20) { return this.data.messages.filter(m => m.jid === jid).slice(-limit); }
  startHumanPause(jid, minutes = 45) {
    const now = Date.now(), until = now + minutes * 60000;
    this.data.humanPauses[jid] = { startedAt: now, until, reason: 'human_message' };
    this.save();
    return until;
  }
  getHumanPause(jid) {
    const p = this.data.humanPauses[jid];
    if (!p) return null;
    if (p.until <= Date.now()) { delete this.data.humanPauses[jid]; this.save(); return null; }
    return p;
  }
  clearHumanPause(jid) {
    const existed = Boolean(this.data.humanPauses[jid]);
    delete this.data.humanPauses[jid];
    if (existed) this.save();
    return existed;
  }

  listActiveHumanPauses() {
    const now = Date.now();
    const active = [];
    for (const [jid, pause] of Object.entries(this.data.humanPauses || {})) {
      if (!pause || pause.until <= now) {
        delete this.data.humanPauses[jid];
        continue;
      }
      const customer = this.data.customers[jid] || { jid, number: String(jid).endsWith('@s.whatsapp.net') ? jid.split('@')[0].split(':')[0] : null, name: null };
      const conversation = this.data.conversations[jid] || {};
      active.push({
        jid, number: customer.number || null, name: customer.name || null,
        startedAt: pause.startedAt, until: pause.until, reason: pause.reason || 'staff_takeover',
        lastMessage: conversation.lastHumanReply || conversation.lastCustomerMessage || ''
      });
    }
    this.save();
    return active.sort((a, b) => a.until - b.until);
  }
  listCustomers(limit = 100) {
    return Object.values(this.data.customers || {})
      .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0))
      .slice(0, limit)
      .map(c => ({
        jid: c.jid, number: c.number, name: c.name || null,
        lastSeen: c.lastSeen || c.firstSeenAt || null,
        messageCount: c.messageCount || 0,
        lastMessage: this.getRecentMessages(c.jid, 1)[0]?.text || ''
      }));
  }
  getOwnerChat(limit = 40) {
    return (this.data.ownerChat || []).slice(-limit);
  }
  addOwnerChat(role, text) {
    this.data.ownerChat ||= [];
    const item = { role, text: String(text).slice(0, 2000), at: Date.now() };
    this.data.ownerChat.push(item);
    if (this.data.ownerChat.length > 500) this.data.ownerChat.splice(0, 100);
    this.save();
    return item;
  }

  addLead(lead) {
    const item = { id: `lead_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, createdAt: Date.now(), ...lead };
    this.data.leads.push(item); return item;
  }
}
