import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureSms } from '../src/sms-provider.js';

const databaseName = 'isolated_sms_test';
const env = {
  SMS_PROVIDER: 'msg91', MSG91_DISPATCH_ENABLED: 'true', MSG91_DISPATCH_DATABASE: databaseName,
  MSG91_DISPATCH_NOT_BEFORE: '2030-01-01T00:00:00Z', MSG91_AUTH_KEY: 'mock-key',
  MSG91_PAYMENT_TEMPLATE_ID: 'mock-payment', MSG91_REMINDER_TEMPLATE_ID: 'mock-reminder',
  MSG91_LATE_FEE_TEMPLATE_ID: 'mock-fee', MSG91_TERMS_TEMPLATE_ID: 'mock-terms',
};
const input = {
  to: '+919876543210', type: 'manual', idempotencyKey: 'mock-job-01',
  templateData: { invoice: 'DemoRef12345678', details: 'B6800D261213' },
};

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

test('MSG91 setup is disabled by default and requires the designated database and UTC cutoff', () => {
  assert.equal(configureSms({ SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'mock-key' }), null);
  assert.equal(configureSms({ ...env, SMS_PROVIDER: 'disabled' }), null);
  assert.throws(() => configureSms(env, { databaseName: 'duesdesk' }), /does not match/);
  assert.throws(() => configureSms({ ...env, MSG91_DISPATCH_NOT_BEFORE: '2030-02-31T12:00:00Z' }, { databaseName }), /valid UTC/);
  assert.throws(() => configureSms({ ...env, MSG91_AUTH_KEY: '' }, { databaseName }), /Missing MSG91 settings: MSG91_AUTH_KEY/);
});

test('MSG91 uses the documented HTTPS request and records acceptance only', async () => {
  const provider = configureSms(env, { databaseName, fetchImpl: async (url, request) => {
    assert.equal(url, 'https://control.msg91.com/api/v5/flow');
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.headers, { accept: 'application/json', 'content-type': 'application/json', authkey: 'mock-key' });
    assert.ok(request.signal instanceof AbortSignal);
    assert.equal(request.redirect, 'error');
    assert.deepEqual(JSON.parse(request.body), {
      template_id: 'mock-reminder', short_url: '0', CRQID: 'mock-job-01',
      recipients: [{ mobiles: '919876543210', invoice: 'DemoRef12345678', details: 'B6800D261213' }],
    });
    return response({ type: 'success', message: 'msg91-request-id' });
  } });
  assert.equal(provider.replaySafe, false);
  assert.equal(provider.createdAtCutoff.toISOString(), '2030-01-01T00:00:00.000Z');
  assert.match(provider.prepare(input).message, /DuesDesk reminder for invoice DemoRef12345678/);
  assert.deepEqual(await provider.send(input), { status: 'accepted', reference: 'msg91-request-id' });
});

test('MSG91 treats both HTTP errors and HTTP 200 application errors as rejected', async () => {
  for (const bad of [
    response({ type: 'error', message: 'Invalid template details' }),
    response({ type: 'error', message: 'Invalid Authkey' }, 401),
  ]) {
    const provider = configureSms(env, { databaseName, fetchImpl: async () => bad });
    await assert.rejects(provider.send(input), (error) => {
      assert.equal(error.smsOutcome, 'rejected');
      assert.equal(error.retryable, false);
      return true;
    });
  }
});

test('MSG91 timeout and indeterminate responses do not allow an automatic resend', async () => {
  for (const fetchImpl of [
    async () => { throw new DOMException('Mock request timed out', 'TimeoutError'); },
    async () => response({}, 503),
    async () => response({ type: 'success' }),
  ]) {
    const provider = configureSms(env, { databaseName, fetchImpl });
    await assert.rejects(provider.send(input), (error) => {
      assert.equal(error.smsOutcome, 'unconfirmed');
      assert.equal(error.retryable, false);
      assert.match(error.message, /CRQID/);
      return true;
    });
  }
});

test('MSG91 rejects unsupported recipients and invalid DLT fields before making a request', async () => {
  const provider = configureSms(env, { databaseName, fetchImpl: async () => assert.fail('Unexpected HTTP request') });
  await assert.rejects(provider.send({ ...input, to: '+14155552671' }), /Indian mobile numbers only/);
  await assert.rejects(provider.send({ ...input, templateData: { invoice: 'A'.repeat(41), details: 'B6800DNA' } }), /variable limits/);
  await assert.rejects(provider.send({ ...input, templateData: { invoice: 'Name #123', details: 'B6800DNA' } }), /variable limits/);
});
