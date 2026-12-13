import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import mongoose from 'mongoose';
import { app } from '../src/app.js';
import { connectDatabase } from '../src/config/db.js';
import { Payment } from '../src/models.js';
import { Notification } from '../src/billing-models.js';
import { recordPayment } from '../src/payments.js';

const testUri = new URL(process.env.TEST_MONGODB_URI ||
  'mongodb://127.0.0.1:27018/?replicaSet=duesdesk-rs');
const testDatabase = `duesdesk_test_${randomBytes(8).toString('hex')}`;
testUri.pathname = `/${testDatabase}`;
testUri.searchParams.delete('dbName');
const password = 'A test password 123!';
let server;
let baseUrl;

before(async () => {
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  await connectDatabase(testUri.toString());
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  try {
    if (mongoose.connection.name === testDatabase && mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    await mongoose.disconnect();
  }
});

async function request(path, { method = 'GET', token, body, key } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(baseUrl + path, { method, headers, body: JSON.stringify(body) });
  return { status: response.status, data: response.status === 204 ? null : await response.json() };
}

function expectStatus(result, status) {
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
}

async function register(label) {
  const email = `${label}@example.com`;
  const result = await request('/auth/register', { method: 'POST', body: { name: label, email, password } });
  return expectStatus(result, 201);
}

async function createCustomer(token, body = { name: 'Example customer' }) {
  return expectStatus(await request('/customers', { method: 'POST', token, body }), 201);
}

function line(unitPricePaise, gstRateBps = 0, quantity = 1) {
  return { description: 'Service', quantity, unitPricePaise, gstRateBps };
}

async function createInvoice(token, customer, items = [line(10000)]) {
  return expectStatus(await request('/invoices', {
    method: 'POST', token, body: { customerId: customer._id, items },
  }), 201);
}

async function pay(token, invoice, amountPaise, key) {
  return request(`/invoices/${invoice._id}/payments`, { method: 'POST', token, key, body: { amountPaise } });
}

test('business registration, login, and signed bearer authentication', async () => {
  expectStatus(await request('/health'), 200);
  const owner = await register('auth');
  const { email } = owner.business;
  assert.deepEqual(Object.keys(owner.business).sort(), ['email', 'id', 'name']);
  expectStatus(await request('/auth/register', {
    method: 'POST', body: { name: 'Duplicate', email: email.toUpperCase(), password },
  }), 409);
  expectStatus(await request('/auth/login', {
    method: 'POST', body: { email, password: 'Wrong password 123!' },
  }), 401);
  const loggedIn = expectStatus(await request('/auth/login', { method: 'POST', body: { email, password } }), 200);
  assert.equal(loggedIn.business.id, owner.business.id);
  expectStatus(await request('/customers'), 401);
  const parts = loggedIn.token.split('.');
  parts[2] = (parts[2][0] === 'a' ? 'b' : 'a') + parts[2].slice(1);
  expectStatus(await request('/customers', { token: parts.join('.') }), 401);
  expectStatus(await request('/customers', { token: loggedIn.token }), 200);
});

test('tenant isolation, ownership forgery, and customer CRUD', async () => {
  const owner = await register('owner');
  const other = await register('other');
  const customer = await createCustomer(owner.token, { name: 'Owned', businessId: other.business.id });
  assert.equal(customer.businessId, owner.business.id);
  const invoice = await createInvoice(owner.token, customer);
  const otherCustomer = await createCustomer(other.token);
  const otherInvoice = await createInvoice(other.token, otherCustomer);
  const customerPath = `/customers/${customer._id}`;
  const invoicePath = `/invoices/${invoice._id}`;
  const token = other.token;
  const query = `?businessId=${owner.business.id}`;

  assert.deepEqual(expectStatus(await request('/customers' + query, { token }), 200).map(c => c._id), [otherCustomer._id]);
  assert.deepEqual(expectStatus(await request('/invoices' + query, { token }), 200).map(i => i._id), [otherInvoice._id]);
  for (const path of [customerPath, invoicePath, invoicePath + '/payments']) {
    expectStatus(await request(path + query, { token }), 404);
  }
  expectStatus(await request(customerPath, { method: 'PATCH', token, body: { name: 'Forged' } }), 404);
  expectStatus(await request(customerPath, { method: 'DELETE', token }), 404);
  expectStatus(await request('/invoices', {
    method: 'POST', token, body: { businessId: owner.business.id, customerId: customer._id, items: [line(100)] },
  }), 404);
  expectStatus(await request(invoicePath + '/payments' + query, {
    method: 'POST', token, key: 'forged', body: { businessId: owner.business.id, amountPaise: 100 },
  }), 404);

  expectStatus(await pay(owner.token, invoice, 100, 'tenant-key'), 201);
  expectStatus(await pay(token, otherInvoice, 100, 'tenant-key'), 201);

  const updated = expectStatus(await request(customerPath, {
    method: 'PATCH', token: owner.token, body: { name: 'Renamed', phone: '12345', businessId: other.business.id },
  }), 200);
  assert.equal(updated.name, 'Renamed');
  assert.equal(updated.businessId, owner.business.id);
  expectStatus(await request(customerPath, { method: 'DELETE', token: owner.token }), 204);
  expectStatus(await request(customerPath, { token: owner.token }), 404);
  assert.deepEqual(expectStatus(await request('/customers', { token: owner.token }), 200), []);
  expectStatus(await request(invoicePath, { token: owner.token }), 200);
});

test('invoice GST rounds half-up per line and validates integer paise', async () => {
  const { token } = await register('gst');
  const customer = await createCustomer(token);
  const invoice = await createInvoice(token, customer, [line(3, 1800), line(3, 1800), line(10, 500, 3), line(2)]);
  assert.deepEqual(invoice.items.map((item) => item.gstPaise), [1, 1, 2, 0]);
  assert.deepEqual([invoice.subtotalPaise, invoice.gstPaise, invoice.totalPaise, invoice.balancePaise], [38, 4, 42, 42]);
  for (const item of [line(0.25), line(Number.MAX_SAFE_INTEGER, 0, 2), line(100, 10001)]) {
    expectStatus(await request('/invoices', {
      method: 'POST', token, body: { customerId: customer._id, items: [item] },
    }), 400);
  }
});

test('concurrent payments cannot overdraw an invoice', async () => {
  const { token } = await register('concurrency');
  const invoice = await createInvoice(token, await createCustomer(token));
  const results = await Promise.all([pay(token, invoice, 7000, 'first'), pay(token, invoice, 7000, 'second')]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const path = `/invoices/${invoice._id}`;
  assert.equal(expectStatus(await request(path, { token }), 200).balancePaise, 3000);
  assert.equal(expectStatus(await request(path + '/payments', { token }), 200).length, 1);
});

test('concurrent idempotent retries return one receipt and reject conflicting reuse', async () => {
  const { token } = await register('idempotency');
  const customer = await createCustomer(token);
  const invoice = await createInvoice(token, customer);
  const results = await Promise.all([pay(token, invoice, 10000, 'same'), pay(token, invoice, 10000, 'same')]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 201]);
  assert.equal(results[0].data._id, results[1].data._id);
  assert.equal(results[0].data.balanceAfterPaise, 0);
  expectStatus(await pay(token, invoice, 9000, 'same'), 409);
  const second = await createInvoice(token, customer);
  expectStatus(await pay(token, second, 10000, 'same'), 409);
  assert.equal(expectStatus(await request(`/invoices/${second._id}`, { token }), 200).balancePaise, 10000);
  expectStatus(await pay(token, second, 1), 400);
});

test('failed payment insertion rolls back balance and permits an idempotent retry', async () => {
  const { token } = await register('rollback');
  const invoice = await createInvoice(token, await createCustomer(token));
  const path = `/invoices/${invoice._id}`;
  const db = mongoose.connection.db;
  await db.command({ collMod: 'payments', validator: { amountPaise: { $ne: 2500 } } });
  try {
    expectStatus(await pay(token, invoice, 2500, 'rollback-key'), 500);
    assert.equal(expectStatus(await request(path, { token }), 200).balancePaise, 10000);
    assert.deepEqual(expectStatus(await request(path + '/payments', { token }), 200), []);
    assert.equal(await Notification.countDocuments({ businessId: invoice.businessId, invoiceId: invoice._id, type: 'payment' }), 0);
  } finally {
    await db.command({ collMod: 'payments', validator: {} });
  }

  const payment = expectStatus(await pay(token, invoice, 2500, 'rollback-key'), 201);
  const replay = expectStatus(await pay(token, invoice, 2500, 'rollback-key'), 200);
  assert.equal(replay._id, payment._id);
  assert.equal(payment.balanceAfterPaise, 7500);
  assert.equal(expectStatus(await request(path, { token }), 200).balancePaise, 7500);
  assert.equal(expectStatus(await request(path + '/payments', { token }), 200).length, 1);
});

test('payment service and schema reject non-positive and non-integer amounts', async () => {
  const id = new mongoose.Types.ObjectId().toString();
  for (const amountPaise of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(recordPayment(id, id, amountPaise, 'guard'), { status: 400 });
    const payment = new Payment({ businessId: id, invoiceId: id, idempotencyKey: 'guard', amountPaise, balanceAfterPaise: 0 });
    await assert.rejects(payment.validate(), (error) => {
      assert.equal(error.name, 'ValidationError');
      assert.ok(error.errors.amountPaise);
      return true;
    });
  }
});

test('unmatched API routes return the JSON 404 error', async () => {
  const { token } = await register('not-found');
  for (const [path, options] of [
    ['/missing'],
    ['/auth/missing', { method: 'POST', body: {} }],
    ['/invoices/missing/payments/extra', { token }],
  ]) {
    const data = expectStatus(await request(path, options), 404);
    assert.deepEqual(data, { error: 'API route not found.' });
  }
});

test('authentication limiter responds with 429 and a retry interval', async () => {
  let response;
  for (let attempt = 0; attempt <= 20; attempt++) {
    const endpoint = attempt % 2 ? 'register' : 'login';
    response = await fetch(`${baseUrl}/auth/${endpoint}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    await response.json();
    if (response.status === 429) break;
    assert.equal(response.status, 400);
  }
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get('retry-after')) > 0);
  expectStatus(await request('/health'), 200);
});
