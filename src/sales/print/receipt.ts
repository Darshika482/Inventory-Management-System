/**
 * What goes on a printed bill, as a list of lines. The same list drives the
 * on-screen preview, the ESC/POS text printout and the image printout (for
 * Hindi), so all three always match.
 *
 * Pure: no browser APIs, so it is unit tested.
 */
import { formatQty, mulDivRound, type Paise } from '../money';
import { billLabel, billTimeLabel, formatIstTime } from '../fy';
import { receiptModeLabel, type PaymentReceipt, type ReceivedPayment } from '../paymentReceipt';
import type { ShopInvoice, ShopSettings } from '../types';
import { qrMatrix } from './qr';

export type ReceiptAlign = 'left' | 'center' | 'right';

export type ReceiptLine =
  /** `mono`: a pre-spaced table row, printed exactly as it is (no wrapping). */
  /** `big`: double size. `tall`: double height only. `wide`: double width only. */
  /** `small`: the printer's small font (more letters per line). */
  | {
      kind: 'text';
      text: string;
      align?: ReceiptAlign;
      bold?: boolean;
      big?: boolean;
      tall?: boolean;
      wide?: boolean;
      mono?: boolean;
      small?: boolean;
    }
  /** Left text and right text on one line, e.g. "Total" ... "Rs 789.00". */
  | { kind: 'pair'; left: string; right: string; bold?: boolean; big?: boolean; small?: boolean }
  /** A dashed rule across the paper. */
  | { kind: 'rule' }
  /** `side`: short label/value pairs printed beside the QR (Received, Balance). */
  | { kind: 'qr'; data: string; caption?: string; side?: SideItem[] }
  | { kind: 'feed'; lines: number }
  /** A little white space, in printer dots (8 dots = 1 mm). */
  | { kind: 'gap'; dots: number };

export interface SideItem {
  label: string;
  value: string;
  /** Stands out (e.g. a balance left to pay). */
  strong?: boolean;
}

export interface ReceiptOptions {
  /** Item names in Hindi where known (needs image printing). */
  hindi: boolean;
  /** item id -> Hindi name, used when `hindi` is on. */
  hindiNames?: Record<string, string>;
  /** Print a UPI QR code for the amount due. */
  showUpiQr: boolean;
  /** Paper width, for the item columns. Default 58. */
  widthMm?: 58 | 80;
  /** Name at the top of the printout (e.g. "Surbhi Fall"); defaults to the shop name. */
  billName?: string;
  /** Small line under the name (e.g. "wholesale"). */
  billSubtitle?: string;
  /**
   * A "payment received" receipt for this bill: the bill as it is, titled
   * Payment Receipt, with this payment and the balance left after it.
   * `bill.paidAmount` must include the payment.
   */
  payment?: ReceivedPayment;
}

/** Characters per line: normal font 12 dots wide, small font 9 dots wide. */
export function charsPerLine(widthMm: 58 | 80, smallFont = false): number {
  if (smallFont) return widthMm === 80 ? 64 : 42;
  return widthMm === 80 ? 48 : 32;
}

/** "Rs 1,234.50" — the ₹ sign is not in printer character sets. */
export function receiptMoney(paise: Paise): string {
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100).toLocaleString('en-IN');
  return `${negative ? '-' : ''}Rs ${rupees}.${String(abs % 100).padStart(2, '0')}`;
}

const BILL_TITLES: Record<ShopInvoice['billType'], string> = {
  sale: 'BILL',
  purchase: 'PURCHASE BILL',
  quotation: 'QUOTATION / ESTIMATE',
};

const PAYMENT_LABELS: Record<ShopInvoice['paymentMode'], string> = {
  cash: 'Cash',
  upi: 'UPI',
  credit: 'Udhaar (credit)',
  partial: 'Part paid',
};

