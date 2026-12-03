'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const rules = require('./rules.js');
const { parseCSV, classifyTopic, TOPICS, analyze, toReportCSV, SAMPLE_NOW, SAMPLE_CSV } = rules;

const HEADER = SAMPLE_CSV.split('\n')[0];
const NOW = Date.parse(SAMPLE_NOW);
const HOUR = 3600000;
const row = (id, hours, overrides = {}) => ({
  row: id, id: String(id), receivedAt: NOW - hours * HOUR, channel: 'email',
  name: 'Rae Stone', email: 'rae@example.com', phone: '', message: 'Checking in',
  status: 'open', ...overrides
});
const run = (rows, options) => analyze(rows, { now: SAMPLE_NOW, ...options });
const points = (item, code) => item.reasons.find(reason => reason.code === code)?.points;

function analyzeCustomerCSV(rows) {
  const csv = [HEADER, ...rows.map(([id, name, email, phone]) =>
    [id, '2026-11-30T16:00:00-05:00', 'email', name, email, phone, 'Checking in', 'open'].join(',')
  )].join('\n');
  const { contacts, errors } = parseCSV(csv);
  assert.deepEqual(errors, []);
  assert.equal(contacts.length, rows.length);
  return run(contacts);
}

test('loads as a classic script and exposes the same API as CommonJS', () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('./rules.js'), 'utf8'), context);
  assert.deepEqual(Object.keys(context.SecondAsk), Object.keys(rules));
  assert.equal(context.SecondAsk.classifyTopic('No heat'), 'emergency');
});

test('CSV handles reordered headers, quoted commas and newlines, doubled quotes, BOM and CRLF', () => {
  const input = '\uFEFFMESSAGE,PHONE,STATUS,EMAIL,CUSTOMER_NAME,CHANNEL,RECEIVED_AT,CONTACT_ID\r\n' +
    '"Hello, ""team""\r\nCan you help?",+1 (555) 010-0199,OPEN, RAE@example.com ,Rae Stone,SMS,2026-11-24T09:15:00-05:00,A\r\n' +
    '\r\nHi,5550199,Replied,,Rae,Call,2026-11-24T14:15:00Z,B\r\n';
  const { contacts, errors } = parseCSV(input);
  assert.deepEqual(errors, []);
  assert.deepEqual(contacts[0], {
    row: 2, id: 'A', receivedAt: Date.parse('2026-11-24T14:15:00Z'), channel: 'sms',
    name: 'Rae Stone', email: 'rae@example.com', phone: '5550100199',
    message: 'Hello, "team"\r\nCan you help?', status: 'open'
  });
  assert.equal(contacts[1].row, 4);
  assert.equal(contacts[1].phone, '5550199');
});

test('CSV rejects bad rows and returns one error for a missing header', () => {
  const result = parseCSV([
    HEADER,
    'too,few',
    'a,2026-02-29T00:00Z,email,Rae,a@example.com,,Hi,open',
    'b,2026-11-24T00:00,email,Rae,a@example.com,,Hi,open',
    'c,2026-11-24T00:00Z,pager,Rae,a@example.com,,Hi,open',
    'd,2026-11-24T00:00Z,email,Rae,a@example.com,,Hi,done',
    'e,2026-11-24T00:00Z,email,Rae,,123456,Hi,open',
    'f,2026-11-24T00:00Z,email,Rae,a@example.com,,bad"field,open',
    'g,2026-11-24T00:00Z,email,Rae,a@example.com,123456,Hi,open',
    'h,2026-11-24T00:00Z,email,Rae,a@example.com,,"unclosed'
  ].join('\n'));
  assert.deepEqual(result.errors.map(error => error.row), [2, 3, 4, 5, 6, 7, 8, 10]);
  assert.equal(result.errors[5].message, 'cannot identify customer');
  assert.deepEqual(result.contacts.map(contact => [contact.id, contact.phone]), [['g', '']]);
  const missing = parseCSV('message,email\nHello,a@example.com');
  assert.deepEqual(missing.contacts, []);
  assert.deepEqual(missing.errors.map(error => error.row), [1]);
});

