// Monzo PDF statement reader.
// Works on text positions from pdf.js: each transaction row has a date, amount and
// balance on one baseline, with its description lines centred vertically around it.

const DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const MONEY_RE = /^-?[\d,]+\.\d{2}$/;
const NOTE_RES = [
  /This relates to a previous transaction/i,
  /Amount: [A-Z]{3} -?[\d,.]+\. Exchange rate: [\d.]+\.?/i,
];

const money = s => Math.round(parseFloat(s.replace(/,/g, '')) * 100); // pence

export async function readStatementPdf(pdfjs, data) {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const h = page.getViewport({ scale: 1 }).height;
    const tc = await page.getTextContent();
    pages.push(tc.items
      .filter(it => it.str && it.str.trim())
      .map(it => ({ s: it.str.trim(), x: it.transform[4], y: h - it.transform[5], w: it.width })));
  }
  return parsePages(pages);
}

export function parsePages(pages) {
  const result = { holder: null, period: null, accounts: {}, transactions: [], warnings: [] };
  let account = null, book = 'personal';

  pages.forEach((items, pi) => {
    // --- Section header (first page of each account's statement)
    const head = items.find(it => /^(.+) statement$/i.test(it.s) && it.y < 200);
    if (head) {
      const kind = head.s.replace(/ statement$/i, '');
      if (/^pot$/i.test(kind)) {
        const label = items.find(it => it.s === 'Pot name');
        const nameItem = label && items
          .filter(it => it !== label && it.y < label.y && label.y - it.y < 30 && it.x + it.w > 400)
          .sort((a, b) => b.y - a.y)[0];
        account = 'Pot: ' + (nameItem ? nameItem.s : 'Unnamed');
      } else {
        account = kind; // e.g. "Personal Account", "Joint Account"
        book = /joint|shared/i.test(kind) ? 'shared' : 'personal'; // pots inherit the book of the account above them
      }
      const per = items.find(it => /^\d{2}\/\d{2}\/\d{4} - \d{2}\/\d{2}\/\d{4}$/.test(it.s));
      if (per && !result.period) result.period = per.s;
      if (!result.holder) {
        const name = items.filter(it => it.y > head.y && it.x < 200).sort((a, b) => a.y - b.y)[0];
        if (name) result.holder = name.s;
      }
    }
    if (!account) return;

    // --- Table geometry from the header row
    const hDate = items.find(it => it.s === 'Date');
    const hDesc = items.find(it => it.s === 'Description' && hDate && Math.abs(it.y - hDate.y) < 3);
    const hAmt = items.find(it => it.s === 'Amount' && hDate && Math.abs(it.y - hDate.y) < 3);
    const hBal = items.find(it => it.s === 'Balance' && hDate && Math.abs(it.y - hDate.y) < 3);
    if (!hDate || !hDesc || !hAmt || !hBal) return; // no table on this page
    const top = hDate.y + 4;
    const footer = items.find(it => /^Monzo Bank Limited/.test(it.s) && it.y > top);
    const bottom = footer ? footer.y - 2 : Infinity;
    const amtRight = hAmt.x + hAmt.w, balRight = hBal.x + hBal.w;
    const inTable = it => it.y > top && it.y < bottom;

    const anchors = items
      .filter(it => inTable(it) && DATE_RE.test(it.s) && Math.abs(it.x - hDate.x) < 6)
      .map(it => ({ date: it.s, y: it.y, desc: [], amount: null, balance: null }));
    if (!anchors.length) return;

    const nearest = y => anchors.reduce((b, a) => (Math.abs(a.y - y) < Math.abs(b.y - y) ? a : b));

    for (const it of items) {
      if (!inTable(it) || DATE_RE.test(it.s) && Math.abs(it.x - hDate.x) < 6) continue;
      const right = it.x + it.w;
      if (MONEY_RE.test(it.s) && Math.abs(right - balRight) < 12) {
        const a = nearest(it.y); if (Math.abs(a.y - it.y) < 4) a.balance = money(it.s);
      } else if (MONEY_RE.test(it.s) && Math.abs(right - amtRight) < 12) {
        const a = nearest(it.y); if (Math.abs(a.y - it.y) < 4) a.amount = money(it.s);
      } else if (it.x >= hDesc.x - 3 && it.x < hAmt.x - 20) {
        nearest(it.y).desc.push(it);
      }
    }

    for (const a of anchors) {
      if (a.amount === null) { result.warnings.push(`Page ${pi + 1}: no amount found for row dated ${a.date}`); continue; }
      a.desc.sort((p, q) => p.y - q.y || p.x - q.x);
      let text = a.desc.map(d => d.s).join(' ').replace(/\s+/g, ' ').trim();
      const notes = [];
      for (const re of NOTE_RES) {
        const m = text.match(re);
        if (m) { notes.push(m[0]); text = text.replace(m[0], '').trim(); }
      }
      const [, d, mo, yr] = a.date.match(DATE_RE);
      result.transactions.push({
        account, book, date: `${yr}-${mo}-${d}`, description: text, note: notes.join(' '),
        amount: a.amount, balance: a.balance,
      });
    }
  });

  // --- Reconcile: statements list newest first, so balance[i] = balance[i+1] + amount[i]
  const byAcc = {};
  result.transactions.forEach((t, i) => { t.seq = i; (byAcc[t.account] ||= []).push(t); });
  for (const [acc, list] of Object.entries(byAcc)) {
    let breaks = 0;
    for (let i = 0; i < list.length - 1; i++) {
      if (list[i].balance === null || list[i + 1].balance === null) continue;
      if (list[i].balance !== list[i + 1].balance + list[i].amount) breaks++;
    }
    const inn = list.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0);
    const out = list.filter(t => t.amount < 0).reduce((s, t) => s + t.amount, 0);
    result.accounts[acc] = { count: list.length, in: inn, out, breaks, closing: list[0]?.balance ?? null };
    if (breaks) result.warnings.push(`${acc}: ${breaks} row(s) don't reconcile with the running balance`);
  }
  // Stable ids so re-uploading the same statement doesn't duplicate rows
  for (const t of result.transactions) t.id = [t.book, t.account, t.date, t.description, t.amount, t.balance].join('|');
  return result;
}
