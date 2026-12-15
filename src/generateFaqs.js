// Fill "Techlinx-Bot FAQ.xlsx" with questions + answers written from your Confluence pages.
//
//   npm run faqs:generate                 all imported pages not yet in the sheet
//   npm run faqs:generate -- --limit 10   only 10 pages (good first test)
//   npm run faqs:generate -- --space CX   only one Confluence space
//
// Needs: npm run ingest done first (pages are read from the bot's database).
// New rows get Status "Review" + the Confluence link. Close the sheet in Excel before running.
// Safe to stop (Ctrl+C) and re-run: pages already in the sheet are skipped.
import { existsSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { db, closeDb } from './db.js';
import { generate } from './llm.js';

const args = process.argv.slice(2);
const argVal = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const LIMIT = Number(argVal('--limit') || 0);
const SPACE = argVal('--space');
const FILE = argVal('--file') || process.env.FAQ_SHEET || 'Techlinx-Bot FAQ.xlsx';
const DELAY_MS = Number(process.env.GEN_DELAY_MS || 4000); // stay under free-tier per-minute limits
const MAX_PAGE_CHARS = 12000;
const PRODUCTS = ['CRM', 'CMS', 'IX', 'General'];

const SYSTEM = `You write FAQ entries for "Techlinx-Bot", an internal Slack bot for a team that implements and administers the Phenom HR tech platform (CRM, CMS, IX and related modules).

From ONE Confluence page, write the 1 to 3 most useful questions a team member would actually ask that this page answers, with answers taken ONLY from the page.

Rules:
- Only use facts, menu paths, settings and roles that appear in the page. Never invent anything.
- Prefer practical questions: "How do I ...", "Where do I find ...", "What is ...".
- Questions must make sense without seeing the page (name the feature/widget/module).
- short_answer: 1-2 plain sentences.
- steps: ordered list of concrete actions using exact UI labels from the page (use → between menu levels). Empty list if the answer is not a procedure.
- alternates: 2-3 short, casual ways someone might type the same question.
- product: one of CRM, CMS, IX, General (CMS = career site / widgets / pages; CRM = candidates, talent pools, campaigns; IX = AI experiences, chatbot, recommendations).
- If the page is empty, a table of contents, meeting notes, or has nothing a teammate would ask about, return [].

Return ONLY JSON: an array of objects with keys question, alternates, product, short_answer, steps.`;

/* ------------------------------ sheet ------------------------------ */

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

async function openSheet() {
  if (!existsSync(FILE)) throw new Error(`Sheet not found: ${FILE} (put it in the project folder).`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(FILE);
  const ws = wb.getWorksheet('FAQ') || wb.worksheets[0];

  let headerRow = 0;
  const col = {};
  ws.eachRow((row, n) => {
    if (headerRow) return;
    const vals = row.values.map(text);
    if (vals.some((v) => v.toLowerCase() === 'question')) {
      headerRow = n;
      vals.forEach((v, i) => {
        const k = v.toLowerCase();
        if (k === '#') col.num = i;
        else if (k === 'product') col.product = i;
        else if (k === 'question') col.question = i;
        else if (k.startsWith('other ways')) col.alt = i;
        else if (k.startsWith('short answer')) col.short = i;
        else if (k.startsWith('step-by-step')) col.steps = i;
        else if (k.startsWith('google drive')) col.drive = i;
        else if (k.startsWith('confluence')) col.confluence = i;
        else if (k.startsWith('video')) col.video = i;
        else if (k === 'status') col.status = i;
      });
    }
  });
  if (!headerRow || !col.question) throw new Error('Could not find the "Question" header row in the sheet.');

  const knownLinks = new Set();
  const knownQuestions = new Set();
  let lastUsed = headerRow;
  for (let n = headerRow + 1; n <= ws.rowCount; n++) {
    const row = ws.getRow(n);
    const q = text(row.getCell(col.question).value);
    if (q) {
      knownQuestions.add(q.toLowerCase());
      lastUsed = n;
    }
    const link = col.confluence ? text(row.getCell(col.confluence).value) : '';
    if (link) knownLinks.add(link);
  }
  return { wb, ws, col, headerRow, knownLinks, knownQuestions, nextRow: lastUsed + 1 };
}

function writeRow(sheet, entry, page) {
  const { ws, col, headerRow } = sheet;
  const n = sheet.nextRow++;
  const row = ws.getRow(n);

  const set = (key, value) => {
    if (!col[key]) return;
    const cell = row.getCell(col[key]);
    cell.value = value;
    cell.font = { name: 'Arial', size: 10 };
  };

  const steps = (entry.steps || []).map((s, i) => `${i + 1}. ${String(s).replace(/^\d+[.)]\s*/, '')}`).join('\n');
  set('num', n - headerRow);
  set('product', PRODUCTS.includes(entry.product) ? entry.product : 'General');
  set('question', entry.question.trim());
  set('alt', (entry.alternates || []).join('; '));
  set('short', entry.short_answer || '');
  set('steps', steps || null);
  set('confluence', { text: page.url, hyperlink: page.url });
  if (col.confluence) row.getCell(col.confluence).font = { name: 'Arial', size: 10, color: { argb: 'FF0563C1' }, underline: true };
  set('status', 'Review');
  if (col.product) row.getCell(col.product).dataValidation = { type: 'list', allowBlank: true, formulae: ['"CRM,CMS,IX,General"'] };
  if (col.status) row.getCell(col.status).dataValidation = { type: 'list', allowBlank: true, formulae: ['"To fill,Review,Done"'] };
  row.commit();
}

const INPUT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
const THIN = { style: 'thin', color: { argb: 'FFBFBFBF' } };
const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN };

/** ExcelJS can drop some cell colours on re-save, so re-apply the sheet's look to every data row. */
function restyle(sheet) {
  const { ws, col, headerRow } = sheet;
  const inputCols = ['short', 'steps', 'drive', 'confluence', 'video'].map((k) => col[k]).filter(Boolean);
  const lastRow = Math.max(ws.rowCount, sheet.nextRow - 1);
  for (let n = headerRow + 1; n <= lastRow; n++) {
    const row = ws.getRow(n);
    for (let c = 1; c <= ws.columnCount; c++) {
      const cell = row.getCell(c);
      cell.border = BORDER;
      cell.alignment = { wrapText: true, vertical: 'top' };
      if (!cell.font?.name) cell.font = { name: 'Arial', size: 10 };
      if (inputCols.includes(c)) cell.fill = INPUT_FILL;
    }
  }
  ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: lastRow, column: ws.columnCount } };
}