/** UPI payment link for the QR code. With no amount, the payer types it. */
export function upiLink(upiId: string, shopName: string, amount?: Paise | null, merchantCode = ''): string {
  const params = new URLSearchParams({ pa: upiId, pn: shopName });
  if (merchantCode.trim()) params.set('mc', merchantCode.trim());
  if (amount && amount > 0) params.set('am', (amount / 100).toFixed(2));
  params.set('cu', 'INR');
  return `upi://pay?${params.toString()}`;
}

/**
 * The shortest UPI link that still fills in the amount, for the printed QR:
 * fewer letters make a QR with fewer, so smaller, squares. The UPI ID keeps a
 * plain "@" and the currency is left out (UPI is always rupees). The payee
 * name is kept only when it does not make the QR any bigger.
 */
export function printedUpiLink(upiId: string, name: string, amount?: Paise | null, merchantCode = ''): string {
  // A merchant account's code stays in, like on the bank's own QR, so apps treat it as a shop payment.
  const mc = merchantCode.trim();
  const base = `upi://pay?pa=${upiId.trim()}${amount && amount > 0 ? `&am=${plainAmount(amount)}` : ''}${
    mc ? `&mc=${encodeURIComponent(mc)}` : ''
  }`;
  const withName = `${base}&pn=${encodeURIComponent(name.trim())}`;
  return name.trim() && qrMatrix(withName).length <= qrMatrix(base).length ? withName : base;
}

export interface UpiPayee {
  upiId: string;
  name: string;
  merchantCode: string;
}

/**
 * Who a bill's QR pays: the UPI ID chosen in Shop settings, with the name and
 * merchant code from that account's bank QR. Null when no UPI ID is set.
 */
export function upiPayee(settings: ShopSettings, fallbackName: string = settings.shopName): UpiPayee | null {
  const upiId = settings.upiId.trim();
  if (!upiId) return null;
  const account = (settings.upiAccounts ?? []).find((a) => a.upiId.trim().toLowerCase() === upiId.toLowerCase());
  return { upiId, name: account?.payeeName.trim() || fallbackName, merchantCode: account?.merchantCode.trim() ?? '' };
}

/**
 * Amount for a bill's UPI QR, filled in when the customer scans: what is still
 * due, otherwise the bill total (bills are often saved as "received" before the
 * customer pays by scanning). null only for a zero bill.
 */
export function upiQrAmount(bill: ShopInvoice): Paise | null {
  const due = bill.billType === 'quotation' ? 0 : bill.total - bill.paidAmount;
  if (due > 0) return due;
  return bill.total > 0 ? bill.total : null;
}

/** 126000 -> "1260", 1750 -> "17.5", 1825 -> "18.25": plain numbers like a Vyapar bill, no "Rs". */
export function plainAmount(paise: Paise): string {
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rest = abs % 100;
  // No trailing zero after the point: 17.5, not 17.50.
  const paisePart = rest ? `.${String(rest).padStart(2, '0').replace(/0$/, '')}` : '';
  return `${negative ? '-' : ''}${Math.floor(abs / 100)}${paisePart}`;
}

/** '2026-10-03' -> '03/10/2026' */
export function slashDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

/** Item table column widths (characters), for the small font's line. */
function columns(width: number) {
  if (width >= 64) return { no: 4, qty: 8, price: 11, amount: 12, name: width - 4 - 8 - 11 - 12 };
  return { no: 3, qty: 6, price: 8, amount: 9, name: width - 3 - 6 - 8 - 9 };
}

/** White space between two products in the item table, in dots (about 1.5 mm). */
export const ITEM_GAP = 12;

/** White space between the heading, bill detail and total lines, in dots (about 1.5 mm), so they never run together. */
export const LINE_GAP = 12;

/** Spaces kept in front of every number, so Qty, Price and Amount never run together. */
const NUMBER_GAP = '  ';

function fit(text: string, width: number): string {
  return text.length > width ? text.slice(0, width) : text;
}

