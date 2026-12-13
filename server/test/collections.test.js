import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { app } from '../src/app.js';
import { connectDatabase } from '../src/config/db.js';
import { Invoice } from '../src/models.js';
import { Notification } from '../src/billing-models.js';
import { applyLateFee, assessDueFees } from '../src/late-fees.js';
import { dispatchNext } from '../src/notifications.js';
import { configureSms } from '../src/sms-provider.js';

const name = 'duesdesk_collections_' + randomBytes(8).toString('hex');
const uri = new URL(process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27018/?replicaSet=duesdesk-rs');
uri.pathname = '/' + name;
uri.searchParams.delete('dbName');
const day = (value) => new Date(value + 'T03:30:00Z');
const basePolicy = { mode: 'fixed', fixedPaise: 500, graceDays: 0, frequency: 'one-time', maxPaise: 2000 };
let server;
let api;

before(async () => {
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  await connectDatabase(uri.toString());
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  api = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === name) await mongoose.connection.dropDatabase();
  } finally {
    await mongoose.disconnect();
  }
});

async function call(path, { token, method = 'GET', body, key, status = 200 } = {}) {
  const headers = {};
  if (token) headers.authorization = 'Bearer ' + token;
  if (key) headers['idempotency-key'] = key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(api + path, { method, headers, body: JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}

async function account(label, smsConsent = true) {
  const { token, business } = await call('/auth/register', { method: 'POST', status: 201,
    body: { name: label, email: label + '@example.com', password: 'Collections test password' } });
  const customer = await call('/customers', { token, method: 'POST', status: 201,
    body: { name: 'Test Customer', phone: '9876543210', smsConsent } });
  return { token, businessId: business.id, customerId: customer._id };
}
const pathFor = (invoice) => '/invoices/' + invoice._id;

function setPolicy(owner, policy) {
  return call('/settings/late-payment', { ...owner, method: 'PUT', body: policy });
}

async function issue(owner, dueDate, terms) {
  return call('/invoices', { ...owner, method: 'POST', status: 201,
    body: { customerId: owner.customerId, dueDate, disclosedLatePolicy: terms,
      items: [{ description: 'Consulting', quantity: 1, unitPricePaise: 10000, gstRateBps: 0 }] } });
}

function pay(owner, invoice, amountPaise, key, status = 201) {
  return call(pathFor(invoice) + '/payments', { ...owner, method: 'POST', status, key, body: { amountPaise } });
}

test('occupied API port prevents billing scheduler startup', async () => {
  const owner = await account('startup');
  const invoice = await issue(owner);
  const filter = { _id: invoice._id, businessId: owner.businessId };
  await Invoice.updateOne(filter, {
    $set: { dueDate: '2020-01-01', latePolicy: basePolicy, nextLateFeeAt: new Date() },
  });
  const indexPath = fileURLToPath(new URL('../src/index.js', import.meta.url));

  const blocker = createServer().listen(0);
  try {
    await once(blocker, 'listening');
    await assert.rejects(promisify(execFile)(process.execPath, [indexPath], {
      env: {
        ...process.env,
        PORT: String(blocker.address().port),
        MONGODB_URI: uri.toString(),
        BILLING_SCHEDULER_ENABLED: 'true',
        SMS_PROVIDER: 'disabled',
      SMS_GATEWAY_URL: '',
        SMS_GATEWAY_TOKEN: '',
        SMS_SENDER: '',
      },
      timeout: 10000,
    }), (error) => {
      assert.equal(error.code, 1, error.stderr || error.stdout);
      assert.match(error.stderr, /DuesDesk startup failed:.*EADDRINUSE/);
      assert.doesNotMatch(error.stdout, /Billing scheduler active/);
      return true;
    });

    const audit = await call(pathFor(invoice) + '/late-fees', owner);
    assert.deepEqual(audit.fees, []);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
    await Invoice.updateOne(filter, { $unset: { nextLateFeeAt: 1 } });
    await Notification.deleteMany({ businessId: owner.businessId, invoiceId: invoice._id });
  }
});

test('notification history index supports descending schedule order and ID ties', async () => {
  const owner = await account('history');
  const invoice = await issue(owner);
  const scope = { businessId: owner.businessId, customerId: owner.customerId };
  const [early, first, second] = await Notification.create([
    { scheduledAt: day('2035-01-01'), eventKey: 'test:early' },
    { scheduledAt: day('2035-01-02'), eventKey: 'test:first' },
    { scheduledAt: day('2035-01-02'), eventKey: 'test:second' },
  ].map((entry) => ({ ...scope, ...entry, invoiceId: invoice._id, type: 'manual', status: 'skipped' })));

  const indexes = await Notification.collection.indexes();
  const keys = [
    ['businessId', 1], ['customerId', 1], ['scheduledAt', -1], ['_id', -1],
  ];
  assert.ok(indexes.some(({ key }) => JSON.stringify(Object.entries(key)) === JSON.stringify(keys)));
  const history = await call(`/customers/${owner.customerId}/notifications`, owner);
  assert.deepEqual(history.map((row) => row._id), [second.id, first.id, early.id]);
});

test('partial confirmations, retries, consent and paid-invoice suppression use a mock SMS provider', async () => {
  const owner = await account('notification');
  const invoice = await issue(owner, '2035-01-05');
  const partial = await pay(owner, invoice, 3000, 'first');
  await pay(owner, invoice, 3000, 'first', 200);
  await pay(owner, invoice, 8000, 'overpayment', 409);
  const full = await pay(owner, invoice, 7000, 'full');
  const historyPath = `/customers/${owner.customerId}/notifications`;
  const scheduled = (await call(historyPath, owner)).filter((item) => item.type === 'payment');
  assert.equal(scheduled.length, 2);
  assert.ok(scheduled.every((item) => item.status === 'scheduled'));
  const sends = [];
  let failFirst = true;
  const provider = {
    async send(message) {
      sends.push(message);
      if (failFirst) { failFirst = false; throw new Error('mock timeout'); }
      return { status: 'sent', reference: 'mock:' + message.idempotencyKey };
    },
  };
  const now = new Date();
  await dispatchNext(provider, now);
  await dispatchNext(provider, now);
  await dispatchNext(provider, new Date(now.getTime() + 61000));
  assert.equal(sends.length, 3);
  assert.equal(sends[0].idempotencyKey, sends[2].idempotencyKey);
  assert.match(sends[0].message, /Test Customer, invoice #.*payment received INR 30\.00.*IST.*Invoice total INR 100\.00.*Remaining payable INR 70\.00/);
  assert.match(sends[1].message, /Remaining payable INR 0\.00/);
  assert.equal(sends[0].to, '+919876543210');
  const after = (await call(historyPath, owner)).filter((item) => item.type === 'payment');
  assert.deepEqual(new Set(after.map((item) => item.eventKey)), new Set(['payment:' + partial._id, 'payment:' + full._id]));
  assert.ok(after.every((item) => item.status === 'sent' && item.providerReference && item.sentAt));
  await dispatchNext(provider, day('2035-01-02'));
  assert.equal(sends.length, 3);
  assert.equal((await Notification.findOne({ invoiceId: invoice._id, type: 'upcoming-3' })).status, 'skipped');
});

test('Kolkata stages, manual deduplication, latest balance, opt-out and provider acceptance', async () => {
  const owner = await account('reminder');
  const outsider = await account('outsider');
  const invoice = await issue(owner, '2035-02-10');
  const historyPath = `/customers/${owner.customerId}/notifications`;
  await call(historyPath, { ...outsider, status: 404 });
  const jobs = await call(historyPath, owner);
  assert.deepEqual(Object.fromEntries(jobs.map((item) => [item.type, item.scheduledAt])), {
    overdue: day('2035-02-11').toISOString(), due: day('2035-02-10').toISOString(),
    'upcoming-1': day('2035-02-09').toISOString(), 'upcoming-3': day('2035-02-07').toISOString(),
  });
  const manual = () => call(pathFor(invoice) + '/reminders', { ...owner, method: 'POST', status: 202 });
  assert.equal((await manual()).id, (await manual()).id);
  await pay(owner, invoice, 2100, 'before-reminder');
  const messages = [];
  const provider = { send: async (dto) => { messages.push(dto); return { status: 'accepted', reference: 'provider-accepted' }; } };
  // Drain earlier committed jobs, including any overdue entries for the fully paid invoice.
  while (await dispatchNext(provider, day('2035-02-07'))) { /* drain */ }
  assert.ok(messages.some(({ message }) => message.includes('Outstanding INR 79.00')));
  const upcoming = await Notification.findOne({ invoiceId: invoice._id, type: 'upcoming-3' }).lean();
  assert.equal(upcoming.status, 'accepted');
  assert.equal(upcoming.sentAt, undefined);
  await call(`/customers/${owner.customerId}`, { ...owner, method: 'PATCH', body: { smsConsent: false } });
  const count = messages.length;
  while (await dispatchNext(provider, day('2035-02-09'))) { /* drain */ }
  assert.equal(messages.length, count);
  assert.equal((await Notification.findOne({ invoiceId: invoice._id, type: 'upcoming-1' })).status, 'skipped');
});

test('tenant policies, disclosures, invoice snapshots and accepted amendments retain history', async () => {
  const first = await account('proprietor', false);
  const second = await account('separate', false);
  assert.equal((await call('/settings/late-payment', first)).mode, 'disabled');
  const fixed = await setPolicy(first, basePolicy);
  assert.equal((await call('/settings/late-payment', second)).mode, 'disabled');
  await setPolicy(second, { ...basePolicy, mode: 'percentage', rateBps: 250, frequency: 'monthly' });
  const original = await issue(first, '2036-01-01', fixed);
  const disabled = await setPolicy(first, { mode: 'disabled' });
  const future = await issue(first, '2036-01-02', disabled);
  assert.equal(future.latePolicy.mode, 'disabled');
  assert.equal((await call(pathFor(original), first)).latePolicy.mode, 'fixed');
  await call(pathFor(original) + '/late-fees', { ...second, status: 404 });
  const amendment = { terms: disabled, reason: 'Customer requested revised terms', acceptanceReference: 'Customer signed agreement', accepted: true };
  await call(pathFor(original) + '/late-terms', { ...first, method: 'POST', body: { ...amendment, accepted: false }, status: 400 });
  await call(pathFor(original) + '/late-terms', { ...second, method: 'POST', body: amendment, status: 404 });
  const changed = await call(pathFor(original) + '/late-terms', { ...first, method: 'POST', body: amendment, status: 201 });
  assert.equal(changed.previousTerms.mode, 'fixed');
  assert.equal(changed.newTerms.mode, 'disabled');
  const audit = await call(pathFor(original) + '/late-fees', first);
  assert.equal(audit.amendments.length, 1);
  assert.equal((await Notification.findOne({ invoiceId: original._id, type: 'terms-amendment' })).status, 'skipped');
});

test('grace, partial principal, one-time fees and full settlement', async () => {
  const owner = await account('onetime');
  const terms = await setPolicy(owner, { ...basePolicy, mode: 'percentage', rateBps: 1000, graceDays: 2 });
  const invoice = await issue(owner, '2037-03-01', terms);
  await pay(owner, invoice, 4000, 'principal');
  assert.equal(await applyLateFee(owner.businessId, invoice._id, new Date('2037-03-03T18:29:59.999Z')), false);
  const start = new Date('2037-03-03T18:30:00.000Z');
  const results = await Promise.all([applyLateFee(owner.businessId, invoice._id, start), applyLateFee(owner.businessId, invoice._id, start)]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(await applyLateFee(owner.businessId, invoice._id, day('2037-03-07')), false);

  const audit = await call(pathFor(invoice) + '/late-fees', owner);
  assert.deepEqual(audit.fees.map((fee) => [fee.amountPaise, fee.principalPaise]), [[600, 6000]]);
  const before = await call(pathFor(invoice), owner);
  assert.deepEqual([before.totalPaise, before.balancePaise, before.lateFeesPaise], [10000, 6000, 600]);
  const final = await pay(owner, invoice, 6600, 'full');
  assert.deepEqual([final.principalPaidPaise, final.lateFeesPaidPaise, final.totalBalanceAfterPaise], [6000, 600, 0]);
  const event = await Notification.findOne({ invoiceId: invoice._id, type: 'late-fee' });
  assert.match(event.message, /late fee INR 6\.00.*Updated payable INR 66\.00/);
  const paid = await issue(owner, '2037-03-01', terms);
  await pay(owner, paid, 10000, 'paid-early');
  assert.equal(await applyLateFee(owner.businessId, paid._id, start), false);
});

test('late-fee notifications preserve the provider failure reference without claiming an SMS was sent', async () => {
  const owner = await account('fee-delivery');
  const terms = await setPolicy(owner, basePolicy);
  const invoice = await issue(owner, '2038-01-01', terms);
  const now = day('2038-01-02');
  assert.equal(await applyLateFee(owner.businessId, invoice._id, now), true);
  const notices = [];
  const provider = { send: async (message) => {
    notices.push(message);
    return { status: 'failed', reference: 'mock-failure-' + message.idempotencyKey };
  } };
  while (await dispatchNext(provider, now)) { /* drain */ }
  const event = await Notification.findOne({ businessId: owner.businessId, invoiceId: invoice._id, type: 'late-fee' }).lean();
  assert.equal(event.status, 'failed');
  assert.equal(event.providerReference, 'mock-failure-' + event._id);
  assert.equal(event.sentAt, undefined);
  assert.equal(notices.filter((notice) => notice.idempotencyKey === String(event._id)).length, 1);
});

test('MSG91 ignores pre-cutoff jobs and persists acceptance and ambiguous sends without replay', async () => {
  const owner = await account('msg91');
  const invoice = await issue(owner);
  const cutoff = new Date('2030-01-01T00:00:00Z');
  const now = new Date('2030-01-02T00:00:00Z');
  const shared = {
    businessId: owner.businessId, customerId: owner.customerId, invoiceId: invoice._id,
    type: 'payment', scheduledAt: now, nextAttemptAt: now, recipient: '+919876543210',
    smsTemplateData: { invoice: 'DemoRef12345678', details: 'R100T10000D9900At0101301200' },
  };
  const [older, accepted, timedOut, abandoned] = await Notification.create([
    { ...shared, eventKey: 'old-msg91', createdAt: new Date('2029-12-31T23:59:59Z') },
    { ...shared, eventKey: 'accepted-msg91', createdAt: cutoff },
    { ...shared, eventKey: 'timed-out-msg91', createdAt: cutoff },
    { ...shared, eventKey: 'unknown-msg91', createdAt: cutoff, status: 'processing',
      attempts: 1, leaseUntil: cutoff, leaseToken: 'expired' },
  ]);
  const calls = [];
  const provider = configureSms({
    SMS_PROVIDER: 'msg91', MSG91_DISPATCH_ENABLED: 'true', MSG91_DISPATCH_DATABASE: name,
    MSG91_DISPATCH_NOT_BEFORE: cutoff.toISOString(), MSG91_AUTH_KEY: 'mock-key',
    MSG91_PAYMENT_TEMPLATE_ID: 'mock-payment', MSG91_REMINDER_TEMPLATE_ID: 'mock-reminder',
    MSG91_LATE_FEE_TEMPLATE_ID: 'mock-fee', MSG91_TERMS_TEMPLATE_ID: 'mock-terms',
  }, {
    databaseName: name,
    fetchImpl: async (_url, request) => {
      const key = JSON.parse(request.body).CRQID;
      calls.push(key);
      if (key === timedOut.id) throw new DOMException('Mock timeout', 'TimeoutError');
      return new Response(JSON.stringify({ type: 'success', message: 'mock-provider-ref' }));
    },
  });
  while (await dispatchNext(provider, now)) { /* drain eligible jobs */ }
  assert.deepEqual(calls.sort(), [accepted.id, timedOut.id].sort());
  const rows = await call(`/customers/${owner.customerId}/notifications`, owner);
  const status = Object.fromEntries(rows.map((row) => [row._id, row]));
  assert.equal(status[older.id].status, 'scheduled');
  assert.equal(status[older.id].attempts, 0);
  assert.equal(status[accepted.id].status, 'accepted');
  assert.equal(status[accepted.id].providerReference, 'mock-provider-ref');
  assert.equal(status[accepted.id].providerCorrelationId, accepted.id);
  assert.equal(status[accepted.id].sentAt, undefined);
  assert.match(status[accepted.id].message, /DuesDesk payment/);
  assert.equal(status[timedOut.id].status, 'unconfirmed');
  assert.equal(status[timedOut.id].providerCorrelationId, timedOut.id);
  assert.equal(status[abandoned.id].status, 'unconfirmed');
  assert.equal(await dispatchNext(provider, new Date('2030-01-03T00:00:00Z')), false);
});

test('daily caps, monthly calendar periods and duplicate assessments', async () => {
  const owner = await account('recurring', false);
  const daily = await setPolicy(owner, { ...basePolicy, frequency: 'daily', maxPaise: 1200 });
  const dailyInvoice = await issue(owner, '2037-01-01', daily);
  for (const date of ['2037-01-02', '2037-01-03', '2037-01-04']) {
    assert.equal(await applyLateFee(owner.businessId, dailyInvoice._id, day(date)), true);
    assert.equal(await applyLateFee(owner.businessId, dailyInvoice._id, day(date)), false);
  }
  const dailyAudit = await call(pathFor(dailyInvoice) + '/late-fees', owner);
  assert.deepEqual(dailyAudit.fees.map((fee) => fee.amountPaise), [200, 500, 500]);
  const monthly = await setPolicy(owner, { ...basePolicy, frequency: 'monthly' });
  const monthlyInvoice = await issue(owner, '2037-01-30', monthly);
  assert.equal(await applyLateFee(owner.businessId, monthlyInvoice._id, day('2037-01-31')), true);
  assert.equal(await applyLateFee(owner.businessId, monthlyInvoice._id, day('2037-02-27')), false);
  assert.equal(await applyLateFee(owner.businessId, monthlyInvoice._id, day('2037-02-28')), true);
  assert.equal(await applyLateFee(owner.businessId, monthlyInvoice._id, day('2037-03-30')), false);
  await assessDueFees(day('2037-03-31'));
  assert.equal(await applyLateFee(owner.businessId, monthlyInvoice._id, day('2037-03-31')), false);
  const snapshot = await Invoice.findOne({ businessId: owner.businessId, _id: monthlyInvoice._id }).lean();
  assert.equal(snapshot.lateFeesPaise, 1500);
});
