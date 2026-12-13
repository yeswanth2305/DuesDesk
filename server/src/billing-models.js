import mongoose from 'mongoose';

const { Schema } = mongoose;
const id = { type: Schema.Types.ObjectId, required: true, immutable: true };
const paise = { type: Number, min: 0, validate: Number.isSafeInteger };
const options = { timestamps: true, versionKey: false };

export const policySchema = new Schema({
  mode: { type: String, enum: ['disabled', 'fixed', 'percentage'], required: true },
  fixedPaise: paise,
  rateBps: Number,
  graceDays: Number,
  frequency: { type: String, enum: ['one-time', 'daily', 'monthly'], required: true },
  maxPaise: paise,
}, { _id: false });

const feeSchema = new Schema({
  businessId: id, invoiceId: id, period: { type: String, required: true },
  amountPaise: { ...paise, required: true },
  principalPaise: { ...paise, required: true },
  assessedAt: { type: Date, required: true },
  terms: { type: policySchema, required: true },
}, options);
feeSchema.index({ businessId: 1, invoiceId: 1, period: 1 }, { unique: true });

const amendmentSchema = new Schema({
  businessId: id, invoiceId: id,
  previousTerms: { type: policySchema, required: true },
  newTerms: { type: policySchema, required: true },
  reason: String, acceptanceReference: String, acceptedAt: Date,
}, options);
amendmentSchema.index({ businessId: 1, invoiceId: 1, createdAt: -1 });

const notificationSchema = new Schema({
  businessId: id, invoiceId: id, customerId: id,
  eventKey: { type: String, required: true },
  type: { type: String, required: true },
  recipient: String,
  message: String,
  smsTemplateData: { invoice: String, details: String },
  providerCorrelationId: String,
  scheduledAt: { type: Date, required: true },
  expiresAt: Date,
  nextAttemptAt: Date,
  sentAt: Date,
  confirmedAt: Date,
  leaseUntil: Date,
  leaseToken: String,
  attempts: { type: Number, default: 0 },
  status: { type: String, default: 'scheduled' },
  providerStatus: String,
  providerReference: String,
  reason: String,
}, options);
notificationSchema.index({ businessId: 1, invoiceId: 1, eventKey: 1 }, { unique: true });
notificationSchema.index({ status: 1, nextAttemptAt: 1, leaseUntil: 1 });
notificationSchema.index({ businessId: 1, customerId: 1, scheduledAt: -1, _id: -1 });

export const LateFee = mongoose.model('LateFee', feeSchema);
export const TermsAmendment = mongoose.model('TermsAmendment', amendmentSchema);
export const Notification = mongoose.model('Notification', notificationSchema);
