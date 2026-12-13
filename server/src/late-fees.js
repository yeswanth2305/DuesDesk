import mongoose from 'mongoose';
import { LateFee, TermsAmendment } from './billing-models.js';
import { localDate, localTime, shiftDays } from './billing-calendar.js';
import { HttpError } from './http.js';
import { Invoice } from './models.js';
import { disabledPolicy, feeAmount, feePeriod, feeStart } from './late-policy.js';
import { enqueueAmendment, enqueueLateFee } from './notifications.js';

export async function applyLateFee(businessId, invoiceId, now) {
  const filter = { _id: invoiceId, businessId, balancePaise: { $gt: 0 }, nextLateFeeAt: { $lte: now } };
  return mongoose.connection.transaction(async (session) => {
    const invoice = await Invoice.findOne(filter).session(session).lean();
    if (!invoice) return false;

    const period = feePeriod(invoice, now);
    const key = { businessId, invoiceId, period: period.key };
    const existing = await LateFee.exists(key).session(session);
    const amount = existing ? 0 : feeAmount(invoice);
    const assessed = invoice.lateFeesPaise ?? 0;
    const next = assessed + amount >= invoice.latePolicy.maxPaise ? null : period.next;
    const updated = await Invoice.findOneAndUpdate(filter, {
      $inc: { lateFeesPaise: amount, lateFeeBalancePaise: amount },
      $set: { nextLateFeeAt: next },
    }, { session, returnDocument: 'after' });
    if (!updated || !amount) return false;

    const [fee] = await LateFee.create([{
      ...key, amountPaise: amount, principalPaise: invoice.balancePaise,
      assessedAt: now, terms: invoice.latePolicy,
    }], { session });
    await enqueueLateFee(updated, fee, now, session);
    return true;
  });
}

export async function assessDueFees(now = new Date()) {
  const invoices = await Invoice.find({ balancePaise: { $gt: 0 }, nextLateFeeAt: { $lte: now } })
    .sort({ nextLateFeeAt: 1 }).limit(100).select('businessId').lean();
  for (const invoice of invoices) {
    try {
      await applyLateFee(invoice.businessId, invoice._id, now);
    } catch (error) {
      console.error('Invoice fee assessment failed', { name: error.name, code: error.code });
    }
  }
}

export async function amendInvoiceTerms(businessId, invoiceId, { terms, reason, acceptanceReference }, now = new Date()) {
  const filter = { _id: invoiceId, businessId };
  return mongoose.connection.transaction(async (session) => {
    const invoice = await Invoice.findOne(filter).session(session).lean();
    if (!invoice) throw new HttpError(404, 'Invoice not found.');
    if (!invoice.dueDate || invoice.balancePaise <= 0) {
      throw new HttpError(409, 'Terms can only be amended on a dated invoice with unpaid principal.');
    }
    const previousTerms = invoice.latePolicy ?? disabledPolicy;
    const fields = Object.keys(disabledPolicy);
    if (fields.every((field) => previousTerms[field] === terms[field])) {
      throw new HttpError(409, 'The proposed terms match the current invoice terms.');
    }
    const lastFee = await LateFee.findOne({ businessId, invoiceId }).sort({ assessedAt: -1 }).session(session).lean();
    const effectiveAt = lastFee && localDate(lastFee.assessedAt) === localDate(now)
      ? localTime(shiftDays(localDate(now), 1)) : now;
    const [amendment] = await TermsAmendment.create([{
      businessId, invoiceId, previousTerms, newTerms: terms, reason, acceptanceReference, acceptedAt: now,
    }], { session });
    const updated = await Invoice.findOneAndUpdate(filter, {
      $set: { latePolicy: terms, nextLateFeeAt: feeStart(invoice.dueDate, terms, effectiveAt) },
    }, { session, returnDocument: 'after' });
    await enqueueAmendment(updated, amendment, now, session);
    return amendment;
  });
}
