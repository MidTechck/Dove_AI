import { classifyLead } from '../sales/pipeline.js';

const SERVICES = [
  ['vehicle_import', /\b(import|importing|source|sourcing|japan|dubai|singapore|south africa|toyota|nissan|honda|mazda|subaru|harrier|fielder|hilux|land cruiser)\b/i],
  ['clearing', /\b(clear|clearing|customs|forwarding|border|duty|zra|change of ownership)\b/i],
  ['car_hire', /\b(hire|rent|rental|car hire)\b/i],
  ['cargo', /\b(cargo|container|shipment|shipping|freight)\b/i],
  ['truck', /\b(truck|loading|offloading|haulage)\b/i]
];
const GREETING = /^(hi|hello|hey|good morning|good afternoon|good evening|how are you)[.! ]*$/i;
const THANKS = /\b(thanks|thank you|cheers|that's all|thats all|ok thanks|okay thanks)\b/i;
const NOT_INTERESTED = /\b(i don't need|i do not need|not interested|no thanks|don't need anything|do not need anything)\b/i;

function serviceFor(text, old) { return SERVICES.find(x => x[1].test(text))?.[0] || old || null; }
function extractFacts(text, previous = {}) {
  const f = { ...previous };
  const model = text.match(/\b(toyota harrier|harrier|land cruiser|hilux|fielder|premio|axio|nissan x-trail|mazda cx-5|subaru forester|honda vezel|lexus rx)\b/i);
  if (model) f.vehicle = model[0];
  const country = text.match(/\b(japan|dubai|singapore|south africa)\b/i);
  if (country) f.sourceCountry = country[0];
  const year = text.match(/\b(199\d|20[0-3]\d)\b/);
  if (year) f.year = year[0];
  const place = text.match(/\b(lusaka|kapiri mposhi|kitwe|ndola|livingstone|nakonde|chirundu|solwezi|mpika|chipata)\b/i);
  if (place) f.destination = place[0];
  const name = text.match(/\bmy name is\s+([a-z][a-z '-]{1,40})\b/i);
  if (name) f.name = name[1].trim().replace(/[.!?]+$/, '');
  const money = text.match(/\b(?:k|kwacha|zmw)\s?([\d,]+(?:\.\d+)?)\b|\b([\d,]+(?:\.\d+)?)\s?(?:kwacha|zmw)\b/i);
  if (money) { f.budget = (money[1] || money[2]).replace(/,/g, ''); f.budgetCurrency = 'ZMW'; }
  if (/\b(suv|sport utility)\b/i.test(text)) f.bodyType = 'SUV';
  if (/\b(sedan|saloon)\b/i.test(text)) f.bodyType = 'sedan';
  if (/\b(hatchback)\b/i.test(text)) f.bodyType = 'hatchback';
  return f;
}
function localReply(text, customer, conversation, returning) {
  const t = text.trim().toLowerCase();
  if (/^(what('?s| is) your name|who are you|your name)[?!. ]*$/i.test(t)) {
    return "I'm James. I assist customers here at Dove Car Dealership. What can I help with?";
  }
  if (GREETING.test(text.trim())) {
    if (returning) {
      const name = customer.name ? `, ${customer.name}` : '';
      const previousService = conversation.service ? ` We previously discussed your ${conversation.service.replaceAll('_', ' ')} enquiry.` : '';
      return `Welcome back${name}.${previousService} What would you like to continue with?`;
    }
    return "Hi, welcome to Dove. I'm James. What are you looking for?";
  }
  if (NOT_INTERESTED.test(t)) {
    conversation.stage = 'closed';
    return "No problem. Thanks for considering Dove. You're welcome to contact us anytime.";
  }
  if (THANKS.test(t) && !/\?/.test(t)) {
    conversation.stage = 'closing';
    return "You're welcome. Have a good day.";
  }
  if (/\b(stock|available cars|cars available|in stock|have cars|what cars)\b/i.test(t))
    return "I'll need the team to confirm current stock. Is there a particular vehicle you're looking for?";
  if (/\b(what services|which services|services do you offer|what do you do)\b/i.test(t))
    return 'We assist with vehicle imports, clearing and forwarding, cargo, truck loading and car hire. Which service are you interested in?';
  if (/\b(do you|can you|does dove).*(clear|clearing|forwarding)\b/i.test(t))
    return 'Yes, we handle vehicle clearing and forwarding. Is the vehicle already in Zambia?';
  if (/\b(car hire|hire a car|rent a car|vehicle rental)\b/i.test(t))
    return "We handle car-hire enquiries. What vehicle do you need, and for which dates? Our team will confirm availability and rates.";
  if (/\b(price|cost|how much|quotation|quote|duty|tax|delivery time|how long|weeks)\b/i.test(t))
    return "I don't have confirmed figures for that. Our team will need to check and get back to you.";
  return null;
}

export function processCustomerMessage(store, jid, text) {
  const customer = store.ensureCustomer(jid);
  const conversation = store.getConversation(jid);
  const previousCustomerAt = customer.lastCustomerAt || null;
  const returning = Boolean(previousCustomerAt && Date.now() - previousCustomerAt > 6 * 60 * 60 * 1000);
  store.addMessage(jid, 'user', text);

  const memory = store.getCustomerMemory(jid);
  const facts = extractFacts(text, { ...(memory.facts || {}), ...(conversation.facts || {}) });
  const service = serviceFor(text, conversation.service);
  conversation.facts = facts;
  if (service) conversation.service = service;
  if (facts.name) customer.name = facts.name;
  customer.preferences = { ...(customer.preferences || {}), ...facts };
  store.updateCustomerMemory(jid, { facts, preferences: customer.preferences });

  const reply = localReply(text, customer, conversation, returning);
  const leadStatus = classifyLead(text, facts);
  conversation.leadStatus = leadStatus;
  if (conversation.stage !== 'closed' && service) conversation.stage = 'engaged';
  conversation.nextAction = service ? 'continue_current_enquiry' : 'respond_in_context';
  conversation.updatedAt = Date.now();

  if (['qualified', 'high_intent'].includes(leadStatus)) {
    const existing = store.data.leads.find(l => l.jid === jid && !['closed', 'lost'].includes(l.status));
    if (!existing) store.addLead({ jid, number: customer.number, service, facts, status: leadStatus, lastMessage: text });
    else Object.assign(existing, { service, facts, status: leadStatus, lastMessage: text, updatedAt: Date.now() });
  }
  store.save();

  let leadAlert = null;
  if (leadStatus === 'high_intent' || (leadStatus === 'qualified' && text.includes('?'))) {
    leadAlert = { jid, text: `DOVE AI — CUSTOMER ENQUIRY\nCustomer: ${customer.name || customer.number}\nService: ${service || 'General enquiry'}\nLead status: ${leadStatus}\nDetails: ${JSON.stringify(facts)}\nLatest message: ${text}` };
  }
  return { kind: 'reply', reply, needsAI: !reply, service, facts, leadAlert, returning };
}
