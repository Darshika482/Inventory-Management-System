/**
 * One customer's statement to send on WhatsApp: the statement table (every
 * chosen bill with its items, transport and bilty, what was paid and what is
 * due, a UPI QR), and if wanted a full copy of each bill after it. Sent as one
 * PDF (every page in one file) or as pictures. Browser only.
 */
import type { Statement } from '../statement';
import type { ShopInvoice, ShopSettings } from '../types';
import { billFileName, drawBillCanvas } from './billImage';
import { drawStatementPages } from './statementImage';

/** One page, drawn: a JPEG (small enough for WhatsApp) and its size. */
export interface PackPage {
  /** 'statement-1', 'statement-2', ... or the bill's clientId. */
  key: string;
  blob: Blob;
  width: number;
  height: number;
  /** File name when sent as a picture. */
  fileName: string;
}

const JPEG_QUALITY = 0.9;

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'Customer';
}

async function toPage(canvas: HTMLCanvasElement, key: string, fileName: string): Promise<PackPage> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
  if (!blob) throw new Error('The page could not be made.');
  const page = { key, blob, width: canvas.width, height: canvas.height, fileName };
  // Let the phone free the big drawing straight away.
  canvas.width = 0;
  canvas.height = 0;
  return page;
}

/** The statement table, one page or more. */
export async function statementPages(statement: Statement, settings: ShopSettings, today: string): Promise<PackPage[]> {
  const canvases = await drawStatementPages(statement, settings, today);
  const name = safeName(statement.name);
  const out: PackPage[] = [];
  for (let i = 0; i < canvases.length; i++) {
    const suffix = canvases.length > 1 ? `-${i + 1}` : '';
    out.push(await toPage(canvases[i], `statement-${i + 1}`, `Akshay-Traders-Statement-${name}${suffix}.jpg`));
  }
  return out;
}

/** `bill` must have its lines. */
export async function billPage(bill: ShopInvoice, settings: ShopSettings): Promise<PackPage> {
  const canvas = await drawBillCanvas(bill, settings);
  return toPage(canvas, bill.clientId, billFileName(bill, 'png').replace(/\.png$/, '.jpg'));
}

/** "Akshay-Traders-Account-Ramesh-Kumar.pdf" */
export function packPdfName(customerName: string): string {
  return `Akshay-Traders-Account-${safeName(customerName)}.pdf`;
}

/** Every page in one PDF, each page as long as what is on it (A4 wide). */
export async function packPdfFile(pages: PackPage[], customerName: string, shopName: string): Promise<File> {
  if (pages.length === 0) throw new Error('Choose at least one page.');
  const pageW = 595;
  const size = (p: PackPage): [number, number] => [pageW, Math.round((p.height * pageW) / p.width)];
  const { jsPDF } = await import('jspdf');
  const [firstW, firstH] = size(pages[0]);
  const pdf = new jsPDF({ unit: 'pt', format: [firstW, firstH], orientation: 'portrait', compress: true });
  pdf.setProperties({ title: `${shopName || 'Akshay Traders'} · ${customerName}`, author: shopName });
  for (let i = 0; i < pages.length; i++) {
    const [w, h] = size(pages[i]);
    if (i > 0) pdf.addPage([w, h], 'portrait');
    const bytes = new Uint8Array(await pages[i].blob.arrayBuffer());
    pdf.addImage(bytes, 'JPEG', 0, 0, w, h, undefined, 'FAST');
  }
  return new File([pdf.output('blob')], packPdfName(customerName), { type: 'application/pdf' });
}

export function pageFile(page: PackPage): File {
  return new File([page.blob], page.fileName, { type: 'image/jpeg' });
}
