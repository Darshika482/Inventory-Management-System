/**
 * The customer statement as A4-shaped pages: shop header, customer, then one
 * table of every bill (date, bill no, items, transport / bilty, amount, paid,
 * running balance), the totals, what is due now with a UPI QR to pay it.
 * Long statements go on to more pages, the table header repeated. Same look
 * as the bill picture (billImage.ts). Browser only.
 */
import { formatBillDate } from '../fy';
import { formatRupees } from '../money';
import { qrMatrix } from '../print/qr';
import { upiLink, upiPayee } from '../print/receipt';
import type { Statement, StatementRow } from '../statement';
import type { ShopSettings } from '../types';

const NAVY = '#0F172A';
const AMBER = '#F59E0B';
const SLATE_600 = '#475569';
const SLATE_500 = '#64748B';
const SLATE_200 = '#E2E8F0';
const SLATE_100 = '#F1F5F9';
const ZEBRA = '#F8FAFC';
const RED = '#B91C1C';
const GREEN = '#047857';
const FONT = '"Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';

const W = 1400;
/** A4 shape. */
const PAGE_H = Math.round(W * 1.4142);
const PAD = 48;
const LINE = 30;
const BODY = 22;
/** Room kept free at the bottom of every page for the page number. */
const FOOT = 70;

/** Columns, left to right: where each starts and how wide it is. */
const COLS = (() => {
  const widths = { date: 140, ref: 120, items: 384, transport: 240, amount: 140, paid: 130, balance: 150 };
  let x = PAD;
  const at = (w: number) => {
    const col = { x, w };
    x += w;
    return col;
  };
  return {
    date: at(widths.date),
    ref: at(widths.ref),
    items: at(widths.items),
    transport: at(widths.transport),
    amount: at(widths.amount),
    paid: at(widths.paid),
    balance: at(widths.balance),
  };
})();
const CELL = 12;