/** Builds receipt lines: adds white space between rows of text, as on the bill. */
function lineBuilder(widthMm: 58 | 80) {
  const lines: ReceiptLine[] = [];
  // Like the Vyapar bill: the shop name in the normal font at double width,
  // everything else in the small font, not bold, with room between the rows.
  const width = charsPerLine(widthMm, true);
  const mono = (text: string, bold = false): ReceiptLine => ({ kind: 'text', text, mono: true, small: true, bold });
  /** Adds a line with a little white space above it when it follows another line of text. */
  const spaced = (line: ReceiptLine) => {
    const prev = lines[lines.length - 1];
    if (prev && (prev.kind === 'text' || prev.kind === 'pair')) lines.push({ kind: 'gap', dots: LINE_GAP });
    lines.push(line);
  };
  const centred = (text: string): Extract<ReceiptLine, { kind: 'text' }> => ({ kind: 'text', text, align: 'center', small: true });
  // Totals:   label   :   amount
  const label = width >= 48 ? 20 : 14;
  const total = (name: string, amount: string, bold = false) =>
    spaced(mono(`  ${name.padEnd(label)}:${amount.padStart(width - 3 - label)}`, bold));
  /** Shop name, address, phone (and GSTIN), the same on every printout. */
  const shopHeader = (settings: ShopSettings, options: ReceiptOptions, gst: boolean) => {
    lines.push({ kind: 'text', text: options.billName?.trim() || settings.shopName, align: 'center', wide: true });
    if (options.billSubtitle?.trim()) spaced(centred(options.billSubtitle.trim()));
    if (settings.address) spaced(centred(settings.address));
    if (settings.phone) spaced(centred(`Ph.No.: ${settings.phone}`));
    if (gst && settings.gstin) spaced(centred(`GSTIN: ${settings.gstin}`));
    lines.push({ kind: 'rule' });
  };
  return { lines, width, mono, spaced, centred, total, shopHeader };
}

