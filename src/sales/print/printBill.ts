/** Builds a bill's printout with this phone's printer choices and sends it. */
import { readCache } from '../cache';
import type { PaymentReceipt } from '../paymentReceipt';
import type { ShopInvoice, ShopItem, ShopSettings } from '../types';
import { encodeImageReceipt, encodeReceipt, testPageLines } from './escpos';
import { getPrinterPrefs, printBytes, type PrintResult } from './printer';
import { loadBillFont, renderReceiptPixels, renderSideText } from './raster';
import { layoutPaymentReceipt, layoutReceipt, upiPayee, type ReceiptLine, type ReceiptOptions } from './receipt';

// Fetch the bill font now, so the first print does not wait for it.
if (getPrinterPrefs().billFont === 'roboto-mono') void loadBillFont();

/** item id -> Hindi name, from the items kept on this phone. */
function hindiNames(): Record<string, string> {
  const items = readCache<ShopItem[]>('items') ?? [];
  return Object.fromEntries(items.filter((i) => i.nameHi.trim()).map((i) => [i.id, i.nameHi]));
}

/** This phone's printer choices, as layout options. */
function receiptOptions(settings: ShopSettings): ReceiptOptions {
  const prefs = getPrinterPrefs();
  return {
    hindi: prefs.hindi,
    hindiNames: prefs.hindi ? hindiNames() : undefined,
    showUpiQr: prefs.showUpiQr,
    widthMm: settings.printerWidthMm,
    billName: prefs.billName,
    billSubtitle: prefs.billSubtitle,
  };
}

export function receiptLinesFor(bill: ShopInvoice, settings: ShopSettings): ReceiptLine[] {
  return layoutReceipt(bill, settings, receiptOptions(settings));
}

/** A "payment received" receipt, with this phone's printer choices. */
export function paymentReceiptLinesFor(receipt: PaymentReceipt, settings: ShopSettings): ReceiptLine[] {
  return layoutPaymentReceipt(receipt, settings, receiptOptions(settings));
}

async function encode(lines: ReceiptLine[], widthMm: 58 | 80): Promise<Uint8Array> {
  const prefs = getPrinterPrefs();
  const options = {
    widthMm,
    cutter: prefs.cutter,
    qrStyle: prefs.qrStyle,
    renderSide: renderSideText,
  };
  // The printer only has its own two fonts: Hindi and Roboto Mono go as a picture.
  const robotoMono = prefs.billFont === 'roboto-mono';
  if (!prefs.hindi && !robotoMono) return encodeReceipt(lines, options);
  if (robotoMono) await loadBillFont();
  return encodeImageReceipt(renderReceiptPixels(lines, widthMm, robotoMono), options);
}

async function printLines(lines: ReceiptLine[], widthMm: 58 | 80): Promise<PrintResult> {
  try {
    return await printBytes(await encode(lines, widthMm));
  } catch (err) {
    return { ok: false, reason: 'failed', detail: err instanceof Error ? err.message : String(err) };
  }
}

export function printBill(bill: ShopInvoice, settings: ShopSettings): Promise<PrintResult> {
  return printLines(receiptLinesFor(bill, settings), settings.printerWidthMm);
}

export function printPaymentReceipt(receipt: PaymentReceipt, settings: ShopSettings): Promise<PrintResult> {
  return printLines(paymentReceiptLinesFor(receipt, settings), settings.printerWidthMm);
}

export async function printTestPage(settings: ShopSettings): Promise<PrintResult> {
  try {
    const payee = upiPayee(settings);
    const lines = testPageLines(settings.shopName, settings.printerWidthMm, payee?.upiId ?? '', payee?.merchantCode);
    return await printBytes(await encode(lines, settings.printerWidthMm));
  } catch (err) {
    return { ok: false, reason: 'failed', detail: err instanceof Error ? err.message : String(err) };
  }
}