export async function drawStatementPages(statement: Statement, settings: ShopSettings, today: string): Promise<HTMLCanvasElement[]> {
  try {
    await document.fonts?.ready;
  } catch {
    // Draw with whatever font is there.
  }
  const shopName = settings.shopName || 'Akshay Traders';
  const pages: HTMLCanvasElement[] = [];
  let ctx!: CanvasRenderingContext2D;
  let y = 0;

  const font = (size: number, weight = 500) => {
    ctx.font = `${weight} ${size}px ${FONT}`;
  };
  const text = (value: string, x: number, yy: number, align: CanvasTextAlign = 'left', color = NAVY) => {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(value, x, yy);
  };
  const fit = (value: string, maxWidth: number) => {
    if (ctx.measureText(value).width <= maxWidth) return value;
    let cut = value;
    while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
    return `${cut}…`;
  };
  /** Lines that fit `maxWidth` in the current font, at most `max` (the last one cut with …). */
  const wrap = (value: string, maxWidth: number, max: number) => {
    const lines: string[] = [];
    let line = '';
    for (const word of value.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
    if (lines.length > max) {
      const kept = lines.slice(0, max);
      kept[max - 1] = fit(`${kept[max - 1]} ${lines.slice(max).join(' ')}`, maxWidth);
      return kept.map((l) => fit(l, maxWidth));
    }
    return lines.map((l) => fit(l, maxWidth));
  };
  const roundRect = (x: number, yy: number, w: number, h: number, r: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, yy, w, h, r);
    ctx.fill();
  };

  const newPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = PAGE_H;
    const c = canvas.getContext('2d');
    if (!c) throw new Error('This phone cannot draw the statement.');
    ctx = c;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, PAGE_H);
    pages.push(canvas);
  };

  const pageBottom = () => PAGE_H - FOOT;

  // --- Page 1: shop header, title, customer ---
  newPage();
  const headerH = 200;
  ctx.fillStyle = NAVY;
  ctx.fillRect(0, 0, W, headerH);
  roundRect(PAD, 44, 112, 112, 26, AMBER);
  font(48, 800);
  text('AT', PAD + 56, 118, 'center', NAVY);
  const nameX = PAD + 144;
  font(52, 800);
  text(fit(shopName, W - nameX - PAD - 360), nameX, 96, 'left', '#FFFFFF');
  font(24, 500);
  const contact = [settings.address, settings.phone ? `Ph: ${settings.phone}` : ''].filter(Boolean).join('  •  ');
  if (contact) text(fit(contact, W - nameX - PAD - 360), nameX, 138, 'left', '#CBD5E1');
  font(34, 800);
  text('ACCOUNT STATEMENT', W - PAD, 96, 'right', '#FCD34D');
  font(24, 500);
  text(formatBillDate(today), W - PAD, 138, 'right', '#CBD5E1');
  ctx.fillStyle = AMBER;
  ctx.fillRect(0, headerH, W, 10);

  y = headerH + 40;
  const custH = 128;
  roundRect(PAD, y, W - PAD * 2, custH, 18, SLATE_100);
  font(20, 700);
  text('STATEMENT FOR', PAD + 28, y + 36, 'left', SLATE_500);
  font(34, 800);
  text(fit(statement.name || 'Customer', 760), PAD + 28, y + 80);
  font(22, 500);
  const custInfo = [statement.phone ? `Ph: ${statement.phone}` : '', statement.address].filter(Boolean).join('  •  ');
  if (custInfo) text(fit(custInfo, 760), PAD + 28, y + 112, 'left', SLATE_600);
  // Right side: the period and what is due now.
  if (statement.from) {
    font(20, 700);
    text('PERIOD', W - PAD - 28, y + 36, 'right', SLATE_500);
    font(24, 600);
    const period =
      statement.from === statement.to
        ? formatBillDate(statement.from)
        : `${formatBillDate(statement.from)} – ${formatBillDate(statement.to)}`;
    text(period, W - PAD - 28, y + 70, 'right');
  }
  font(22, 700);
  text(
    statement.totalDue > 0 ? `Total due ${formatRupees(statement.totalDue, true)}` : 'Nothing due',
    W - PAD - 28,
    y + 108,
    'right',
    statement.totalDue > 0 ? RED : GREEN
  );
  y += custH + 32;

  // --- The table ---
  const tableHead = () => {
    const h = 56;
    roundRect(PAD, y, W - PAD * 2, h, 10, NAVY);
    font(19, 700);
    const head = (label: string, col: { x: number; w: number }, align: 'left' | 'right') =>
      text(label, align === 'left' ? col.x + CELL : col.x + col.w - CELL, y + 36, align, '#FFFFFF');
    head('DATE', COLS.date, 'left');
    head('BILL NO', COLS.ref, 'left');
    head('ITEMS', COLS.items, 'left');
    head('TRANSPORT / BILTY', COLS.transport, 'left');
    head('AMOUNT', COLS.amount, 'right');
    head('PAID', COLS.paid, 'right');
    head('BALANCE', COLS.balance, 'right');
    y += h;
  };

  /** A later page: a slim header, then the table header again. */
  const continuePage = () => {
    newPage();
    ctx.fillStyle = NAVY;
    ctx.fillRect(0, 0, W, 90);
    font(30, 800);
    text(fit(shopName, 620), PAD, 58, 'left', '#FFFFFF');
    font(22, 600);
    text(fit(`Account statement  •  ${statement.name}`, 640), W - PAD, 58, 'right', '#CBD5E1');
    ctx.fillStyle = AMBER;
    ctx.fillRect(0, 90, W, 6);
    y = 96 + 32;
    tableHead();
  };

  const rowLines = (row: StatementRow) => {
    font(BODY, 500);
    const items = row.details ? wrap(row.details, COLS.items.w - CELL * 2, 3) : [];
    const transport = [
      ...(row.transport ? wrap(row.transport, COLS.transport.w - CELL * 2, 2) : []),
      ...(row.biltyNo ? [fit(`Bilty: ${row.biltyNo}`, COLS.transport.w - CELL * 2)] : []),
    ];
    return { items, transport, count: Math.max(1, items.length, transport.length) };
  };

  tableHead();
  statement.rows.forEach((row, i) => {
    const { items, transport, count } = rowLines(row);
    const h = 18 + count * LINE + 8;
    if (y + h > pageBottom()) continuePage();
    if (i % 2 === 1) {
      ctx.fillStyle = ZEBRA;
      ctx.fillRect(PAD, y, W - PAD * 2, h);
    }
    const base = y + 18 + 22;
    font(BODY, 500);
    text(row.date ? formatBillDate(row.date) : '—', COLS.date.x + CELL, base, 'left', SLATE_600);
    font(BODY, 700);
    text(fit(row.ref, COLS.ref.w - CELL * 2), COLS.ref.x + CELL, base, 'left', row.kind === 'payment' ? GREEN : NAVY);
    font(BODY, 500);
    items.forEach((line, li) => text(line, COLS.items.x + CELL, base + li * LINE, 'left', NAVY));
    transport.forEach((line, li) =>
      text(line, COLS.transport.x + CELL, base + li * LINE, 'left', line.startsWith('Bilty:') ? NAVY : SLATE_600)
    );
    font(BODY, 600);
    if (row.amount !== null) text(formatRupees(row.amount), COLS.amount.x + COLS.amount.w - CELL, base, 'right');
    if (row.paid !== null && row.paid !== 0) {
      text(formatRupees(row.paid), COLS.paid.x + COLS.paid.w - CELL, base, 'right', GREEN);
    } else if (row.kind === 'bill') text('—', COLS.paid.x + COLS.paid.w - CELL, base, 'right', SLATE_500);
    font(BODY, 700);
    text(formatRupees(row.balance), COLS.balance.x + COLS.balance.w - CELL, base, 'right', row.balance > 0 ? RED : GREEN);
    y += h;
    ctx.fillStyle = SLATE_200;
    ctx.fillRect(PAD, y - 1, W - PAD * 2, 1);
  });
  if (statement.rows.length === 0) {
    font(BODY, 500);
    text('No bills in this statement.', W / 2, y + 48, 'center', SLATE_500);
    y += 80;
  }

  // Totals of the table.
  if (y + 60 > pageBottom()) continuePage();
  roundRect(PAD, y + 8, W - PAD * 2, 56, 10, SLATE_100);
  font(BODY, 800);
  text('TOTAL', COLS.items.x + CELL, y + 44, 'left');
  text(formatRupees(statement.amountTotal), COLS.amount.x + COLS.amount.w - CELL, y + 44, 'right');
  text(formatRupees(statement.paidTotal), COLS.paid.x + COLS.paid.w - CELL, y + 44, 'right', GREEN);
  const tableLeft = statement.amountTotal - statement.paidTotal;
  text(formatRupees(tableLeft), COLS.balance.x + COLS.balance.w - CELL, y + 44, 'right', tableLeft > 0 ? RED : GREEN);
  y += 64 + 36;

  // --- What is due now (right) and the UPI QR (left) ---
  const payee = upiPayee(settings);
  const qr = payee && statement.totalDue > 0 ? qrMatrix(upiLink(payee.upiId, payee.name, statement.totalDue, payee.merchantCode)) : null;
  const qrScale = qr ? Math.floor(260 / qr.length) : 0;
  const qrSize = qr ? qr.length * qrScale : 0;
  const summaryLines: [string, string, string][] = [];
  if (statement.oldBalance !== 0) summaryLines.push(['Old balance', formatRupees(statement.oldBalance, true), NAVY]);
  summaryLines.push(['Left on bills', formatRupees(statement.billsDue, true), NAVY]);
  if (statement.paidOnAccount > 0) summaryLines.push(['Paid on account', `− ${formatRupees(statement.paidOnAccount, true)}`, GREEN]);
  const summaryH = summaryLines.length * 50 + 100 + (statement.dueNotShown > 0 ? 40 : 0);
  const blockH = Math.max(summaryH, qr ? qrSize + 110 : 0);
  if (y + blockH + 160 > pageBottom()) continuePage();

  const sx = W - PAD - 560;
  let sy = y;
  font(24, 500);
  for (const [label, value, color] of summaryLines) {
    font(24, 500);
    text(label, sx + 24, sy + 34, 'left', SLATE_600);
    font(24, 700);
    text(value, W - PAD - 24, sy + 34, 'right', color);
    ctx.fillStyle = SLATE_200;
    ctx.fillRect(sx, sy + 50, 560, 1);
    sy += 50;
  }
  sy += 12;
  roundRect(sx, sy, 560, 84, 16, NAVY);
  font(26, 700);
  text('TOTAL DUE', sx + 24, sy + 53, 'left', '#FCD34D');
  font(38, 800);
  text(formatRupees(Math.max(0, statement.totalDue), true), W - PAD - 24, sy + 56, 'right', '#FFFFFF');
  sy += 84;
  if (statement.dueNotShown > 0) {
    font(20, 500);
    text(
      `Includes ${statement.dueNotShown} more bill${statement.dueNotShown === 1 ? '' : 's'} with balance not listed above`,
      W - PAD,
      sy + 32,
      'right',
      SLATE_500
    );
  }

  if (qr && payee) {
    const qx = PAD + 24;
    roundRect(PAD, y, qrSize + 48, qrSize + 110, 20, SLATE_100);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(qx, y + 24, qrSize, qrSize);
    ctx.fillStyle = '#000000';
    qr.forEach((r, ri) => r.forEach((dark, ci) => dark && ctx.fillRect(qx + ci * qrScale, y + 24 + ri * qrScale, qrScale, qrScale)));
    font(22, 700);
    text(`Scan to pay ${formatRupees(statement.totalDue)}`, qx + qrSize / 2, y + qrSize + 62, 'center');
    font(18, 500);
    text(fit(payee.upiId, qrSize + 20), qx + qrSize / 2, y + qrSize + 92, 'center', SLATE_500);
  }
  y += blockH + 48;

  // --- Thank you, in Hindi and English ---
  if (statement.totalDue > 0) {
    font(28, 700);
    text('कृपया जल्द से जल्द भुगतान करें। धन्यवाद!', W / 2, y, 'center');
    y += 42;
    font(22, 500);
    text('Kindly pay at the earliest. Thank you!', W / 2, y, 'center', SLATE_500);
    y += 36;
  } else {
    font(24, 600);
    text('Thank you for your business!', W / 2, y, 'center', SLATE_500);
    y += 36;
  }
  y += 24;
  ctx.fillStyle = AMBER;
  ctx.fillRect(PAD, y, W - PAD * 2, 4);
  y += 44;
  font(20, 500);
  text(`${shopName}${settings.phone ? `  •  ${settings.phone}` : ''}`, W / 2, y, 'center', SLATE_500);
  y += 30;

  // Page numbers, now that the count is known; the last page ends where the drawing does.
  const total = pages.length;
  pages.forEach((page, i) => {
    const c = page.getContext('2d')!;
    const bottom = i === total - 1 ? Math.ceil(y) + 40 : PAGE_H;
    if (total > 1) {
      c.font = `500 18px ${FONT}`;
      c.fillStyle = SLATE_500;
      c.textAlign = 'right';
      c.fillText(`Page ${i + 1} of ${total}`, W - PAD, bottom - 22);
    }
  });
  const last = pages[total - 1];
  const lastH = Math.min(PAGE_H, Math.ceil(y) + 40);
  if (lastH < PAGE_H) {
    const cropped = document.createElement('canvas');
    cropped.width = W;
    cropped.height = lastH;
    cropped.getContext('2d')!.drawImage(last, 0, 0);
    last.width = 0;
    last.height = 0;
    pages[total - 1] = cropped;
  }
  return pages;
}
