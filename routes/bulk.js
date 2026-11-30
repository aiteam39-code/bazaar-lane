// routes/bulk.js - bulk upload of products from a CSV file (a spreadsheet saved as "CSV").
// 1. The seller downloads the template (GET /api/seller/bulk/template).
// 2. The page sends the file to "check" (POST /api/seller/bulk/check): every row is checked with the SAME rules as the
//    single "Add a product" form, and every problem of every row is listed with its line number. Nothing is saved.
// 3. The seller then chooses: "Import all N rows" (only when every row is fine), or "Import the N valid rows" (an
//    explicit choice; the rows with problems are listed and NOT imported), or fixes the file and checks it again.
//    The import checks the whole file again on the server; nothing the browser says about the rows is trusted.
// At most 200 product rows per file. The CSV is read by hand (no extra packages): commas, "quoted values", "" for a
// quote inside quotes, line breaks inside quotes, Windows or Mac line ends, and the byte-order mark Excel adds.
const express = require('express');
const { db } = require('../db');
const auth = require('../auth');
const products = require('./products');

const router = express.Router();
const { HttpError } = auth;

const MOST_ROWS = 200;            // product rows per file
const MOST_FILE_BYTES = 300 * 1024; // 300 KB is far more than 200 rows need
// The columns, in the template's order. Only the first four must have a value in every row.
const COLUMNS = ['name', 'category', 'price', 'stock', 'low_stock_level', 'size_or_weight', 'description', 'giftable', 'handmade'];
const REQUIRED_COLUMNS = ['name', 'category', 'price', 'stock'];
const DEFAULT_LOW_STOCK_LEVEL = '5'; // the same as the single form's starting value

// Reads the file sent as text (text/csv). A file over 300 KB gets a plain message.
const readCsvBody = (req, res, next) => {
  express.text({ type: ['text/csv', 'text/plain', 'application/vnd.ms-excel'], limit: MOST_FILE_BYTES })(req, res, (error) => {
    if (error && error.type === 'entity.too.large') return next(new HttpError(413, 'The file must be 300 KB or smaller. Split it into smaller files.'));
    next(error);
  });
};

// Download the template: the column names, then two example rows (delete them before uploading your own).
router.get('/api/seller/bulk/template', auth.requireSeller(...products.CAN_CHANGE_PRODUCTS), async (req, res) => {
  const categories = await products.allCategories();
  const first = categories[0] ? categories[0].name : 'Home and kitchen';
  const lines = [
    COLUMNS.join(','),
    toCsvLine(['Example: Clay Tea Cups', first, '450', '20', '5', 'Set of 4', 'Hand-thrown cups, fired twice. Delete this example row.', 'yes', 'yes']),
    toCsvLine(['Example: Cotton Tote Bag, large', first, '299.50', '12', '3', '1 bag', 'A value with a comma goes "in quotes". Delete this example row.', 'no', 'no']),
  ];
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="bazaar-lane-products-template.csv"' });
  res.send(lines.join('\r\n') + '\r\n');
});

// Check a file: every row with every problem, and how many rows are valid. Nothing is saved.
router.post('/api/seller/bulk/check', auth.requireSeller(...products.CAN_CHANGE_PRODUCTS), readCsvBody, async (req, res) => {
  const result = await checkFile(req.body);
  res.json({ ...result, rows: result.rows.map(({ line, name, problems, preview }) => ({ line, name, problems, preview })) });
});