async function saveSheet(sheet) {
  restyle(sheet);
  try {
    await sheet.wb.xlsx.writeFile(FILE);
  } catch (err) {
    if (err.code === 'EBUSY' || err.code === 'EPERM') {
      throw new Error(`Can't save "${FILE}": close it in Excel and run again (finished pages are already saved).`);
    }
    throw err;
  }
}

/* ------------------------------ pages ------------------------------ */

async function loadPages() {
  const params = [];
  let where = '';
  if (SPACE) {
    params.push(SPACE);
    where = 'WHERE p.space_key = $1';
  }
  const { rows } = await db().query(
    `SELECT p.id, p.title, p.url, p.product AS space_label,
            string_agg(c.content, E'\\n\\n' ORDER BY c.chunk_index) AS body
       FROM pages p JOIN chunks c ON c.page_id = p.id
       ${where}
      GROUP BY p.id
      ORDER BY p.title`,
    params,
  );
  // Drop the "Product: X | Page: Y" header we add to every chunk
  return rows.map((r) => ({ ...r, body: r.body.replace(/^Product:.*\n+/gm, '').slice(0, MAX_PAGE_CHARS) }));
}

function parseEntries(raw) {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const data = JSON.parse(cleaned);
  const list = Array.isArray(data) ? data : data.faqs || data.items || [];
  return list.filter((e) => e && typeof e.question === 'string' && e.question.trim() && (e.short_answer || e.steps?.length));
}

/* ------------------------------ main ------------------------------ */

async function main() {
  const sheet = await openSheet();
  let pages = (await loadPages()).filter((p) => !sheet.knownLinks.has(p.url) && p.body.trim().length > 150);
  if (!pages.length) {
    console.log('Nothing to do: every imported page is already in the sheet (or no pages imported yet; run npm run ingest).');
    return;
  }
  if (LIMIT) pages = pages.slice(0, LIMIT);
  console.log(`Writing FAQs for ${pages.length} page(s) into "${FILE}"...\n`);

  let added = 0;
  let empty = 0;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const label = `[${i + 1}/${pages.length}] ${page.title}`;
    try {
      const { text: raw } = await generate({
        system: SYSTEM,
        user: `Confluence page: "${page.title}" (space: ${page.space_label})\nURL: ${page.url}\n\n${page.body}`,
        maxTokens: 1500,
        json: true,
      });
      const entries = parseEntries(raw).filter((e) => !sheet.knownQuestions.has(e.question.trim().toLowerCase()));
      if (!entries.length) {
        empty++;
        console.log(`  – ${label}: nothing FAQ-worthy`);
      } else {
        for (const e of entries) {
          writeRow(sheet, e, page);
          sheet.knownQuestions.add(e.question.trim().toLowerCase());
        }
        await saveSheet(sheet); // save after every page so progress is never lost
        added += entries.length;
        console.log(`  ✓ ${label}: ${entries.map((e) => e.question).join(' | ')}`);
      }
    } catch (err) {
      if (/close it in Excel/.test(err.message)) throw err;
      console.warn(`  ✗ ${label}: ${err.message.slice(0, 160)}`);
    }
    if (i < pages.length - 1) await new Promise((r) => setTimeout(r, DELAY_MS));
  }

  console.log(`\nDone: ${added} question(s) added, ${empty} page(s) had nothing FAQ-worthy.`);
  console.log('Next: review the new rows (Status = Review), fix anything wrong, set Done, then run: npm run faqs:sheet');
}

main()
  .catch((err) => {
    console.error('Error:', err.message);
    process.exitCode = 1;
  })
  .finally(closeDb);