test('classifies every topic in priority order', () => {
  const examples = [
    ['No HOT water and still leaking', 'emergency'],
    ['The same problem came back after the missed appointment', 'repeat_repair'],
    ['Technician never came. Can I get a refund?', 'no_show'],
    ['Double charge for the estimate', 'billing'],
    ['How much for a new tap?', 'quote'],
    ['Can you call me?', 'general']
  ];
  assert.deepEqual(Object.keys(TOPICS), examples.map(([, topic]) => topic));
  for (const [message, topic] of examples) assert.equal(classifyTopic(message), topic);
});

test('repeat and waiting points use inclusive tiers', () => {
  for (const [count, expected] of [[2, 30], [3, 45], [4, 60], [5, 60]]) {
    const { cases: [item] } = run(Array.from({ length: count }, (_, i) => row(i + 2, i)));
    assert.equal(points(item, 'REPEAT'), expected);
    assert.equal(item.level, expected >= 60 ? 'escalate' : 'watch');
  }
  for (const [hours, expected] of [[3.99, undefined], [4, 10], [23.99, 10], [24, 20], [71.99, 20], [72, 30]]) {
    const { cases: [item] } = run([row(2, hours + 1), row(3, hours)]);
    assert.equal(points(item, 'WAITING'), expected);
    assert.equal(item.hoursWaiting, Math.floor(hours));
  }
  const { cases: [replied] } = run([row(2, 100), row(3, 80, { status: 'replied' })]);
  assert.equal(replied.hoursWaiting, 0);
  assert.equal(points(replied, 'WAITING'), undefined);
});

test('distinct frustration tiers, churn signals, channel hopping, emergency and score cap', () => {
  for (const [message, expected] of [['again AGAIN', 5], ['again still', 10], ['again still nobody ignored', 15]]) {
    const { cases: [item] } = run([row(2, 2, { message }), row(3, 1, { message })]);
    assert.equal(points(item, 'FRUSTRATION'), expected);
  }
  for (const [message, channel] of [['I will cancel and call another company', 'email'], ['Checking in', 'review']]) {
    const { cases: [item] } = run([row(2, 2, { message, channel }), row(3, 1)]);
    assert.equal(points(item, 'CHURN_THREAT'), 20);
  }
  const { cases: [capped] } = run([
    row(2, 100, { message: 'No heat again and still waiting', channel: 'sms' }),
    row(3, 95, { message: 'No heat. Calling another company', channel: 'call' }),
    row(4, 90, { message: 'No heat', channel: 'form' }),
    row(5, 80, { message: 'No heat', channel: 'sms' })
  ]);
  assert.equal(capped.score, 100);
  assert.deepEqual(capped.channels, ['sms', 'call', 'form']);
  assert.deepEqual(Object.fromEntries(capped.reasons.map(reason => [reason.code, reason.points])), {
    REPEAT: 60, WAITING: 30, CHANNEL_HOP: 10, FRUSTRATION: 15, CHURN_THREAT: 20, EMERGENCY: 25
  });
});

test('window edges are inclusive and out-of-window contacts cannot bridge identities', () => {
  const day = 24 * HOUR;
  const rows = [
    row(2, 24), row(3, 0),
    row(4, 24 + 1 / HOUR, { phone: '5550100111' }),
    row(5, -1 / HOUR),
    row(6, 1, { email: '', phone: '5550100111' })
  ];
  assert.equal(rows[3].receivedAt, NOW + 1);
  assert.equal(rows[2].receivedAt, NOW - day - 1);
  const { cases: [item], summary } = run(rows, { windowDays: 1 });
  assert.deepEqual(item.contacts.map(contact => contact.row), [2, 3]);
  assert.equal(summary.contacts, 3);
  assert.equal(summary.customers, 2);
});

test('merges customers transitively through email and phone and never through name', () => {
  const { cases: [item], summary } = run([
    row(2, 3), row(3, 2, { phone: '5550100111' }),
    row(4, 1, { email: '', phone: '5550100111', name: 'Rae West', channel: 'sms' }),
    row(5, 0, { email: 'other@example.com', name: 'Rae West' })
  ]);
  assert.equal(summary.customers, 2);
  assert.deepEqual(item.contacts.map(contact => contact.row), [2, 3, 4]);
  assert.deepEqual(item.customer, { name: 'Rae West', email: 'rae@example.com', phone: '5550100111' });
});

