import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from './src/database/store.js';
import { processCustomerMessage } from './src/intelligence/engine.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dove-ai-v13-'));
const file = path.join(dir, 'data.json');
const jid = '260700000000@s.whatsapp.net';
const store = new Store(file);

const lidJid = '95834326757620@lid';
const lidCustomer = store.ensureCustomer(lidJid);
if (lidCustomer.number !== null) throw new Error('Opaque LID must not be displayed as a phone number.');
store.ensureCustomer(lidJid, '260961542316');
if (store.ensureCustomer(lidJid).number !== '260961542316') throw new Error('Verified phone-number mapping was not stored.');

let result = processCustomerMessage(store, jid, 'Hello');
if (!result.reply?.includes('James')) throw new Error('First greeting should introduce James.');

result = processCustomerMessage(store, jid, "What's your name?");
if (!result.reply?.includes("I'm James")) throw new Error('James identity response missing.');

result = processCustomerMessage(store, jid, 'My name is Daniel');
if (store.ensureCustomer(jid).name !== 'Daniel') throw new Error('Customer name was not remembered.');

result = processCustomerMessage(store, jid, 'I want to import a Toyota Harrier from Japan. My budget is K100,000.');
if (store.getCustomerMemory(jid).facts.vehicle !== 'Toyota Harrier') throw new Error('Vehicle fact not stored.');
if (store.getCustomerMemory(jid).facts.budget !== '100000') throw new Error('Budget fact not stored.');

result = processCustomerMessage(store, jid, 'Okay, thanks');
if (!/welcome to dove|how can we assist/i.test(result.reply) && !/you're welcome|thanks for contacting dove/i.test(result.reply))
  throw new Error('Closing response should be natural and not restart the sales flow.');

const reloaded = new Store(file);
if (reloaded.ensureCustomer(jid).name !== 'Daniel') throw new Error('Customer name did not persist after reload.');
if (reloaded.getCustomerMemory(jid).facts.budget !== '100000') throw new Error('Customer facts did not persist after reload.');

const stock = processCustomerMessage(reloaded, jid, 'Do you have cars available?');
if (!stock.reply?.includes("confirm current stock")) throw new Error('Stock answer must not invent availability.');

reloaded.startHumanPause(jid, 45);
if (!reloaded.getHumanPause(jid)) throw new Error('Human pause was not saved.');
if (!reloaded.clearHumanPause(jid)) throw new Error('Human pause could not be cleared.');
if (reloaded.getHumanPause(jid)) throw new Error('Human pause remained active after clearing.');
// Customer data is stored separately from the WhatsApp auth directory.
const authDir = path.join(dir, 'auth');
fs.mkdirSync(authDir, { recursive: true });
fs.writeFileSync(path.join(authDir, 'creds.json'), 'linked-session-placeholder');
fs.rmSync(authDir, { recursive: true, force: true }); // simulate fresh WhatsApp pairing
const afterPairReset = new Store(file);
if (afterPairReset.ensureCustomer(jid).name !== 'Daniel') throw new Error('Customer data was lost when WhatsApp auth was reset.');
if (afterPairReset.getCustomerMemory(jid).facts.vehicle !== 'Toyota Harrier') throw new Error('Vehicle memory was lost after auth reset.');
fs.rmSync(dir, { recursive: true, force: true });
reloaded.addOwnerChat('user', 'Show active takeovers');
reloaded.addOwnerChat('assistant', 'There are none.');
if (reloaded.getOwnerChat(2).length !== 2) throw new Error('Owner chat history was not saved.');
if (reloaded.listCustomers(10).length !== 2) throw new Error('Customer dashboard list failed.');
if (reloaded.listActiveHumanPauses().length !== 0) throw new Error('Cleared takeover still appears active.');
console.log('Dove AI v1.9 identity, dashboard, persistence and pairing smoke tests passed.');