// Import a checked file. mode=all imports only when EVERY row is valid; mode=valid imports the valid rows, and only when
// "expect" is the number of valid rows the seller was shown (so a changed file is never imported by surprise).
// All the imported products are saved together, or none of them.
router.post('/api/seller/bulk/import', auth.requireSeller(...products.CAN_CHANGE_PRODUCTS), readCsvBody, async (req, res) => {
  const mode = req.query.mode === 'valid' ? 'valid' : 'all';
  const result = await checkFile(req.body);
  if (result.file_problems.length > 0) throw new HttpError(400, result.file_problems[0]);
  if (result.valid_count === 0) throw new HttpError(400, 'No row is valid, so nothing was imported. Fix the file and check it again.');
  if (mode === 'all' && result.invalid_count > 0) {
    throw new HttpError(400, `${result.invalid_count} row${result.invalid_count === 1 ? ' has' : 's have'} problems, so nothing was imported. Fix the file, or choose to import only the ${result.valid_count} valid rows.`);
  }
  if (mode === 'valid' && String(result.valid_count) !== String(req.query.expect)) {
    throw new HttpError(409, 'The file is not the one you checked. Please check it again before importing.');
  }
  const validRows = result.rows.filter((row) => row.problems.length === 0);
  await db.tx(async () => {
    await db.lock('bulk-import', req.shop.id); // one import per shop at a time
    for (const row of validRows) await products.addProduct(req.shop.id, row.values, row.values.stock, 'bulk_import');
  });
  const skipped = result.rows.filter((row) => row.problems.length > 0).map((row) => row.line);
  res.status(201).json({
    ok: true,
    imported: validRows.length,
    not_imported_lines: skipped,
    message: `${validRows.length} product${validRows.length === 1 ? ' was' : 's were'} added.`
      + (skipped.length ? ` Not imported (they had problems): line${skipped.length === 1 ? '' : 's'} ${skipped.join(', ')}.` : ''),
  });
});

// ---------- Checking a file ----------

// Reads the CSV text and checks every row. Returns { rows, total, valid_count, invalid_count, blank_lines, file_problems }.
// Each row: { line, name, problems: [...], values } (values only for the server; the page gets a short preview).
async function checkFile(text) {
  const empty = { rows: [], total: 0, valid_count: 0, invalid_count: 0, blank_lines: 0, file_problems: [] };
  if (typeof text !== 'string' || text.trim() === '') {
    return { ...empty, file_problems: ['The file is empty. Download the template, fill it in and save it as CSV.'] };
  }
  const parsed = parseCsv(text);
  if (parsed.problem) return { ...empty, file_problems: [parsed.problem] };
  const records = parsed.records.filter((record) => record.fields.some((field) => field.trim() !== ''));
  const blankLines = parsed.records.length - records.length;
  const header = records.shift();
  const headerProblem = header ? checkHeader(header.fields) : 'The file is empty.';
  if (headerProblem) return { ...empty, blank_lines: blankLines, file_problems: [headerProblem] };
  if (records.length === 0) return { ...empty, blank_lines: blankLines, file_problems: ['The file has the column names but no product rows.'] };
  if (records.length > MOST_ROWS) {
    return { ...empty, total: records.length, blank_lines: blankLines, file_problems: [`The file has ${records.length} product rows; at most ${MOST_ROWS} can be uploaded at once. Split it into smaller files.`] };
  }
  const columns = header.fields.map((name) => name.trim().toLowerCase());
  const categories = await categoryIdsByName();
  const rows = [];
  for (const record of records) rows.push(await checkRow(record, columns, categories));
  const validCount = rows.filter((row) => row.problems.length === 0).length;
  return {
    rows: rows.map(({ line, name, problems, values }) => ({ line, name, problems, values, preview: preview(values) })),
    total: rows.length, valid_count: validCount, invalid_count: rows.length - validCount, blank_lines: blankLines, file_problems: [],
  };
}

// The first line must name the columns: only known names, each once, and the four required ones.
function checkHeader(fields) {
  const names = fields.map((name) => name.trim().toLowerCase());
  const unknown = names.filter((name) => !COLUMNS.includes(name));
  if (unknown.length) return `The first line names columns this upload does not know: ${unknown.map((n) => n || '(empty)').join(', ')}. Use the template's column names: ${COLUMNS.join(', ')}.`;
  const twice = names.filter((name, index) => names.indexOf(name) !== index);
  if (twice.length) return `The column ${twice[0]} is named twice in the first line.`;
  const missing = REQUIRED_COLUMNS.filter((name) => !names.includes(name));
  if (missing.length) return `The first line must name these columns: ${missing.join(', ')}. Download the template to see the layout.`;
  return null;
}

