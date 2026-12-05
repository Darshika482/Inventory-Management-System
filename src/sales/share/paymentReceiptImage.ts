/**
 * The "payment received" receipt as a picture or PDF, to send on WhatsApp or
 * save. Same look as the bill picture (billImage.ts). On one bill it is that
 * bill with the payment; on the customer's account it lists what the money
 * went towards. Both show what is still left to pay. Browser only.
 */
import { billLabel, formatBillDate } from '../fy';
import { formatRupees } from '../money';
import { receiptPartyName, type PaymentReceipt } from '../paymentReceipt';
import { qrMatrix } from '../print/qr';
import { upiLink, upiPayee } from '../print/receipt';
import type { ShopSettings } from '../types';
import { drawBillCanvas, drawPaymentBanner } from './billImage';

const NAVY = '#0F172A';
const AMBER = '#F59E0B';
const SLATE_500 = '#64748B';
const SLATE_200 = '#E2E8F0';
const SLATE_100 = '#F1F5F9';
const RED = '#B91C1C';
const GREEN = '#047857';
const FONT = '"Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';

const W = 1080;
const PAD = 64;

export async function drawPaymentReceiptCanvas(receipt: PaymentReceipt, settings: ShopSettings): Promise<HTMLCanvasElement> {
  if (receipt.kind === 'bill') return drawBillCanvas(receipt.bill, settings, receipt.payment);

  try {
    await document.fonts?.ready;
  } catch {
    // Draw with whatever font is there.
  }

  const draft = document.createElement('canvas');
  draft.width = W;
  draft.height = 5000;
  const ctx = draft.getContext('2d');
  if (!ctx) throw new Error('This phone cannot draw the receipt.');

  const font = (size: number, weight = 500) => {
    ctx.font = `${weight} ${size}px ${FONT}`;
  };
  const text = (value: string, x: number, y: number, align: CanvasTextAlign = 'left', color = NAVY) => {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(value, x, y);
  };
  const fit = (value: string, maxWidth: number) => {
    if (ctx.measureText(value).width <= maxWidth) return value;
    let cut = value;
    while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
    return `${cut}…`;
  };
  const roundRect = (x: number, y: number, w: number, h: number, r: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  };

  /** A bold tag under a bill: green "✓ BILL CLEARED", or red "₹300.00 LEFT ON THIS BILL". */
  const drawStatusTag = (top: number, leftAfter: number) => {
    const cleared = leftAfter <= 0;
    const label = cleared ? 'BILL CLEARED' : `${formatRupees(leftAfter, true)} LEFT ON THIS BILL`;
    font(24, 800);
    const tickW = cleared ? 34 : 0;
    const w = ctx.measureText(label).width + tickW + 40;
    const h = 46;
    const x = PAD + 24;
    roundRect(x, top, w, h, h / 2, cleared ? '#DCFCE7' : '#FEE2E2');
    const color = cleared ? GREEN : RED;
    if (cleared) {
      // A drawn tick: the font may not have one.
      ctx.strokeStyle = color;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(x + 20, top + 24);
      ctx.lineTo(x + 28, top + 32);
      ctx.lineTo(x + 42, top + 15);
      ctx.stroke();
    }
    text(label, x + 20 + tickW, top + 32, 'left', color);
  };

  const shopName = settings.shopName || 'Akshay Traders';
  const { payment, dueAfter } = receipt;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, draft.height);

  // --- Header band: logo mark, shop name, contact (as on the bill) ---
  const headerH = settings.gstin && receipt.partyGstin ? 250 : 220;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, W, headerH);
  roundRect(PAD, 52, 116, 116, 26, AMBER);
  font(50, 800);
  text('AT', PAD + 58, 128, 'center', NAVY);
  const nameX = PAD + 150;
  font(54, 800);
  text(fit(shopName, W - nameX - PAD), nameX, 100, 'left', '#FFFFFF');
  font(26, 500);
  const contact = [settings.address, settings.phone ? `Ph: ${settings.phone}` : ''].filter(Boolean).join('  •  ');
  if (contact) text(fit(contact, W - nameX - PAD), nameX, 146, 'left', '#CBD5E1');
  if (settings.gstin && receipt.partyGstin) {
    font(26, 600);
    text(`GSTIN: ${settings.gstin}`, nameX, 186, 'left', '#FCD34D');
  }
  ctx.fillStyle = AMBER;
  ctx.fillRect(0, headerH, W, 10);

  // --- Title and date ---
  let y = headerH + 90;
  font(40, 800);
  text('PAYMENT RECEIPT', PAD, y);
  font(26, 600);
  text(formatBillDate(payment.date), W - PAD, y, 'right', SLATE_500);

  // --- Received from ---
  y += 60;
  const boxH = 96 + (receipt.partyGstin ? 32 : 0);
  roundRect(PAD, y, W - PAD * 2, boxH, 18, SLATE_100);
  font(22, 600);
  text('RECEIVED FROM', PAD + 28, y + 38, 'left', SLATE_500);
  font(32, 700);
  text(fit(receipt.partyName || 'Customer', W - PAD * 2 - 56), PAD + 28, y + 78);
  if (receipt.partyGstin) {
    font(24, 500);
    text(`GSTIN: ${receipt.partyGstin}`, PAD + 28, y + 110, 'left', SLATE_500);
  }
  y += boxH + 44;

  // --- Payment received, and what is still to pay ---
  y = drawPaymentBanner(ctx, y, payment, dueAfter) + 56;

  // --- What the money went towards ---
  roundRect(PAD, y, W - PAD * 2, 60, 12, NAVY);
  font(22, 700);
  text('TOWARDS', PAD + 24, y + 39, 'left', '#FFFFFF');
  text('AMOUNT', W - PAD - 24, y + 39, 'right', '#FFFFFF');
  y += 60;
  receipt.parts.forEach((part, i) => {
    // Bills get room for a clear status tag under the name, with space around it.
    const rowH = part.kind === 'bill' ? 150 : 96;
    if (i % 2 === 1) {
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(PAD, y, W - PAD * 2, rowH);
    }
    font(28, 600);
    const label =
      part.kind === 'old'
        ? 'Old balance'
        : `Bill ${billLabel(part.billNumber) ?? ''}  •  ${formatBillDate(part.billDate)}`.replace('Bill   •', 'Bill  •');
    text(fit(label, W - PAD * 2 - 300), PAD + 24, y + 58);
    font(28, 700);
    text(formatRupees(part.amount, true), W - PAD - 24, y + 58, 'right', GREEN);
    if (part.kind === 'bill') drawStatusTag(y + 82, part.leftAfter);
    y += rowH;
    ctx.fillStyle = SLATE_200;
    ctx.fillRect(PAD, y - 1, W - PAD * 2, 1);
  });

  // --- Totals ---
  y += 56;
  const labelX = 560;
  const valueX = W - PAD - 20;
  const row = (label: string, value: string, color = NAVY, weight = 500) => {
    font(28, weight);
    text(label, labelX, y, 'left', SLATE_500);
    font(28, weight === 500 ? 600 : weight);
    text(value, valueX, y, 'right', color);
    y += 50;
  };
  if (receipt.dueBefore > 0) row('Due before', formatRupees(receipt.dueBefore, true));
  row('Received now', `− ${formatRupees(payment.amount, true)}`, GREEN, 700);
  if ((payment.settled ?? 0) > 0) row('Settled (let go)', `− ${formatRupees(payment.settled ?? 0, true)}`, SLATE_500);
  y += 6;
  roundRect(labelX - 24, y, valueX - labelX + 44, 86, 16, NAVY);
  font(28, 700);
  text('BALANCE DUE', labelX, y + 55, 'left', '#FCD34D');
  font(40, 800);
  text(formatRupees(dueAfter, true), valueX, y + 58, 'right', '#FFFFFF');
  y += 86 + 56;

  // --- UPI QR for what is left to pay ---
  const payee = upiPayee(settings);
  if (payee && dueAfter > 0) {
    const matrix = qrMatrix(upiLink(payee.upiId, payee.name, dueAfter, payee.merchantCode));
    const scale = Math.floor(280 / matrix.length);
    const size = matrix.length * scale;
    const qx = (W - size) / 2;
    roundRect(qx - 28, y, size + 56, size + 150, 24, SLATE_100);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(qx, y + 28, size, size);
    ctx.fillStyle = '#000000';
    matrix.forEach((r, ri) => r.forEach((dark, ci) => dark && ctx.fillRect(qx + ci * scale, y + 28 + ri * scale, scale, scale)));
    font(28, 700);
    text(`Scan to pay ${formatRupees(dueAfter)}`, W / 2, y + size + 80, 'center');
    font(22, 500);
    text(fit(settings.upiId, size + 20), W / 2, y + size + 116, 'center', SLATE_500);
    y += size + 150 + 56;
  }

  font(30, 700);
  text(dueAfter > 0 ? 'Thank you for the payment!' : 'All paid. Thank you!', W / 2, y, 'center', dueAfter > 0 ? NAVY : GREEN);
  y += 10;

  // --- Footer ---
  y += 40;
  ctx.fillStyle = AMBER;
  ctx.fillRect(PAD, y, W - PAD * 2, 4);
  y += 48;
  font(22, 500);
  text(`${shopName}${settings.phone ? `  •  ${settings.phone}` : ''}`, W / 2, y, 'center', SLATE_500);
  y += 56;

  // Crop to what was drawn.
  const out = document.createElement('canvas');
  out.width = W;
  out.height = Math.ceil(y);
  out.getContext('2d')!.drawImage(draft, 0, 0);
  return out;
}

