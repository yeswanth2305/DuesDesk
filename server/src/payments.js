import mongoose from 'mongoose';
import { HttpError } from './http.js';
import { Invoice, Payment } from './models.js';
import { integer } from './validation.js';
import { enqueueConfirmation, totalOutstanding } from './notifications.js';

function replayPayment(payment, invoiceId, amountPaise) {
  if (String(payment.invoiceId) !== invoiceId || payment.amountPaise !== amountPaise) {
    throw new HttpError(409, 'Idempotency key already used for a different payment.');
  }
  return { payment, replayed: true };
}

export async function recordPayment(businessId, invoiceId, amountPaise, idempotencyKey) {
  integer(amountPaise, 'amountPaise', 1);
  const key = { businessId, idempotencyKey };
  const invoiceFilter = { _id: invoiceId, businessId };

  try {
    return await mongoose.connection.transaction(async (session) => {
      const existing = await Payment.findOne(key).session(session);
      if (existing) return replayPayment(existing, invoiceId, amountPaise);

      const before = await Invoice.findOne(invoiceFilter).session(session).lean();
      if (!before) throw new HttpError(404, 'Invoice not found.');
      if (totalOutstanding(before) < amountPaise) {
        throw new HttpError(409, 'Payment exceeds the outstanding balance.');
      }
      const principalPaidPaise = Math.min(before.balancePaise, amountPaise);
      const lateFeesPaidPaise = amountPaise - principalPaidPaise;
      const invoice = await Invoice.findOneAndUpdate(
        { ...invoiceFilter, $expr: { $gte: [
          { $add: ['$balancePaise', { $ifNull: ['$lateFeeBalancePaise', 0] }] }, amountPaise,
        ] } },
        { $inc: { balancePaise: -principalPaidPaise, lateFeeBalancePaise: -lateFeesPaidPaise } },
        { returnDocument: 'after', session },
      );
      if (!invoice) throw new HttpError(409, 'Payment exceeds the outstanding balance.');

      const [payment] = await Payment.create([{
        ...key, invoiceId, amountPaise, principalPaidPaise, lateFeesPaidPaise,
        balanceAfterPaise: invoice.balancePaise, totalBalanceAfterPaise: totalOutstanding(invoice),
      }], { session });
      await enqueueConfirmation(invoice, payment, session);
      return { payment, replayed: false };
    });
  } catch (error) {
    if (error.code === 11000) {
      const existing = await Payment.findOne(key);
      if (existing) return replayPayment(existing, invoiceId, amountPaise);
    }
    throw error;
  }
}
