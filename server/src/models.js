import mongoose from 'mongoose';
import { LateFee, Notification, policySchema, TermsAmendment } from './billing-models.js';

const { Schema } = mongoose;
const objectId = Schema.Types.ObjectId;
const options = { timestamps: true, versionKey: false };
const requiredText = { type: String, required: true };
const owner = { type: objectId, required: true, immutable: true };
const paise = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };

const businessSchema = new Schema({
  name: requiredText,
  email: { ...requiredText, unique: true },
  passwordHash: { ...requiredText, select: false },
  latePolicy: policySchema,
}, options);

const customerSchema = new Schema({
  businessId: owner,
  name: requiredText,
  email: String,
  phone: String,
  smsConsent: { type: Boolean, default: false },
  smsConsentAt: Date,
  smsConsentPhone: String,
  archivedAt: { type: Date, default: null },
}, options);
customerSchema.index({ businessId: 1, archivedAt: 1, createdAt: -1 });

const invoiceLineSchema = new Schema({
  description: requiredText,
  quantity: Number,
  unitPricePaise: paise,
  gstRateBps: Number,
  subtotalPaise: paise,
  gstPaise: paise,
  totalPaise: paise,
}, { _id: false });

const invoiceSchema = new Schema({
  businessId: owner,
  customerId: { type: objectId, required: true },
  items: { type: [invoiceLineSchema], required: true },
  subtotalPaise: paise,
  gstPaise: paise,
  totalPaise: paise,
  balancePaise: paise,
  dueDate: String,
  latePolicy: policySchema,
  lateFeesPaise: { ...paise, default: 0 },
  lateFeeBalancePaise: { ...paise, default: 0 },
  nextLateFeeAt: Date,
}, options);
invoiceSchema.index({ businessId: 1, createdAt: -1 });
invoiceSchema.index({ nextLateFeeAt: 1, balancePaise: 1 });

const paymentSchema = new Schema({
  businessId: owner,
  invoiceId: { type: objectId, required: true },
  idempotencyKey: requiredText,
  amountPaise: { ...paise, min: 1 },
  balanceAfterPaise: paise,
  principalPaidPaise: Number,
  lateFeesPaidPaise: Number,
  totalBalanceAfterPaise: Number,
}, options);
paymentSchema.index({ businessId: 1, idempotencyKey: 1 }, { unique: true });
paymentSchema.index({ businessId: 1, invoiceId: 1, createdAt: -1 });

export const Business = mongoose.model('Business', businessSchema);
export const Customer = mongoose.model('Customer', customerSchema);
export const Invoice = mongoose.model('Invoice', invoiceSchema);
export const Payment = mongoose.model('Payment', paymentSchema);

export function initializeModels() {
  return Promise.all([Business.init(), Customer.init(), Invoice.init(), Payment.init(), LateFee.init(), TermsAmendment.init(), Notification.init()]);
}