/** "Akshay-Traders-Receipt-12-2026-12-02.png" (bill) or "Akshay-Traders-Receipt-Ramesh-Kumar-2026-12-02.png". */
export function paymentReceiptFileName(receipt: PaymentReceipt, ext: 'png' | 'pdf'): string {
  const who =
    receipt.kind === 'bill' && receipt.bill.billNumber
      ? (billLabel(receipt.bill.billNumber) ?? '')
      : receiptPartyName(receipt);
  const name = who.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'Customer';
  return `Akshay-Traders-Receipt-${name}-${receipt.payment.date}.${ext}`;
}

export async function paymentReceiptImageFile(receipt: PaymentReceipt, settings: ShopSettings): Promise<File> {
  const canvas = await drawPaymentReceiptCanvas(receipt, settings);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('The receipt picture could not be made.');
  return new File([blob], paymentReceiptFileName(receipt, 'png'), { type: 'image/png' });
}

export async function paymentReceiptPdfFile(receipt: PaymentReceipt, settings: ShopSettings): Promise<File> {
  const canvas = await drawPaymentReceiptCanvas(receipt, settings);
  // A4 width; the page is as long as the receipt.
  const pageW = 595;
  const pageH = Math.round((canvas.height * pageW) / canvas.width);
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: [pageW, pageH], orientation: 'portrait', compress: true });
  pdf.setProperties({ title: `${settings.shopName || 'Akshay Traders'} payment receipt`, author: settings.shopName });
  // JPEG keeps the file small enough to send on WhatsApp.
  pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
  return new File([pdf.output('blob')], paymentReceiptFileName(receipt, 'pdf'), { type: 'application/pdf' });
}