test('links contacts whose email differs only in letter case or surrounding spaces', () => {
  const { cases, summary } = analyzeCustomerCSV([
    ['a', 'Rae Stone', 'rae@example.com', ''],
    ['b', 'Rae Stone', 'RAE@Example.COM', ''],
    ['c', 'Rae Stone', '  rae@example.com  ', '']
  ]);
  assert.equal(summary.customers, 1);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].customer.email, 'rae@example.com');
  assert.deepEqual(cases[0].contacts.map(contact => contact.id), ['a', 'b', 'c']);
});

test('links phone-only contacts across punctuation and country code formats', () => {
  const { cases, summary } = analyzeCustomerCSV([
    ['a', 'Rae Stone', '', '(614) 555-0101'],
    ['b', 'Rae Stone', '', '614-555-0101'],
    ['c', 'Rae Stone', '', '+1 614 555 0101'],
    ['d', 'Rae Stone', '', '1-614-555-0101']
  ]);
  assert.equal(summary.customers, 1);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].customer.phone, '6145550101');
  assert.deepEqual(cases[0].contacts.map(contact => contact.id), ['a', 'b', 'c', 'd']);
});

test('links a phone-only and an email-only contact through a later contact with both', () => {
  const firstContacts = [
    ['a', 'Rae Stone', '', '614-555-0101'],
    ['b', 'Rae Stone', 'rae@example.com', '']
  ];
  assert.equal(analyzeCustomerCSV(firstContacts).summary.customers, 2);

  const { cases, summary } = analyzeCustomerCSV([
    ...firstContacts,
    ['c', 'Rae Stone', 'rae@example.com', '614-555-0101']
  ]);
  assert.equal(summary.customers, 1);
  assert.equal(cases.length, 1);
  assert.deepEqual(cases[0].contacts.map(contact => contact.id), ['a', 'b', 'c']);
});

test('keeps customers with the same first name and different emails and phones separate', () => {
  const { cases, summary } = analyzeCustomerCSV([
    ['a', 'Rae Stone', 'rae.stone@example.com', '614-555-0101'],
    ['b', 'Rae West', 'rae.west@example.com', '614-555-0102']
  ]);
  assert.equal(summary.customers, 2);
  assert.deepEqual(cases, []);
});

test('keeps contacts with the same full name and no shared email or phone separate', () => {
  const { cases, summary } = analyzeCustomerCSV([
    ['a', 'Rae Stone', 'rae@example.com', ''],
    ['b', 'Rae Stone', '', '614-555-0101']
  ]);
  assert.equal(summary.customers, 2);
  assert.deepEqual(cases, []);
});

test('ignores a shared phone with fewer than seven digits when linking customers', () => {
  const { cases, summary } = analyzeCustomerCSV([
    ['a', 'Rae Stone', 'rae@example.com', '123-456'],
    ['b', 'Sam Reed', 'sam@example.com', '123-456']
  ]);
  assert.equal(summary.customers, 2);
  assert.deepEqual(cases, []);
});

test('merges two customers sharing one office phone number (known limitation)', () => {
  // Both customers merge because the shared office phone matches despite their different emails.
  const { cases, summary } = analyzeCustomerCSV([
    ['a', 'Rae Stone', 'rae@example.com', '614-555-0101'],
    ['b', 'Sam Reed', 'sam@example.com', '614-555-0101']
  ]);
  assert.equal(summary.customers, 1);
  assert.equal(cases.length, 1);
  assert.deepEqual(cases[0].contacts.map(contact => contact.id), ['a', 'b']);
});

test('skips resolved topics and applies both emergency eligibility and the score cutoff', () => {
  const emergency = { message: 'Gas smell' };
  const { cases, summary } = run([
    row(2, 8), row(3, 4, { status: 'resolved' }),
    row(4, 4, { ...emergency, email: 'a@example.com' }),
    row(5, 1, { ...emergency, email: 'b@example.com' }),
    row(6, 8, { ...emergency, email: 'c@example.com', status: 'replied' }),
    row(7, 80, { email: 'd@example.com' })
  ], { avgJobValue: 123 });
  assert.deepEqual(cases.map(item => item.id), ['case-4']);
  assert.equal(cases[0].score, 35);
  assert.equal(summary.oldestWaitHours, 4);
  assert.equal(run([]).summary.oldestWaitHours, 0);
});