export function layoutReceipt(bill: ShopInvoice, settings: ShopSettings, options: ReceiptOptions): ReceiptLine[] {
  const { lines, width, mono, spaced, centred, total, shopHeader } = lineBuilder(options.widthMm ?? 58);
  const col = columns(width);
  const due = bill.billType === 'quotation' ? 0 : bill.total - bill.paidAmount;
  const payment = bill.billType === 'sale' ? options.payment : undefined;

  shopHeader(settings, options, bill.isGst);

  // Bill details
  const title = payment
    ? 'Payment Receipt'
    : bill.billType === 'quotation'
      ? 'Estimate'
      : bill.billType === 'purchase'
        ? 'Purchase'
        : bill.isGst
          ? 'Tax Invoice'
          : 'Invoice';
  lines.push(payment ? { ...centred(title), bold: true } : centred(title));
  if (bill.status === 'cancelled') spaced({ ...centred('*** CANCELLED ***'), bold: true });
  if (payment) {
    // The day the money came; the bill's own date under it.
    spaced({ kind: 'pair', left: bill.partyName || 'Cash Sale', right: `Date: ${slashDate(payment.date)}`, small: true });
    spaced({ kind: 'pair', left: `Bill No: ${billLabel(bill.billNumber) ?? 'pending'}`, right: formatIstTime(payment.at), small: true });
    spaced({ kind: 'text', text: `Bill date: ${slashDate(bill.billDate)}`, small: true });
    spaced({ kind: 'text', text: `Payment mode: ${receiptModeLabel(payment.mode)}`, small: true });
  } else {
    spaced({ kind: 'pair', left: bill.partyName || 'Cash Sale', right: `Date: ${slashDate(bill.billDate)}`, small: true });
    spaced({ kind: 'pair', left: `Bill No: ${billLabel(bill.billNumber) ?? 'pending'}`, right: billTimeLabel(bill), small: true });
  }
  if (bill.partyGstin) spaced({ kind: 'text', text: `GSTIN: ${bill.partyGstin}`, small: true });
  // Which transport the goods went by.
  if (bill.billType === 'sale' && bill.bilty && (bill.bilty.biltyNo || bill.bilty.transportName)) {
    const b = bill.bilty;
    spaced({
      kind: 'text',
      text: [b.biltyNo ? `Bilty: ${b.biltyNo}` : '', b.transportName, b.biltyDate ? slashDate(b.biltyDate) : ''].filter(Boolean).join(' | '),
      small: true,
    });
  }
  lines.push({ kind: 'rule' });

  // Item table:  # Name   Qty  Price  Amount
  lines.push(
    mono(
      '#'.padEnd(col.no) +
        'Name'.padEnd(col.name) +
        'Qty'.padStart(col.qty) +
        'Price'.padStart(col.price) +
        'Amount'.padStart(col.amount)
    )
  );
  lines.push({ kind: 'rule' });
  bill.lines.forEach((line, i) => {
    // A little space between products, so the rows do not look crowded.
    if (i > 0) lines.push({ kind: 'gap', dots: ITEM_GAP });
    const hindiName = options.hindi && line.itemId ? options.hindiNames?.[line.itemId] : undefined;
    const name = hindiName || line.itemName;
    // Long names continue on the next lines, in the name column.
    const gross = mulDivRound(line.qty, line.rate, 1000);
    // Numbers are never cut: a big one takes room from the name column instead.
    const numbers =
      `${NUMBER_GAP}${formatQty(line.qty)}`.padStart(col.qty) +
      `${NUMBER_GAP}${plainAmount(line.rate)}`.padStart(col.price) +
      `${NUMBER_GAP}${plainAmount(gross)}`.padStart(col.amount);
    const nameWidth = Math.max(4, width - col.no - numbers.length);
    const nameRows = wrapText(name, nameWidth);
    lines.push(mono(fit(String(i + 1), col.no - 1).padEnd(col.no) + fit(nameRows[0], nameWidth).padEnd(nameWidth) + numbers));
    // Long names continue on the next rows, under the name column.
    for (const rest of nameRows.slice(1)) lines.push(mono(' '.repeat(col.no) + fit(rest, width - col.no)));
  });
  lines.push({ kind: 'rule' });

  lines.push(mono(plainAmount(bill.itemsTotal).padStart(width)));
  if (bill.discount > 0) {
    const pct = bill.discountPercent !== null ? ` ${bill.discountPercent / 100}%` : '';
    total(`Discount${pct}`, `-${plainAmount(bill.discount)}`);
  }
  if (bill.isGst) {
    // One tax line per rate (not split into CGST and SGST), worked out the same way as the bill.
    const byRate = new Map<number, number>();
    for (const line of bill.lines) {
      if (line.taxAmount === 0) continue;
      byRate.set(line.gstRate, (byRate.get(line.gstRate) ?? 0) + line.taxAmount);
    }
    total('Taxable', plainAmount(bill.subtotal));
    for (const [rate, tax] of Array.from(byRate.entries()).sort((a, b) => a[0] - b[0])) {
      total(`${bill.isInterstate ? 'IGST' : 'GST'} ${rate}%`, plainAmount(tax));
    }
  }
  if (bill.roundOff !== 0) total('Round off', `${bill.roundOff > 0 ? '+' : ''}${plainAmount(bill.roundOff)}`);
  total('Total', plainAmount(bill.total));
  // With a QR, Received and Balance go beside it; without one, under the total.
  const payee = upiPayee(settings, options.billName?.trim() || settings.shopName);
  // A payment receipt shows a QR only for a balance still to pay.
  const qrShown = Boolean(
    options.showUpiQr && payee && bill.billType === 'sale' && bill.status !== 'cancelled' && (!payment || due > 0)
  );
  let side: SideItem[];
  if (payment) {
    // What was paid before, what came now; the balance still to pay goes beside the QR.
    const settled = payment.settled ?? 0;
    const earlier = Math.max(0, bill.paidAmount - payment.amount - settled);
    if (earlier > 0) total('Paid earlier', plainAmount(earlier));
    total('Received now', plainAmount(payment.amount), true);
    if (settled > 0) total('Settled', plainAmount(settled));
    side = [{ label: 'Balance due', value: plainAmount(Math.max(0, due)), strong: due > 0 }];
  } else {
    side =
      bill.billType === 'quotation'
        ? []
        : [
            { label: 'Received', value: plainAmount(bill.paidAmount) },
            { label: 'Balance', value: plainAmount(Math.max(0, due)), strong: due > 0 },
          ];
  }
  if (!qrShown) for (const item of side) total(item.label, item.value, item.strong);
  if (bill.isGst && bill.ratesIncludeGst) spaced({ kind: 'text', text: '(GST included in rates)', align: 'center', small: true });
  if (payment) spaced({ ...centred(due > 0 ? 'Thank you for the payment' : 'Bill fully paid. Thank you!'), bold: true });

  // UPI QR on every sale bill: with the amount due (or the UPI total), else plain.
  // The QR comes last, so the bill itself is complete whatever the printer does with it.
  // No line under it: the amount is already filled in when the customer scans.
  if (qrShown && payee) {
    lines.push({ kind: 'feed', lines: 1 });
    lines.push({
      kind: 'qr',
      data: printedUpiLink(payee.upiId, payee.name, upiQrAmount(bill), payee.merchantCode),
      side,
    });
  }
  lines.push({ kind: 'feed', lines: 3 });
  return lines;
}

