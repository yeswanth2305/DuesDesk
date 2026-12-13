import { randomUUID } from 'node:crypto';
import { localDate, localTime, shiftDays } from './billing-calendar.js';
import { Notification } from './billing-models.js';
import { Customer, Invoice } from './models.js';

const inr = new Intl.NumberFormat('en-IN');
const time = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const receiptTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const reminderTypes = new Set(['upcoming-3', 'upcoming-1', 'due', 'overdue', 'manual']);
const attemptsLimit = 5;

function money(paise) {
  const value = BigInt(paise);
  return 'INR ' + inr.format(value / 100n) + '.' + String(value % 100n).padStart(2, '0');
}

function templateData(customer, invoice, details) {
  const name = customer?.name.replace(/[^\p{L}\p{N}]/gu, '') || 'Customer';
  return { invoice: name + 'Ref' + reference(invoice).slice(1), details };
}

export function smsPhone(phone) {
  const digits = phone?.replace(/[\s()-]/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return '+91' + digits;
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

function optedIn(customer) {
  const recipient = smsPhone(customer?.phone);
  return !customer?.archivedAt && customer?.smsConsent && customer.smsConsentPhone === recipient ? recipient : null;
}

function reference(invoice) {
  return '#' + String(invoice._id).slice(-8).toUpperCase();
}

export function totalOutstanding(invoice) {
  return invoice.balancePaise + (invoice.lateFeeBalancePaise ?? 0);
}

function job(invoice, type, eventKey, scheduledAt, expiresAt) {
  return {
    businessId: invoice.businessId, invoiceId: invoice._id, customerId: invoice.customerId,
    type, eventKey, scheduledAt, nextAttemptAt: scheduledAt, expiresAt,
  };
}

export async function planReminders(invoice, now, session) {
  if (!invoice.dueDate) return;
  const due = invoice.dueDate;
  const stages = [
    ['upcoming-3', shiftDays(due, -3), shiftDays(due, -1)],
    ['upcoming-1', shiftDays(due, -1), due],
    ['due', due, shiftDays(due, 1)],
    ['overdue', shiftDays(due, 1), null],
  ];
  const jobs = stages.map(([type, day, end]) => {
    const at = localTime(day, 9);
    return job(invoice, type, type, at, end ? localTime(end, 9) : undefined);
  }).filter(({ expiresAt }) => !expiresAt || expiresAt > now);
  await Notification.insertMany(jobs, { session });
}

export async function manualReminder(invoice, now) {
  const customer = await Customer.findOne({ _id: invoice.customerId, businessId: invoice.businessId }).lean();
  if (!totalOutstanding(invoice)) return { error: 'This invoice has no outstanding balance.' };
  if (!optedIn(customer)) return { error: 'This customer has no valid SMS opt-in for their current number.' };
  const today = localDate(now);
  const data = {
    ...job(invoice, 'manual', 'manual:' + today, now, localTime(shiftDays(today, 1))),
    recipient: optedIn(customer),
  };
  const key = { businessId: data.businessId, invoiceId: data.invoiceId, eventKey: data.eventKey };
  try {
    return { job: await Notification.findOneAndUpdate(key, { $setOnInsert: data }, { upsert: true, returnDocument: 'after' }) };
  } catch (error) {
    if (error.code !== 11000) throw error;
    return { job: await Notification.findOne(key) };
  }
}

async function enqueueEvent(invoice, type, eventKey, description, now, session, details) {
  const customer = await Customer.findOne({ _id: invoice.customerId, businessId: invoice.businessId }).session(session).lean();
  const recipient = optedIn(customer);
  const data = job(invoice, type, eventKey, now);
  const message = `${customer?.name || 'Customer'}, invoice ${reference(invoice)}: ${description}`;
  await Notification.create([{
    ...data, recipient: recipient || undefined, message, smsTemplateData: templateData(customer, invoice, details),
    status: recipient ? 'scheduled' : 'skipped',
    reason: recipient ? undefined : 'SMS consent or valid recipient unavailable.',
  }], { session });
}

export function enqueueConfirmation(invoice, payment, session) {
  const text = `payment received ${money(payment.amountPaise)} on ${time.format(payment.createdAt)} IST. Invoice total ${money(invoice.totalPaise)}. Remaining payable ${money(totalOutstanding(invoice))}.`;
  const when = receiptTime.format(payment.createdAt).replace(/\D/g, '');
  const details = `R${payment.amountPaise}T${invoice.totalPaise}D${totalOutstanding(invoice)}At${when}`;
  return enqueueEvent(invoice, 'payment', 'payment:' + payment._id, text, payment.createdAt, session, details);
}

export function enqueueLateFee(invoice, fee, now, session) {
  const { frequency, graceDays } = fee.terms;
  const text = `${frequency} late fee ${money(fee.amountPaise)} applied because principal remained unpaid after the due date and ${graceDays}-day grace period. Updated payable ${money(totalOutstanding(invoice))}.`;
  const details = `F${fee.amountPaise}P${totalOutstanding(invoice)}`;
  return enqueueEvent(invoice, 'late-fee', 'late-fee:' + fee._id, text, now, session, details);
}

export function enqueueAmendment(invoice, amendment, now, session) {
  const terms = amendment.newTerms;
  const rate = terms.mode === 'fixed' ? money(terms.fixedPaise) : (terms.rateBps / 100) + '% of unpaid principal';
  const summary = terms.mode === 'disabled' ? 'late fees disabled' :
    `${rate}, ${terms.frequency}, after ${terms.graceDays} grace days, maximum ${money(terms.maxPaise)}`;
  const rateCode = terms.mode === 'fixed' ? 'F' + terms.fixedPaise : 'R' + terms.rateBps;
  const frequencyCode = { 'one-time': 'OneTime', daily: 'Daily', monthly: 'Monthly' }[terms.frequency];
  const details = terms.mode === 'disabled' ? 'Disabled' :
    `${rateCode}G${terms.graceDays}C${terms.maxPaise}${frequencyCode}`;
  return enqueueEvent(invoice, 'terms-amendment', 'terms:' + amendment._id,
    `late-payment terms amended as agreed: ${summary}.`, now, session, details);
}

async function prepare(job, now) {
  const filter = { _id: job.customerId, businessId: job.businessId };
  const customer = await Customer.findOne(filter).lean();
  const to = optedIn(customer);
  if (!to || (job.recipient && job.recipient !== to)) {
    return { reason: 'SMS consent withdrawn or recipient changed.' };
  }
  if (!reminderTypes.has(job.type)) return { to, message: job.message, smsTemplateData: job.smsTemplateData };
  const invoice = await Invoice.findOne({ _id: job.invoiceId, businessId: job.businessId }).lean();
  if (!invoice || !totalOutstanding(invoice)) return { reason: 'Invoice has no outstanding balance.' };
  if (job.expiresAt && job.expiresAt <= now) return { reason: 'Reminder window expired.' };
  const timing = invoice.dueDate ? ` Due date ${invoice.dueDate} (IST).` : '';
  const message = `${customer.name}, reminder for invoice ${reference(invoice)}.${timing} Outstanding ${money(totalOutstanding(invoice))}.`;
  if (job.attempts > 1 && job.message && job.message !== message) {
    return { reason: 'Balance or reminder details changed after an attempted send.' };
  }
  const due = invoice.dueDate?.slice(2).replace(/-/g, '') ?? 'NA';
  return { to, message, smsTemplateData: templateData(customer, invoice, `B${totalOutstanding(invoice)}D${due}`) };
}

function failureFields(error, item, now) {
  if (error.smsOutcome === 'unconfirmed') {
    return { status: 'unconfirmed', providerStatus: 'unconfirmed', reason: error.message };
  }
  if (error.smsOutcome === 'rejected') {
    return { status: 'failed', providerStatus: 'rejected', reason: error.message };
  }
  const terminal = error.retryable === false || item.attempts >= attemptsLimit;
  return {
    status: terminal ? 'failed' : 'retrying',
    providerStatus: 'unconfirmed',
    reason: terminal ? 'SMS provider did not confirm the request.' : 'Awaiting retry after unconfirmed request.',
    nextAttemptAt: new Date(now.getTime() + 60000 * 2 ** (item.attempts - 1)),
  };
}

export async function dispatchNext(provider, now = new Date()) {
  const leaseToken = randomUUID();
  const item = await Notification.findOneAndUpdate({
    nextAttemptAt: { $lte: now },
    ...(provider.createdAtCutoff && { createdAt: { $gte: provider.createdAtCutoff } }),
    $or: [{ status: { $in: ['scheduled', 'retrying'] } }, { status: 'processing', leaseUntil: { $lte: now } }],
  }, {
    $set: { status: 'processing', leaseToken, leaseUntil: new Date(now.getTime() + 60000) },
    $inc: { attempts: 1 },
  }, { sort: { nextAttemptAt: 1 }, returnDocument: 'after' });
  if (!item) return false;
  const filter = { _id: item._id, businessId: item.businessId, leaseToken };
  const finish = (fields) => Notification.updateOne(filter, {
    $set: fields, $unset: { leaseToken: 1, leaseUntil: 1 },
  });

  if (provider.replaySafe === false && item.attempts > 1) {
    await finish({
      status: 'unconfirmed',
      providerStatus: 'unconfirmed',
      providerCorrelationId: String(item._id),
      reason: 'An earlier MSG91 attempt may have been submitted. Check its report by CRQID before retrying.',
    });
    return true;
  }

  const { to, message, reason, smsTemplateData } = await prepare(item, now);
  if (reason) {
    await finish({ status: 'skipped', reason });
    return true;
  }
  const input = { to, message, type: item.type, templateData: smsTemplateData, idempotencyKey: String(item._id) };
  let prepared;
  try {
    prepared = provider.prepare?.(input);
  } catch (error) {
    await finish(failureFields(error, item, now));
    return true;
  }
  const outgoing = { recipient: to, message: prepared?.message ?? message };
  if (prepared?.correlationId) outgoing.providerCorrelationId = prepared.correlationId;
  const written = await Notification.updateOne(filter, { $set: outgoing });
  if (!written.matchedCount) return true;
  let result;
  try {
    result = await provider.send({ ...input, prepared });
    if (typeof result?.reference !== 'string' || !result.reference.trim() ||
        !['accepted', 'sent', 'delivered', 'failed', 'undelivered'].includes(result.status)) {
      throw new Error('SMS provider did not confirm acceptance.');
    }
  } catch (error) {
    await finish(failureFields(error, item, now));
    return true;
  }
  const confirmedAt = new Date();
  const fields = {
    status: result.status, providerStatus: result.status,
    providerReference: result.reference, confirmedAt, reason: '',
  };
  if (['sent', 'delivered'].includes(result.status)) fields.sentAt = result.sentAt ?? confirmedAt;
  if (['failed', 'undelivered'].includes(result.status)) fields.reason = 'Provider confirmed that delivery failed.';
  await finish(fields);
  return true;
}