test('drafts for every topic are plain, editable replies of 60 to 110 words', () => {
  for (const message of ['sewage', 'still leaking', 'no-show', 'invoice', 'price', 'checking']) {
    const { cases: [item] } = run([row(2, 2, { message }), row(3, 1, { message })]);
    const words = item.draft.trim().split(/\s+/).length;
    assert.ok(words >= 60 && words <= 110, `${item.topic}: ${words} words`);
    assert.match(item.draft, /^Hi Rae,/);
    assert.equal([...item.draft.matchAll(/\bsorry\b/gi)].length, 1);
    assert.match(item.draft, /You've had to contact us 2 times about this/);
    assert.equal([...item.draft.matchAll(/\[[^\]]+\]/g)].length, 1);
  }
});

test('case ordering uses score, then recency, with deterministic ties', () => {
  const rows = [
    row(3, 2), row(2, 2),
    row(4, 3, { email: 'b@example.com' }), row(5, 1, { email: 'b@example.com' }),
    row(6, 6, { email: 'c@example.com' }), row(7, 4, { email: 'c@example.com' }),
    row(8, 3, { email: 'd@example.com' }), row(9, 1, { email: 'd@example.com' })
  ];
  const result = run(rows);
  assert.deepEqual(result.cases.map(item => item.id), ['case-6', 'case-4', 'case-8', 'case-2']);
  assert.deepEqual(result.cases.at(-1).contacts.map(contact => contact.row), [2, 3]);
  assert.deepEqual(result, run([...rows].reverse()));
});

test('report escapes CSV, neutralizes each formula prefix and defaults to pending', () => {
  const { cases: [item] } = run([row(2, 2), row(3, 1)]);
  const header = 'case_id,customer,email,phone,topic,contacts,score,level,hours_waiting,reasons,decision,owner_note';
  assert.equal(toReportCSV([item]), header + '\r\ncase-2,Rae Stone,rae@example.com,,general,2,30,watch,1,REPEAT,pending,');
  for (const prefix of ['=', '+', '-', '@', '\t', '\r']) {
    const csv = toReportCSV([item], { [item.id]: { status: 'called', note: prefix + 'hi, "there"\nnext line' } });
    assert.ok(csv.endsWith(`,called,"'${prefix}hi, ""there""\nnext line"`));
  }
});

test('sample CSV produces four cases', () => {
  const { contacts } = parseCSV(SAMPLE_CSV);
  assert.equal(run(contacts).cases.length, 4);
});

test('sample delivers the exact summary and demo scenarios', () => {
  const { contacts, errors } = parseCSV(SAMPLE_CSV);
  assert.equal(contacts.length, 23);
  assert.deepEqual(errors, [{ row: 25, message: 'Invalid channel' }]);
  const { cases, summary } = run(contacts);
  assert.deepEqual(summary, {
    contacts: 22, customers: 15, cases: 4, escalate: 2, watch: 2,
    repeatContacts: 6, oldestWaitHours: 32, revenueAtRisk: 900
  });
  const emergency = cases.find(item => item.topic === 'emergency');
  assert.equal(emergency.level, 'escalate');
  assert.deepEqual(emergency.channels, ['sms', 'call', 'form']);
  const repeat = cases.find(item => item.topic === 'repeat_repair');
  assert.equal(repeat.level, 'escalate');
  assert.equal(points(repeat, 'CHURN_THREAT'), 20);
  const quote = cases.find(item => item.topic === 'quote');
  assert.deepEqual(quote.channels, ['email', 'sms']);
  assert.equal(quote.contacts[1].email, '');
  assert.ok(cases.every(item => item.topic !== 'billing'));
  assert.equal(run(contacts, { avgJobValue: 375 }).summary.revenueAtRisk, 750);
});
