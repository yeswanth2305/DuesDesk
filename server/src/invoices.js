import express from 'express';
import mongoose from 'mongoose';
import { dateInput } from './billing-calendar.js';
import { LateFee, TermsAmendment } from './billing-models.js';
import { amendInvoiceTerms } from './late-fees.js';
import { disabledPolicy, feeStart, policyInput } from './late-policy.js';
import { manualReminder, planReminders } from './notifications.js';
import { calculateInvoice } from './gst.js';
import { HttpError, route } from './http.js';
import { Business, Customer, Invoice, Payment } from './models.js';
import { recordPayment } from './payments.js';
import { bodyObject, integer, objectId, requiredText } from './validation.js';

export const invoiceRouter = express.Router();

async function findInvoice(request) {
  const id = objectId(request.params.invoiceId, 'invoice ID');
  const invoice = await Invoice.findOne({ _id: id, businessId: request.businessId });
  if (!invoice) throw new HttpError(404, 'Invoice not found.');
  return invoice;
}

invoiceRouter.post('/', route(async (request, response) => {
  const { businessId } = request;
  const body = bodyObject(request.body);
  const customerId = objectId(body.customerId, 'customer ID');
  const amounts = calculateInvoice(body.items);
  const customer = await Customer.exists({ _id: customerId, businessId, archivedAt: null });
  if (!customer) throw new HttpError(404, 'Customer not found.');

  const dueDate = body.dueDate ? dateInput(body.dueDate) : undefined;
  const business = await Business.findById(businessId).select('latePolicy').lean();
  const latePolicy = business?.latePolicy ?? disabledPolicy;
  if (latePolicy.mode !== 'disabled' && !dueDate) {
    throw new HttpError(400, 'Enter a due date to use the configured late-fee policy.');
  }
  if (latePolicy.mode !== 'disabled') {
    const displayedPolicy = policyInput(body.disclosedLatePolicy);
    if (Object.keys(latePolicy).some((field) => latePolicy[field] !== displayedPolicy[field])) {
      throw new HttpError(409, 'Late-payment settings changed. Reload and review the current terms.');
    }
  }
  const now = new Date();
  const invoice = await mongoose.connection.transaction(async (session) => {
    const [created] = await Invoice.create([{
      businessId, customerId, ...amounts, dueDate, latePolicy,
      nextLateFeeAt: feeStart(dueDate, latePolicy, now),
    }], { session });
    await planReminders(created, now, session);
    return created;
  });
  response.status(201).json(invoice);
}));

invoiceRouter.get('/', route(async (request, response) => {
  response.json(await Invoice.find({ businessId: request.businessId })
    .sort({ createdAt: -1, _id: -1 }));
}));

invoiceRouter.get('/:invoiceId', route(async (request, response) => {
  response.json(await findInvoice(request));
}));

invoiceRouter.get('/:invoiceId/payments', route(async (request, response) => {
  const invoice = await findInvoice(request);
  response.json(await Payment.find({ businessId: request.businessId, invoiceId: invoice.id })
    .sort({ createdAt: -1, _id: -1 }));
}));

invoiceRouter.get('/:invoiceId/late-fees', route(async (request, response) => {
  const invoice = await findInvoice(request);
  const key = { invoiceId: invoice._id, businessId: request.businessId };
  const [fees, amendments] = await Promise.all([
    LateFee.find(key).sort({ assessedAt: -1 }).lean(),
    TermsAmendment.find(key).sort({ createdAt: -1 }).lean(),
  ]);
  response.json({ fees, amendments });
}));

invoiceRouter.post('/:invoiceId/late-terms', route(async (request, response) => {
  const body = bodyObject(request.body);
  if (body.accepted !== true) throw new HttpError(400, 'Record customer acceptance before amending terms.');
  const amendment = await amendInvoiceTerms(request.businessId, objectId(request.params.invoiceId, 'invoice ID'), {
    terms: policyInput(body.terms),
    reason: requiredText(body.reason, 'Reason', 250),
    acceptanceReference: requiredText(body.acceptanceReference, 'Acceptance reference', 250),
  });
  response.status(201).json(amendment);
}));

invoiceRouter.post('/:invoiceId/reminders', route(async (request, response) => {
  const invoice = await findInvoice(request);
  const reminder = await manualReminder(invoice, new Date());
  if (reminder.error) throw new HttpError(409, reminder.error);
  response.status(202).json({ id: reminder.job.id, status: reminder.job.status });
}));

invoiceRouter.post('/:invoiceId/payments', route(async (request, response) => {
  const invoiceId = objectId(request.params.invoiceId, 'invoice ID');
  const { amountPaise } = bodyObject(request.body);
  integer(amountPaise, 'amountPaise', 1);

  const key = request.get('Idempotency-Key');
  if (!key || !/^[a-zA-Z0-9._:-]{1,128}$/.test(key)) {
    throw new HttpError(400, 'Idempotency-Key must contain 1 to 128 letters, digits, or . _ : -');
  }

  const { payment, replayed } = await recordPayment(request.businessId, invoiceId, amountPaise, key);
  response.status(replayed ? 200 : 201).json(payment);
}));