// One product row: turns its values into the single form's fields, then checks them with the single form's rules.
async function checkRow(record, columns, categories) {
  const cell = (name) => {
    const index = columns.indexOf(name);
    return index === -1 || index >= record.fields.length ? '' : record.fields[index].trim();
  };
  const problems = [];
  const yesNoProblems = []; // listed after the form's own problems, in the order of the columns
  if (record.fields.length > columns.length) {
    problems.push(`This line has ${record.fields.length} values but the first line names ${columns.length} columns. A value with a comma must be "in quotes".`);
  }
  const categoryName = cell('category');
  const categoryId = categories.get(categoryName.toLowerCase());
  const form = {
    name: cell('name'),
    category_id: categoryId ? String(categoryId) : '',
    price: cell('price'),
    stock: cell('stock'),
    low_stock_level: cell('low_stock_level') || DEFAULT_LOW_STOCK_LEVEL,
    size_label: cell('size_or_weight'),
    description: cell('description'),
    giftable: readYesNo(cell('giftable'), 'giftable', yesNoProblems),
    handmade: readYesNo(cell('handmade'), 'handmade', yesNoProblems),
  };
  const checked = await products.checkProductForm(form, true);
  for (const problem of checked.problems) {
    // The category is typed by name here, so say which name was not found.
    if (problem.startsWith('Please choose a category')) {
      problems.push(categoryName ? `Category "${categoryName}" is not in the list. Use one of the category names shown on the page.` : 'Category is empty. Use one of the category names shown on the page.');
    } else {
      problems.push(problem);
    }
  }
  problems.push(...yesNoProblems);
  return { line: record.line, name: checked.values.name, problems, values: checked.values };
}

// yes / no (also y, n, 1, 0, true, false; empty is no). Anything else is a problem.
function readYesNo(text, column, problems) {
  const word = text.toLowerCase();
  if (['', 'no', 'n', '0', 'false'].includes(word)) return '0';
  if (['yes', 'y', '1', 'true'].includes(word)) return '1';
  problems.push(`${column} must be yes or no (it says "${text}").`);
  return '0';
}

// What the page shows for a valid row (money in paise; the page formats it).
function preview(values) {
  return { name: values.name, price: values.price, stock: values.stock, giftable: values.giftable, handmade: values.handmade };
}

// Every category a product can be put in, by its name in small letters.
async function categoryIdsByName() {
  const categories = await products.allCategories();
  return new Map(categories.map((category) => [category.name.toLowerCase(), category.id]));
}

// ---------- The CSV reader ----------

// Splits CSV text into records: [{ line, fields: [...] }] (line = the line the record starts on), or { problem }.
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // the byte-order mark Excel adds
  const records = [];
  let fields = [];
  let field = '';
  let state = 'start'; // start (of a value), plain, quoted, afterQuote (the closing quote was just read)
  let line = 1;
  let recordLine = 1;
  let quoteLine = 1;
  const endRecord = () => {
    fields.push(field);
    records.push({ line: recordLine, fields });
    fields = [];
    field = '';
    state = 'start';
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (state === 'quoted') {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; continue; } // "" is one quote inside quotes
      if (ch === '"') { state = 'afterQuote'; continue; }
      if (ch === '\n') line += 1;
      field += ch;
      continue;
    }
    if (ch === ',') { fields.push(field); field = ''; state = 'start'; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1; // Windows line end
      endRecord();
      line += 1;
      recordLine = line;
      continue;
    }
    if (state === 'afterQuote') {
      return { problem: `Line ${line}: after a closing quote there must be a comma or the end of the line. Write a quote inside a quoted value as two quotes ("").` };
    }
    if (ch === '"') {
      if (state === 'start') { state = 'quoted'; quoteLine = line; continue; }
      return { problem: `Line ${line}: a quote mark (") in the middle of a value. Put the whole value in quotes and write the quote as two quotes ("").` };
    }
    field += ch;
    state = 'plain';
  }
  if (state === 'quoted') return { problem: `The quote opened on line ${quoteLine} is never closed.` };
  if (field !== '' || fields.length > 0 || state === 'afterQuote') endRecord();
  return { records };
}

// One CSV line from values: a value with a comma, a quote or a line break goes in quotes (quotes doubled).
function toCsvLine(values) {
  return values.map((value) => (/[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value)).join(',');
}

module.exports = router;
module.exports.parseCsv = parseCsv; // for check.js
