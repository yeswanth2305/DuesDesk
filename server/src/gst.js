import { HttpError } from './http.js';
import { bodyObject, integer, requiredText } from './validation.js';

function safePaise(amount) {
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new HttpError(400, 'Invoice amount exceeds the supported paise range.');
  }
  return Number(amount);
}

export function calculateInvoice(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 100) {
    throw new HttpError(400, 'Invoice must contain 1 to 100 items.');
  }

  let subtotal = 0n;
  let gst = 0n;
  const items = input.map((value) => {
    const item = bodyObject(value);
    const description = requiredText(item.description, 'description', 250);
    const quantity = integer(item.quantity, 'quantity', 1);
    const unitPricePaise = integer(item.unitPricePaise, 'unitPricePaise', 1);
    const gstRateBps = integer(item.gstRateBps, 'gstRateBps', 0, 10000);
    const lineSubtotal = BigInt(quantity) * BigInt(unitPricePaise);
    const lineGst = (lineSubtotal * BigInt(gstRateBps) + 5000n) / 10000n;
    subtotal += lineSubtotal;
    gst += lineGst;

    return {
      description, quantity, unitPricePaise, gstRateBps,
      subtotalPaise: safePaise(lineSubtotal),
      gstPaise: safePaise(lineGst),
      totalPaise: safePaise(lineSubtotal + lineGst),
    };
  });

  const totalPaise = safePaise(subtotal + gst);
  return {
    items, totalPaise, balancePaise: totalPaise,
    subtotalPaise: safePaise(subtotal), gstPaise: safePaise(gst),
  };
}