/**
 * The printout for a payment receipt. On one bill: the bill itself with the
 * payment and the balance left (see `payment` in ReceiptOptions). On the
 * customer's account: what the money went towards, and what is left to pay.
 */
export function layoutPaymentReceipt(receipt: PaymentReceipt, settings: ShopSettings, options: ReceiptOptions): ReceiptLine[] {
  if (receipt.kind === 'bill') return layoutReceipt(receipt.bill, settings, { ...options, payment: receipt.payment });

  const { lines, width, mono, spaced, centred, total, shopHeader } = lineBuilder(options.widthMm ?? 58);
  const { payment, dueAfter } = receipt;
  shopHeader(settings, options, Boolean(receipt.partyGstin));

  lines.push({ ...centred('Payment Receipt'), bold: true });
  spaced({ kind: 'pair', left: receipt.partyName || 'Customer', right: `Date: ${slashDate(payment.date)}`, small: true });
  spaced({ kind: 'pair', left: `Payment mode: ${receiptModeLabel(payment.mode)}`, right: formatIstTime(payment.at), small: true });
  if (receipt.partyGstin) spaced({ kind: 'text', text: `GSTIN: ${receipt.partyGstin}`, small: true });
  lines.push({ kind: 'rule' });

  // Towards                 Amount
  const amountWidth = width >= 64 ? 12 : 10;
  lines.push(mono('Towards'.padEnd(width - amountWidth) + 'Amount'.padStart(amountWidth)));
  lines.push({ kind: 'rule' });
  receipt.parts.forEach((part, i) => {
    // More room between the parts than between bill items: each part has two lines.
    if (i > 0) lines.push({ kind: 'gap', dots: ITEM_GAP * 2 });
    const amount = `${NUMBER_GAP}${plainAmount(part.amount)}`.padStart(amountWidth);
    const name =
      part.kind === 'old'
        ? 'Old balance'
        : `Bill ${billLabel(part.billNumber) ?? ''} (${slashDate(part.billDate)})`.replace('Bill  (', 'Bill (');
    const nameWidth = width - amount.length;
    const rows = wrapText(name, nameWidth);
    lines.push(mono(fit(rows[0], nameWidth).padEnd(nameWidth) + amount));
    for (const rest of rows.slice(1)) lines.push(mono(fit(rest, width)));
    if (part.kind === 'bill') {
      // Its own bold line, with space above, so it is easy to see.
      lines.push({ kind: 'gap', dots: LINE_GAP });
      lines.push(mono(`  ${part.leftAfter > 0 ? `>> Left on bill: ${plainAmount(part.leftAfter)}` : '>> BILL CLEARED <<'}`, true));
    }
  });
  lines.push({ kind: 'rule' });

  if (receipt.dueBefore > 0) total('Due before', plainAmount(receipt.dueBefore));
  total('Received now', plainAmount(payment.amount), true);
  if ((payment.settled ?? 0) > 0) total('Settled', plainAmount(payment.settled ?? 0));
  const payee = upiPayee(settings, options.billName?.trim() || settings.shopName);
  const qrShown = Boolean(options.showUpiQr && payee && dueAfter > 0);
  const side: SideItem[] = [{ label: 'Balance due', value: plainAmount(dueAfter), strong: dueAfter > 0 }];
  if (!qrShown) for (const item of side) total(item.label, item.value, item.strong);
  spaced({ ...centred(dueAfter > 0 ? 'Thank you for the payment' : 'All paid. Thank you!'), bold: true });

  if (qrShown && payee) {
    lines.push({ kind: 'feed', lines: 1 });
    lines.push({ kind: 'qr', data: printedUpiLink(payee.upiId, payee.name, dueAfter, payee.merchantCode), side });
  }
  lines.push({ kind: 'feed', lines: 3 });
  return lines;
}

