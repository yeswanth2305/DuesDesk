import { HttpError } from './http.js';

const DAY_MS = 86400000;
const KOLKATA_OFFSET = 330 * 60000;

export function localDate(time) {
  return new Date(time.getTime() + KOLKATA_OFFSET).toISOString().slice(0, 10);
}

export function shiftDays(day, days) {
  return new Date(Date.parse(day + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10);
}

export function dateInput(value) {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, 'Due date must use YYYY-MM-DD in Asia/Kolkata.');
  }
  const parsed = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, 'Invalid due date.');
  }
  return value;
}

export function localTime(day, hour = 0) {
  return new Date(Date.parse(day + 'T00:00:00Z') + hour * 3600000 - KOLKATA_OFFSET);
}

export function monthlyDate(anchor, months) {
  const [year, month, day] = anchor.split('-').map(Number);
  const maxDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + months - 1, Math.min(day, maxDay))).toISOString().slice(0, 10);
}
