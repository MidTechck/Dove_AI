export function detectHumanCommand(text) {
  const t = text.trim().toLowerCase();
  if (['/human', 'human', 'agent', 'speak to a person', 'talk to a person'].includes(t)) return 'human';
  return null;
}
export function shouldAlertLead(alert) { return Boolean(alert?.jid && alert?.text); }
export function classifyLead(text, facts) {
  const t = text.toLowerCase();
  if (/\b(ready to buy|ready to order|place an order|make payment|pay now|deposit|proceed|purchase today)\b/.test(t)) return 'high_intent';
  if (/\b(price|cost|budget|quote|quotation|buy|purchase|order|import|clear|hire|book|delivery)\b/.test(t) || Object.keys(facts).length >= 2) return 'qualified';
  return Object.keys(facts).length ? 'interested' : 'new';
}
