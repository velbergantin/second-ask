(function () {
  'use strict';

  const HEADERS = 'contact_id,received_at,channel,customer_name,email,phone,message,status'.split(',');
  const CHANNELS = ['email', 'form', 'sms', 'call', 'review'];
  const STATUSES = ['open', 'replied', 'resolved'];
  const HOUR = 3600000;

  function csvRecords(text) {
    text = text.replace(/^\uFEFF/, '');
    const records = [];
    let fields = [], field = '', state = 'start', invalid = false, hasContent = false;
    for (let i = 0; i <= text.length; i++) {
      const char = text[i];
      if (state === 'quoted' && char !== undefined) {
        if (char !== '"') field += char;
        else if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else state = 'closed';
      } else if (char === undefined || char === '\r' || char === '\n') {
        if (hasContent) records.push({ fields: [...fields, field], invalid: invalid || state === 'quoted' });
        else if (char !== undefined) records.push(null);
        if (char === '\r' && text[i + 1] === '\n') i++;
        fields = [];
        field = '';
        state = 'start';
        invalid = hasContent = false;
      } else {
        hasContent = true;
        if (char === ',') {
          fields.push(field);
          field = '';
          state = 'start';
        } else if (char === '"' && state === 'start') {
          state = 'quoted';
        } else {
          if (state === 'closed' || char === '"') invalid = true;
          field += char;
          state = 'plain';
        }
      }
    }
    return records;
  }

  function timestamp(value) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-4]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/i.exec(value);
    if (!parts) return NaN;
    const [, year, month, day] = parts;
    const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
    if (calendar.getUTCDate() !== Number(day)) return NaN;
    return Date.parse(value);
  }

  function parseCSV(text) {
    const result = { contacts: [], errors: [] };
    const records = csvRecords(text);
    const header = records.shift();
    const columns = header?.fields.map(value => value.trim().toLowerCase()) ?? [];
    const indexes = HEADERS.map(key => columns.indexOf(key));
    if (!header || header.invalid || indexes.includes(-1) ||
        HEADERS.some(key => columns.indexOf(key) !== columns.lastIndexOf(key))) {
      result.errors.push({ row: 1, message: 'Missing or invalid required header' });
      return result;
    }

    records.forEach((record, index) => {
      const row = index + 2;
      if (!record || (!record.invalid && record.fields.length === 1 && !record.fields[0].trim())) return;
      const error = message => result.errors.push({ row, message });
      if (record.invalid) return error('Malformed CSV field');
      if (record.fields.length !== columns.length) return error('Wrong column count');
      const [id, date, source, name, address, number, message, state] =
        indexes.map(i => record.fields[i]);
      const receivedAt = timestamp(date.trim());
      const channel = source.trim().toLowerCase();
      const status = state.trim().toLowerCase();
      const email = address.trim().toLowerCase();
      const digits = number.replace(/\D/g, '');
      const phone = digits.length >= 7 ? digits.slice(-10) : '';
      if (!Number.isFinite(receivedAt)) return error('Invalid received_at');
      if (!CHANNELS.includes(channel)) return error('Invalid channel');
      if (!STATUSES.includes(status)) return error('Invalid status');
      if (!email && !phone) return error('cannot identify customer');
      result.contacts.push({ row, id, receivedAt, channel, name: name.trim(), email, phone, message, status });
    });
    return result;
  }

  const TOPICS = {
    emergency: [/\b(?:flood(?:s|ed|ing)?|burst pipes?|no heat|no hot water|gas smell|smell(?:s|ing)? (?:of )?gas|sewage)\b/i],
    repeat_repair: [/\b(?:same (?:problem|issue) (?:came|is|has come) back|still (?:leaking|not working)|fixed last week)\b/i],
    no_show: [/\b(?:(?:missed|late) (?:\w+ )?appointment|appointment (?:was )?(?:missed|late)|(?:technician |tech )?never (?:came|showed(?: up)?)|no[ -]show|reschedul\w*)\b/i],
    billing: [/\b(?:charg(?:e|ed|es|ing)|invoices?|refund\w*|overcharg\w*|double[ -]charg\w*)\b/i],
    quote: [/\b(?:estimates?|quotes?|prices?|how much)\b/i],
    general: []
  };

  function classifyTopic(message) {
    return Object.keys(TOPICS).find(topic => TOPICS[topic].some(pattern => pattern.test(message))) ?? 'general';
  }

  const FRUSTRATION = [/\bagain\b/i, /\bstill\b/i, /\bthird time\b/i, /\bnobody\b/i,
    /\bno one\b/i, /\bignored\b/i, /\bridiculous\b/i, /\bwaiting\b/i, /\bunacceptable\b/i];
  const CHURN = /\b(?:cancel\w*|refund\w*|another company|competitors?|reviews?|yelp|bbb|(?:1|one)[ -]star|lawyers?)\b/i;

  const NEXT_STEP = {
    emergency: 'I’ll ask our dispatch team to call you at [time] to assess the urgency and coordinate service.',
    repeat_repair: 'I’ll ask our service lead to call you at [time] to review the previous repair and discuss a follow-up visit.',
    no_show: 'I’ll have our scheduler call you at [time] to confirm a new appointment that works for you.',
    billing: 'I’ll have our billing team call you at [time] to go through the charges with you.',
    quote: 'I’ll have our estimator call you at [time] to go over the work you need and the information we need for a quote.',
    general: 'I’ll have our service coordinator call you at [time] to go over what happened and make sure your concern reaches the right person.'
  };

  function draftReply(name, count, topic) {
    const firstName = name.replace(/[\[\]]/g, '').split(/\s+/)[0] || 'there';
    const outreach = count === 1
      ? "You've had to contact us once about this."
      : `You've had to contact us ${count} times about this.`;
    return `Hi ${firstName}, I’m sorry this is still unresolved. ${outreach} Thank you for taking the time to let us know what’s happening. ${NEXT_STEP[topic]} I’ll share the details you’ve already provided with the team so they can pick up where you left off.`;
  }

  function analyze(contacts, { now, windowDays = 14, avgJobValue = 450 }) {
    const end = new Date(now).getTime();
    const start = end - windowDays * 24 * HOUR;
    const active = contacts.filter(contact => contact.receivedAt >= start && contact.receivedAt <= end)
      .sort((a, b) => a.receivedAt - b.receivedAt || a.row - b.row);
    const parents = active.map((_, index) => index);
    function root(index) {
      while (parents[index] !== index) {
        parents[index] = parents[parents[index]];
        index = parents[index];
      }
      return index;
    }
    const identities = new Map();
    active.forEach((contact, index) => {
      for (const key of ['email', 'phone']) {
        if (!contact[key]) continue;
        const identity = `${key}:${contact[key]}`;
        if (identities.has(identity)) parents[root(index)] = root(identities.get(identity));
        else identities.set(identity, index);
      }
    });
    const customers = new Map();
    active.forEach((contact, index) => {
      const id = root(index);
      if (!customers.has(id)) customers.set(id, []);
      customers.get(id).push(contact);
    });

    const cases = [];
    for (const group of customers.values()) {
      const customer = { name: '', email: '', phone: '' };
      const topics = new Map();
      for (const contact of group) {
        for (const key of Object.keys(customer)) if (contact[key]) customer[key] = contact[key];
        const topic = classifyTopic(contact.message);
        if (!topics.has(topic)) topics.set(topic, []);
        topics.get(topic).push(contact);
      }
      for (const [topic, history] of topics) {
        const count = history.length;
        const first = history[0];
        const latest = history[count - 1];
        const open = latest.status === 'open';
        if (latest.status === 'resolved' || (count === 1 && !(open && topic === 'emergency'))) continue;
        const hoursWaiting = open ? Math.floor((end - latest.receivedAt) / HOUR) : 0;
        const channels = [...new Set(history.map(contact => contact.channel))];
        const reasons = [];
        const add = (code, points, text) => reasons.push({ code, points, text });
        if (count > 1) add('REPEAT', Math.min(count, 4) * 15, `The customer contacted you ${count} times about this.`);
        if (hoursWaiting >= 4) {
          const points = hoursWaiting >= 72 ? 30 : hoursWaiting >= 24 ? 20 : 10;
          add('WAITING', points, `The latest contact has been open for ${hoursWaiting} hours.`);
        }
        if (channels.length > 1) {
          add('CHANNEL_HOP', 10, `The customer reached out through ${channels.length} channels: ${channels.join(', ')}.`);
        }
        const frustration = FRUSTRATION.filter(pattern => history.some(contact => pattern.test(contact.message))).length;
        if (frustration) {
          add('FRUSTRATION', Math.min(frustration, 3) * 5, `The messages contain ${frustration} distinct ${frustration === 1 ? 'sign' : 'signs'} of frustration.`);
        }
        if (history.some(contact => contact.channel === 'review' || CHURN.test(contact.message))) {
          add('CHURN_THREAT', 20, 'A message or review suggests the customer may leave or escalate their complaint.');
        }
        if (topic === 'emergency') add('EMERGENCY', 25, 'The customer reported an urgent service problem.');
        const score = Math.min(100, reasons.reduce((total, reason) => total + reason.points, 0));
        if (score < 30) continue;
        cases.push({
          id: `case-${first.row}`, customer, topic, contacts: history, score,
          level: score >= 60 ? 'escalate' : 'watch', reasons, hoursWaiting, channels,
          firstAt: first.receivedAt, lastAt: latest.receivedAt, draft: draftReply(customer.name, count, topic)
        });
      }
    }

    cases.sort((a, b) => b.score - a.score || b.lastAt - a.lastAt || a.contacts[0].row - b.contacts[0].row);
    const escalate = cases.filter(item => item.level === 'escalate').length;
    return {
      cases,
      summary: {
        contacts: active.length, customers: customers.size, cases: cases.length, escalate,
        watch: cases.length - escalate,
        repeatContacts: cases.reduce((total, item) => total + item.contacts.length - 1, 0),
        oldestWaitHours: cases.reduce((max, item) => Math.max(max, item.hoursWaiting), 0),
        revenueAtRisk: Math.round(escalate * avgJobValue)
      }
    };
  }

  function toReportCSV(cases, decisions = {}) {
    const header = 'case_id,customer,email,phone,topic,contacts,score,level,hours_waiting,reasons,decision,owner_note';
    const rows = cases.map(item => {
      const { name, email, phone } = item.customer;
      const decision = decisions[item.id];
      return [item.id, name, email, phone, item.topic, item.contacts.length, item.score, item.level,
        item.hoursWaiting, item.reasons.map(reason => reason.code).join('; '),
        decision?.status ?? 'pending', decision?.note ?? ''].map(value => {
        let cell = String(value);
        if (/^[=+\-@\t\r]/.test(cell)) cell = "'" + cell;
        return /[",\r\n]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell;
      }).join(',');
    });
    return [header, ...rows].join('\r\n');
  }

  const SAMPLE_NOW = '2026-11-30T17:00:00-05:00';
  const SAMPLE_CSV = `contact_id,received_at,channel,customer_name,email,phone,message,status
1,2026-11-28T08:00:00-05:00,sms,Maya Ortiz,,555-010-0101,No heat since last night.,open
2,2026-11-28T12:00:00-05:00,call,Maya Ortiz,maya@example.com,555-010-0101,Still no heat. Can someone call?,open
3,2026-11-29T09:00:00-05:00,form,Maya Ortiz,maya@example.com,,No heat again and nobody is picking up.,open
4,2026-11-24T10:00:00-05:00,email,Theo Green,theo@example.com,555-010-0102,Kitchen tap is still leaking.,open
5,2026-11-26T11:00:00-05:00,sms,Theo Green,,555-010-0102,You fixed last week but the drip is back.,open
6,2026-11-29T10:00:00-05:00,review,Theo Green,theo@example.com,,Still leaking. Going with another company.,open
7,2026-11-27T10:00:00-05:00,email,Ivy Chen,ivy@example.com,555-010-0103,Could you send an estimate for a new tap?,replied
8,2026-11-30T16:00:00-05:00,sms,Ivy Chen,,555-010-0103,Any idea how much for that tap?,open
9,2026-11-26T13:00:00-05:00,email,Omar Hall,omar@example.com,555-010-0104,Can I get a copy of the invoice?,open
10,2026-11-28T13:00:00-05:00,email,Omar Hall,omar@example.com,,Found the invoice thanks.,resolved
11,2026-11-29T14:00:00-05:00,call,Nora Bell,nora@example.com,555-010-0105,Technician never came this morning.,open
12,2026-11-30T11:00:00-05:00,call,Nora Bell,nora@example.com,,Can we reschedule for Friday?,open
13,2026-11-08T11:00:00-05:00,email,Nora Bell,nora@example.com,,Need to reschedule the Tuesday visit.,open
14,2026-11-21T13:00:00-05:00,form,Sam Reed,sam@example.com,555-010-0106,Do you service wall heaters?,replied
15,2026-11-22T14:00:00-05:00,email,Eli Park,eli@example.com,,Could I get a quote for two vents?,replied
16,2026-11-23T08:00:00-05:00,call,June Hill,,555-010-0107,Just checking if you got the keys.,resolved
17,2026-11-23T08:00:00-05:00,sms,Ada Finch,ada@example.com,,Which door should I leave unlocked?,replied
18,2026-11-24T13:00:00-05:00,form,Max Shaw,max@example.com,,Do you work on older boilers?,replied
19,2026-11-25T13:00:00-05:00,email,Rae Stone,rae@example.com,,Thanks for the quick visit yesterday.,resolved
20,2026-11-26T08:00:00-05:00,review,Leo Cook,leo@example.com,,Tech was quick and cleaned up after.,resolved
21,2026-11-26T15:00:00-05:00,sms,Zoe Fox,zoe@example.com,,Is Saturday an option?,open
22,2026-11-27T15:00:00-05:00,email,Kim West,kim@example.com,,Can you send the warranty paperwork?,replied
23,2026-11-28T09:00:00-05:00,form,Ren Lake,ren@example.com,,Is your office open Monday?,replied
24,2026-11-29T15:00:00-05:00,chat,Al Snow,al@example.com,,Is this Northvale Plumbing & Air?,open`;

  const api = { parseCSV, classifyTopic, TOPICS, analyze, toReportCSV, SAMPLE_NOW, SAMPLE_CSV };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.SecondAsk = api;
})();