/** Splits text into pieces of at most `width` characters, breaking at spaces where possible. */
export function wrapText(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let current = '';
  for (const word of words) {
    if (word.length > width) {
      if (current) out.push(current);
      for (let i = 0; i < word.length; i += width) out.push(word.slice(i, i + width));
      current = out.pop() ?? '';
      continue;
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length > width) {
      out.push(current);
      current = word;
    } else current = next;
  }
  if (current || out.length === 0) out.push(current);
  return out;
}

/** Fits a left and right text into one line of `width` characters (wrapping the left part if needed). */
export function pairToRows(left: string, right: string, width: number): string[] {
  const room = width - right.length - 1;
  if (room < 4) return [...wrapText(left, width), right.padStart(width)];
  const leftRows = wrapText(left, room);
  const last = leftRows.pop() ?? '';
  return [...leftRows, last.padEnd(width - right.length) + right];
}

/** The receipt as plain fixed-width text rows (used by tests); small-font rows are longer. */
export function receiptToTextRows(lines: ReceiptLine[], widthMm: 58 | 80): string[] {
  const rows: string[] = [];
  for (const line of lines) {
    const width = charsPerLine(widthMm, 'small' in line && Boolean(line.small));
    switch (line.kind) {
      case 'rule':
        rows.push('-'.repeat(charsPerLine(widthMm, true)));
        break;
      case 'feed':
        for (let i = 0; i < line.lines; i++) rows.push('');
        break;
      case 'gap':
        break;
      case 'qr':
        rows.push('[QR]');
        for (const item of line.side ?? []) rows.push(`[QR]  ${item.label}: ${item.value}`);
        if (line.caption) rows.push(...wrapText(line.caption, width).map((r) => centre(r, width)));
        break;
      case 'pair': {
        const w = line.big ? Math.floor(width / 2) : width;
        rows.push(...pairToRows(line.left, line.right, w));
        break;
      }
      case 'text': {
        if (line.mono) {
          rows.push(line.text);
          break;
        }
        const w = line.big || line.wide ? Math.floor(width / 2) : width;
        for (const r of wrapText(line.text, w)) {
          rows.push(line.align === 'center' ? centre(r, w) : line.align === 'right' ? r.padStart(w) : r);
        }
        break;
      }
    }
  }
  return rows;
}

function centre(text: string, width: number): string {
  const pad = Math.max(0, Math.floor((width - text.length) / 2));
  return ' '.repeat(pad) + text;
}
