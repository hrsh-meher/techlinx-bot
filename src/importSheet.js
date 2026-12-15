// Turns the FAQ sheet into faqs.json.
//   npm run faqs:sheet   -> import the sheet AND load the FAQs into the bot
//
// Where it reads from:
//   1. FAQ_SHEET_URL in .env (a shared Google Sheet link)  <- team edits online
//   2. otherwise "Techlinx-Bot FAQ.xlsx" in the project folder
// Rows without a Short answer or Step-by-step guide are skipped.
import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import ExcelJS from 'exceljs';

const arg = process.argv[2];
const sheetUrl = arg?.startsWith('http') ? arg : process.env.FAQ_SHEET_URL;
const localFile = (arg && !arg.startsWith('http') ? arg : null) || process.env.FAQ_SHEET || 'Techlinx-Bot FAQ.xlsx';

/** Google Sheets link -> .xlsx download link */
function exportUrl(url) {
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (!m) throw new Error('FAQ_SHEET_URL is not a Google Sheets link (expected .../spreadsheets/d/<id>/...).');
  return `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=xlsx`;
}

async function loadWorkbook() {
  const wb = new ExcelJS.Workbook();

  if (sheetUrl) {
    const res = await fetch(exportUrl(sheetUrl), { redirect: 'follow' });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || type.includes('text/html')) {
      throw new Error(
        `Couldn't download the Google Sheet (status ${res.status}).\n` +
          '-> In Google Sheets: Share -> General access -> "Anyone with the link" -> Viewer, then try again.',
      );
    }
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
    console.log('Read FAQ sheet from Google Sheets.');
    return { wb, source: 'Google Sheet' };
  }

  if (!existsSync(localFile)) {
    throw new Error(`Sheet not found: ${localFile}\nPut "Techlinx-Bot FAQ.xlsx" in the project folder, or set FAQ_SHEET_URL in .env.`);
  }
  await wb.xlsx.readFile(localFile);
  return { wb, source: `"${localFile}"` };
}

/** Cell value -> plain string (handles links, rich text, formulas). */
function text(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v.hyperlink) return String(v.hyperlink).trim();
    if (v.text !== undefined) return text(v.text);
    if (v.richText) return v.richText.map((r) => r.text).join('').trim();
    if (v.result !== undefined) return text(v.result);
  }
  return String(v).trim();
}

async function main() {
  const { wb, source } = await loadWorkbook();
  const ws = wb.getWorksheet('FAQ') || wb.worksheets[0];

  // Find the header row (the one containing "Question")
  let headerRow = 0;
  const col = {};
  ws.eachRow((row, n) => {
    if (headerRow) return;
    const vals = row.values.map(text);
    if (vals.some((v) => v.toLowerCase() === 'question')) {
      headerRow = n;
      vals.forEach((v, i) => {
        const k = v.toLowerCase();
        if (k === 'product') col.product = i;
        else if (k === 'question') col.question = i;
        else if (k.startsWith('other ways')) col.alt = i;
        else if (k.startsWith('short answer')) col.short = i;
        else if (k.startsWith('step-by-step')) col.steps = i;
        else if (k.startsWith('google drive')) col.drive = i;
        else if (k.startsWith('confluence')) col.confluence = i;
        else if (k.startsWith('video')) col.video = i;
      });
    }
  });
  if (!headerRow || !col.question) {
    throw new Error('Could not find the header row with a "Question" column. Check the column headers were not renamed.');
  }

  const faqs = [];
  let skipped = 0;
  ws.eachRow((row, n) => {
    if (n <= headerRow) return;
    const get = (k) => (col[k] ? text(row.getCell(col[k]).value) : '');
    const question = get('question');
    if (!question) return;

    const short = get('short');
    const steps = get('steps');
    if (!short && !steps) { skipped++; return; }

    const links = [];
    if (get('confluence')) links.push({ title: 'Confluence page', url: get('confluence') });
    if (get('drive')) links.push({ title: 'Google Drive guide', url: get('drive') });
    const videos = get('video') ? [{ title: `${question} (video)`, url: get('video') }] : [];

    const alt = get('alt').split(';').map((s) => s.trim()).filter(Boolean);

    faqs.push({
      questions: [question, ...alt],
      product: get('product') || 'General',
      answer: [short, steps].filter(Boolean).join('\n\n'),
      links,
      videos,
    });
  });

  await writeFile(new URL('../faqs.json', import.meta.url), JSON.stringify(faqs, null, 2) + '\n');
  console.log(`faqs.json written: ${faqs.length} FAQ(s) from ${source} (${skipped} question(s) without an answer skipped).`);
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1); // stop "npm run faqs:sheet" before it reloads the bot
});
