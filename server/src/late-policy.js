import { HttpError } from './http.js';
import { bodyObject, integer } from './validation.js';
import { localDate, localTime, monthlyDate, shiftDays } from './billing-calendar.js';

export const disabledPolicy = Object.freeze({
  mode: 'disabled', fixedPaise: 0, rateBps: 0, graceDays: 0, frequency: 'one-time', maxPaise: 0,
});

export function policyInput(value) {
  const policy = bodyObject(value);
  if (!['disabled', 'fixed', 'percentage'].includes(policy.mode)) {
    throw new HttpError(400, 'Choose a valid late-fee mode.');
  }
  if (policy.mode === 'disabled') return { ...disabledPolicy };
  if (!['one-time', 'daily', 'monthly'].includes(policy.frequency)) {
    throw new HttpError(400, 'Choose a valid late-fee frequency.');
  }
  return {
    mode: policy.mode,
    fixedPaise: policy.mode === 'fixed' ? integer(policy.fixedPaise, 'Fixed fee', 1) : 0,
    rateBps: policy.mode === 'percentage' ? integer(policy.rateBps, 'Percentage basis points', 1, 10000) : 0,
    graceDays: integer(policy.graceDays, 'Grace days', 0, 365),
    frequency: policy.frequency,
    maxPaise: integer(policy.maxPaise, 'Maximum fee', 1),
  };
}

export function feeStart(dueDate, policy, effectiveAt) {
  if (!dueDate || policy.mode === 'disabled') return null;
  const eligible = localTime(shiftDays(dueDate, policy.graceDays + 1));
  return new Date(Math.max(eligible.getTime(), effectiveAt.getTime()));
}

export function feePeriod(invoice, now) {
  const { latePolicy: policy, dueDate } = invoice;
  const anchor = shiftDays(dueDate, policy.graceDays + 1);
  const today = localDate(now);
  if (policy.frequency === 'one-time') return { key: 'once', next: null };
  if (policy.frequency === 'daily') return { key: 'day:' + today, next: localTime(shiftDays(today, 1)) };

  const [year, month] = today.split('-').map(Number);
  const [anchorYear, anchorMonth] = anchor.split('-').map(Number);
  let months = (year - anchorYear) * 12 + month - anchorMonth;
  if (monthlyDate(anchor, months) > today) months--;
  return { key: 'month:' + monthlyDate(anchor, months), next: localTime(monthlyDate(anchor, months + 1)) };
}

export function feeAmount(invoice) {
  const policy = invoice.latePolicy;
  const assessed = invoice.lateFeesPaise ?? 0;
  const raw = policy.mode === 'fixed'
    ? BigInt(policy.fixedPaise)
    : (BigInt(invoice.balancePaise) * BigInt(policy.rateBps) + 5000n) / 10000n;
  const cap = BigInt(Math.min(policy.maxPaise - assessed, Number.MAX_SAFE_INTEGER - invoice.totalPaise - assessed));
  if (cap <= 0n) return 0;
  return Number(raw > cap ? cap : raw);
}
