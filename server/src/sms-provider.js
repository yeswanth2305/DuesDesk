import { configureMsg91 } from './msg91-provider.js';

export function configureSms(env = process.env, options = {}) {
  if (env.SMS_PROVIDER === 'disabled') return null;
  if (env.SMS_PROVIDER === 'msg91') return configureMsg91(env, options);
  if (env.SMS_PROVIDER && env.SMS_PROVIDER !== 'gateway') throw new Error('Unknown SMS_PROVIDER.');
  const { SMS_GATEWAY_URL: url, SMS_GATEWAY_TOKEN: token, SMS_SENDER: sender } = env;
  if (!url && !token && !sender) return null;
  if (!url || !token || !sender) throw new Error('Set all SMS gateway settings or leave them all blank.');
  let endpoint;
  try { endpoint = new URL(url); } catch { throw new Error('SMS_GATEWAY_URL must be a valid HTTPS URL.'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
    throw new Error('SMS_GATEWAY_URL must use HTTPS without embedded credentials.');
  }
  return {
    async send({ to, message, idempotencyKey }) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', authorization: `Bearer ${token}`,
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({ to, sender, message }),
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      if (!response.ok) {
        const error = new Error('SMS gateway rejected the request.');
        error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw error;
      }
      const result = await response.json();
      const timestamp = result.sentAt ? new Date(result.sentAt) : null;
      return { status: result.status, reference: result.reference, sentAt: timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp : undefined };
    },
  };
}
