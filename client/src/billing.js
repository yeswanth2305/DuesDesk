const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const dates = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' });
const maxPaise = BigInt(Number.MAX_SAFE_INTEGER);

export function money(paise) {
  const amount = BigInt(paise);
  const absolute = amount < 0n ? -amount : amount;
  const fraction = String(absolute % 100n).padStart(2, '0');
  const text = rupees.formatToParts(absolute / 100n)
    .map((part) => part.type === 'fraction' ? fraction : part.value)
    .join('');
  return amount < 0n ? `-${text}` : text;
}

export function date(value) {
  return dates.format(new Date(value));
}

export function invoiceReference(invoice) {
  return `#${invoice._id.slice(-8).toUpperCase()}`;
}

export function payable(invoice) {
  return invoice.balancePaise + (invoice.lateFeeBalancePaise ?? 0);
}

export function received(invoice) {
  return invoice.totalPaise + (invoice.lateFeesPaise ?? 0) - payable(invoice);
}

export function invoiceStatus(invoice) {
  if (payable(invoice) === 0) return 'Paid';
  if (invoice.balancePaise < invoice.totalPaise) return 'Part paid';
  return 'Unpaid';
}

export function scaledInteger(value) {
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(value.trim());
  if (!match) return null;
  const amount = BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
  return amount <= maxPaise ? Number(amount) : null;
}

export function decimalAmount(paise) {
  const amount = BigInt(paise);
  return `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;
}

export function previewInvoice(lines) {
  let subtotal = 0n;
  let gst = 0n;
  const items = [];

  for (const [index, line] of lines.entries()) {
    const description = line.description.trim();
    if (!description || description.length > 250) {
      return { error: `Enter a description of 1 to 250 characters for item ${index + 1}.` };
    }
    const quantity = Number(line.quantity);
    const unitPricePaise = scaledInteger(line.price);
    const gstRateBps = scaledInteger(line.gst);
    if (!/^\d+$/.test(line.quantity) || !Number.isSafeInteger(quantity) || quantity < 1 ||
      unitPricePaise === null || unitPricePaise < 1 || gstRateBps === null || gstRateBps > 10000) {
      return { error: 'Check quantities, unit prices, and GST rates. Use up to two decimal places for prices and rates.' };
    }

    const lineSubtotal = BigInt(quantity) * BigInt(unitPricePaise);
    subtotal += lineSubtotal;
    gst += (lineSubtotal * BigInt(gstRateBps) + 5000n) / 10000n;
    items.push({ description, quantity, unitPricePaise, gstRateBps });
  }

  const total = subtotal + gst;
  if (total > maxPaise) return { error: 'Invoice amount exceeds the supported paise range.' };
  return { items, subtotal, gst, total };
}
