const ENDPOINT = 'https://control.msg91.com/api/v5/flow';
const UNKNOWN = 'MSG91 did not confirm the request. Check its report by CRQID before retrying.';
const templates = {
  payment: {
    env: 'MSG91_PAYMENT_TEMPLATE_ID',
    render: (invoice, details) => `DuesDesk payment for ${invoice}. Paise received R, total T, due D. IST DDMMYYHHMM: ${details}. Thank you.`,
  },
  reminder: {
    env: 'MSG91_REMINDER_TEMPLATE_ID',
    render: (invoice, details) => `DuesDesk reminder for invoice ${invoice}. Outstanding B in paise and due date D in IST YYMMDD: ${details}. Please review.`,
  },
  'late-fee': {
    env: 'MSG91_LATE_FEE_TEMPLATE_ID',
    render: (invoice, details) => `DuesDesk late fee for ${invoice} because principal remained unpaid after grace. Fee F and payable P in paise: ${details}. Thank you.`,
  },
  'terms-amendment': {
    env: 'MSG91_TERMS_TEMPLATE_ID',
    render: (invoice, details) => `DuesDesk agreed late-payment terms for ${invoice}. F fixed paise, R rate bps, G grace days, C cap paise: ${details}. Please review.`,
  },
};
const reminders = new Set(['upcoming-3', 'upcoming-1', 'due', 'overdue', 'manual']);

function providerError(message, outcome = 'rejected') {
  const error = new Error(message);
  error.retryable = false;
  error.smsOutcome = outcome;
  return error;
}

export function configureMsg91(env, { databaseName, fetchImpl = fetch } = {}) {
  if (env.MSG91_DISPATCH_ENABLED !== 'true') return null;
  if (!databaseName || databaseName !== env.MSG91_DISPATCH_DATABASE) {
    throw new Error('MSG91 dispatch database does not match the connected database.');
  }
  const since = env.MSG91_DISPATCH_NOT_BEFORE;
  const createdAtCutoff = new Date(since);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(since ?? '') ||
      Number.isNaN(createdAtCutoff.getTime()) ||
      createdAtCutoff.toISOString() !== (since.includes('.') ? since : since.replace('Z', '.000Z'))) {
    throw new Error('Set MSG91_DISPATCH_NOT_BEFORE to a valid UTC ISO timestamp.');
  }

  const authkey = env.MSG91_AUTH_KEY?.trim();
  const templateIds = Object.fromEntries(Object.entries(templates).map(([type, template]) => [type, env[template.env]?.trim()]));
  const required = ['MSG91_AUTH_KEY', ...Object.values(templates).map((template) => template.env)];
  const missing = required.filter((key) => !env[key]?.trim());
  if (missing.length) throw new Error('Missing MSG91 settings: ' + missing.join(', '));

  function prepare({ to, type, templateData, idempotencyKey }) {
    if (!/^\+91[6-9]\d{9}$/.test(to ?? '')) {
      throw providerError('MSG91 configuration supports Indian mobile numbers only.');
    }
    const key = reminders.has(type) ? 'reminder' : type;
    const template = Object.hasOwn(templates, key) ? templates[key] : null;
    const { invoice, details } = templateData ?? {};
    if (!template || [invoice, details].some((value) =>
      typeof value !== 'string' || !/^[A-Za-z0-9]{1,40}$/.test(value))) {
      throw providerError('MSG91 template data is missing or exceeds the approved variable limits.');
    }
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(idempotencyKey ?? '')) {
      throw providerError('MSG91 correlation identifier is invalid.');
    }
    return {
      message: template.render(invoice, details),
      correlationId: idempotencyKey,
      body: {
        template_id: templateIds[key], short_url: '0', CRQID: idempotencyKey,
        recipients: [{ mobiles: to.slice(1), invoice, details }],
      },
    };
  }

  return {
    createdAtCutoff,
    replaySafe: false,
    prepare,
    async send(input) {
      const { body } = input.prepared ?? prepare(input);
      let response;
      try {
        response = await fetchImpl(ENDPOINT, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json', authkey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
        });
      } catch {
        throw providerError(UNKNOWN, 'unconfirmed');
      }
      if (!response.ok) {
        if (response.status >= 500 || [408, 429].includes(response.status)) {
          throw providerError(UNKNOWN, 'unconfirmed');
        }
        throw providerError(`MSG91 rejected the request (HTTP ${response.status}).`);
      }
      let result;
      try {
        result = await response.json();
      } catch {
        throw providerError(UNKNOWN, 'unconfirmed');
      }
      if (result?.type === 'error') throw providerError('MSG91 returned an application-level rejection.');
      if (result?.type !== 'success' || typeof result.message !== 'string' || !result.message.trim()) {
        throw providerError(UNKNOWN, 'unconfirmed');
      }
      return { status: 'accepted', reference: result.message };
    },
  };
}
