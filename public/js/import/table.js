/**
 * Tables in files, read in this browser for the spreadsheet importer (spreadsheet.js) and the
 * TickTick one (ticktick.js): a CSV as any app or Excel saves it, an Excel workbook (.xlsx), or a zip
 * of either. Nothing is uploaded and nothing outside the platform is used.
 *
 * - A text's encoding: UTF-8 (with its BOM or without), UTF-16 with its BOM, else Windows-1252, as
 *   Excel's "CSV (comma delimited)" writes it in Western Europe ("café" in one byte per letter).
 * - A CSV's delimiter: `,` `;` tab or `|`, whichever splits the first lines into the same number of
 *   fields (Excel writes `;` where a comma is the decimal mark), or the one a "sep=;" line names.
 * - Quotes as RFC 4180 has them: a field in quotes may hold the delimiter, line breaks and "" for a quote.
 * - A workbook is a zip of XML (files.js reads the zip): its sheets in order, each with its name, its
 *   cells by their place (B7), the shared texts, and a number in a date's format as the day it is.
 *   The XML is read here, by its few elements: it is what Excel, LibreOffice, Numbers and Google
 *   Sheets write, and the same code runs in the tests, in Node.
 *
 * writeXlsx makes the other way round the one workbook the page offers: the template.
 */
import { isZip, readZip, baseName, MAX_ENTRY_BYTES } from './files.js';

/* -------------------------------- encoding -------------------------------- */

/**
 * The text of a file's bytes and its encoding (`utf-8`, `utf-16le`, `utf-16be`, `windows-1252`):
 * a BOM says it; else UTF-8 when the bytes are valid UTF-8, which Windows-1252 text with an accent
 * never is; else Windows-1252.
 */
export function decodeText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(b), encoding: 'utf-8' };
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b), encoding: 'utf-16le' };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b), encoding: 'utf-16be' };
  // UTF-16 without its BOM: every other byte of a Latin text is zero.
  const sample = b.subarray(0, 512);
  let odd = 0;
  for (let i = 1; i < sample.length; i += 2) if (sample[i] === 0) odd += 1;
  if (sample.length >= 8 && odd > sample.length / 4) return { text: new TextDecoder('utf-16le').decode(b), encoding: 'utf-16le' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(b), encoding: 'windows-1252' };
  }
}

/* ---------------------------------- CSV ----------------------------------- */

export const DELIMITERS = [',', ';', '\t', '|'];

/** How many times `delimiter` is in each of a text's first lines, outside quotes. */
function countsPerLine(text, delimiter, lines = 20) {
  const out = [];
  let n = 0;
  let quoted = false;
  for (let i = 0; i < text.length && out.length < lines; i += 1) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === delimiter) n += 1;
    else if (!quoted && (c === '\n' || c === '\r')) {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      out.push(n);
      n = 0;
    }
  }
  if (out.length < lines && n) out.push(n);
  return out;
}

/**
 * A CSV's delimiter: the one a first line "sep=;" names (Excel's), else the one that splits the
 * first lines most evenly, ties to the order of DELIMITERS. A text with none of them is one column.
 */
export function guessDelimiter(text) {
  const sep = /^﻿?sep=(.)\r?\n/i.exec(text);
  if (sep) return sep[1];
  let best = { delimiter: ',', score: 0 };
  for (const delimiter of DELIMITERS) {
    const counts = countsPerLine(text, delimiter).filter((n, i, all) => n > 0 || i < all.length - 1);
    if (!counts.length || !counts[0]) continue;
    const same = counts.filter((n) => n === counts[0]).length;
    const score = same / counts.length + Math.min(counts[0], 50) / 1000;
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

/**
 * A CSV's rows, as arrays of fields, with `delimiter` (guessed when left out): quotes and doubled
 * quotes, CRLF, CR or LF, a BOM, and Excel's "sep=" line left out.
 */
export function parseDelimited(text, delimiter = guessDelimiter(String(text ?? ''))) {
  const src = String(text ?? '').replace(/^﻿/, '').replace(/^sep=.\r?\n/i, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let fresh = true;
  const endField = () => {
    row.push(field);
    field = '';
    fresh = true;
  };
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (src[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && fresh) {
      quoted = true;
      fresh = false;
    } else if (c === delimiter) endField();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      endField();
      rows.push(row);
      row = [];
    } else {
      field += c;
      fresh = false;
    }
  }
  if (field !== '' || row.length) {
    endField();
    rows.push(row);
  }
  return rows;
}

/* ---------------------------------- XML ----------------------------------- */

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
/** XML's escapes as the characters they stand for. */
export const unescapeXml = (text) => String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name) => {
  if (name[0] === '#') {
    const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }
  return ENTITIES[name] ?? match;
});

/** An element name with any prefix ("x:c" as "c"): Open XML may be written with one. */
const P = '(?:[\\w.-]+:)?';

/** The attributes of a start tag's text: { name: value }, prefixes kept ("r:id"). */
function attributesOf(text) {
  const out = {};
  for (const m of String(text).matchAll(/([\w.:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]] = unescapeXml(m[3] ?? m[4]);
  return out;
}

/** Each element `name` in `xml`: [{ attrs, inner }] (inner '' for an empty one). */
function elements(xml, name) {
  const pattern = new RegExp(`<${P}${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${P}${name}>)`, 'g');
  return [...String(xml).matchAll(pattern)].map((m) => ({ attrs: attributesOf(m[1] ?? ''), inner: m[2] ?? '' }));
}

/** The text in an element's runs (<t>), phonetic guides (<rPh>) left out. */
const textOfRuns = (inner) => elements(String(inner).replace(new RegExp(`<${P}rPh[\\s\\S]*?</${P}rPh>`, 'g'), ''), 't')
  .map((t) => unescapeXml(t.inner)).join('');

/* --------------------------------- .xlsx ---------------------------------- */

/** "B7" → 1 (the column's index, from 0); "AA1" → 26. */
export function columnIndex(ref) {
  const letters = /^[A-Z]+/i.exec(String(ref))?.[0]?.toUpperCase() ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** The formats Excel has built in for days and times (ECMA-376 §18.8.30). */
const BUILT_IN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

/** Whether a number format's code is a date's or a time's: d, m, y, h or s outside quotes and brackets. */
export function isDateFormat(code) {
  const bare = String(code).replace(/"[^"]*"|\[[^\]]*\]|\\.|_.|\*./g, '');
  return /[dmyhs]/i.test(bare) && !/^[#0.,%\s]*$/.test(bare);
}

/**
 * A serial number of Excel's as "YYYY-MM-DD", or "YYYY-MM-DD HH:MM" when it has a time: days from
 * 30 December 1899 (Excel's 1900 calendar, its 29 February 1900 included), or from 1 January 1904.
 */
export function serialDay(serial, date1904 = false) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null;
  const ms = Math.round((n + (date1904 ? 1462 : 0)) * 86400) * 1000 + Date.UTC(1899, 11, 30);
  const iso = new Date(ms).toISOString();
  return n % 1 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

/** The styles (xl/styles.xml) whose numbers are days: the set of their indexes in cellXfs. */
function dateStyles(xml) {
  const custom = new Map(elements(xml, 'numFmt').map((f) => [Number(f.attrs.numFmtId), f.attrs.formatCode ?? '']));
  const xfs = elements(xml, 'cellXfs')[0]?.inner ?? '';
  const out = new Set();
  elements(xfs, 'xf').forEach((xf, i) => {
    const id = Number(xf.attrs.numFmtId);
    if (BUILT_IN_DATES.has(id) || (custom.has(id) && isDateFormat(custom.get(id)))) out.add(i);
  });
  return out;
}

/** A sheet's rows, each cell as text: shared and inline texts, numbers as written, days as YYYY-MM-DD. */
function sheetRows(xml, shared, dates, date1904) {
  const rows = [];
  for (const row of elements(xml, 'row')) {
    const cells = [];
    let next = 0;
    for (const cell of elements(row.inner, 'c')) {
      const at = cell.attrs.r ? columnIndex(cell.attrs.r) : next;
      next = at + 1;
      const type = cell.attrs.t ?? 'n';
      const raw = elements(cell.inner, 'v')[0]?.inner;
      let value = '';
      if (type === 's') value = shared[Number(raw)] ?? '';
      else if (type === 'inlineStr') value = textOfRuns(elements(cell.inner, 'is')[0]?.inner ?? '');
      else if (type === 'b') value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : '';
      else if (type === 'e') value = '';
      else if (raw != null) {
        const text = unescapeXml(raw);
        value = type === 'n' && dates.has(Number(cell.attrs.s)) ? serialDay(text, date1904) ?? text : text;
      }
      if (at >= 0 && at < 1000) cells[at] = value;
    }
    const index = row.attrs.r ? Number(row.attrs.r) - 1 : rows.length;
    if (Number.isInteger(index) && index >= 0 && index < 1_000_000) rows[index] = Array.from(cells, (c) => c ?? '');
  }
  return Array.from(rows, (r) => r ?? []);
}

/** "worksheets/sheet1.xml" from xl/workbook.xml's folder, or an absolute "/xl/…". */
const partPath = (target) => (String(target).startsWith('/') ? String(target).slice(1) : `xl/${String(target).replace(/^\.\//, '')}`);

/**
 * A workbook's sheets, in its order: [{ name, rows }]. `entries` are its zip's (files.js readZip).
 * Sheets that are charts or have nothing in them are left out.
 */
export async function readXlsx(entries) {
  const byName = new Map(entries.map((e) => [e.name.replace(/^\/+/, ''), e]));
  const text = async (name) => {
    const entry = byName.get(name);
    if (!entry || entry.size > MAX_ENTRY_BYTES) return '';
    return new TextDecoder('utf-8').decode(await entry.read());
  };
  const workbook = await text('xl/workbook.xml');
  const rels = new Map(elements(await text('xl/_rels/workbook.xml.rels'), 'Relationship').map((r) => [r.attrs.Id, r.attrs.Target]));
  const shared = elements(await text('xl/sharedStrings.xml'), 'si').map((si) => textOfRuns(si.inner));
  const dates = dateStyles(await text('xl/styles.xml'));
  const date1904 = /date1904\s*=\s*["'](1|true)["']/i.test(workbook);
  const sheets = [];
  for (const sheet of elements(workbook, 'sheet')) {
    const rid = Object.entries(sheet.attrs).find(([k]) => /(^|:)id$/.test(k) && k !== 'sheetId')?.[1];
    const target = rels.get(rid);
    if (!target) continue;
    const rows = sheetRows(await text(partPath(target)), shared, dates, date1904);
    if (rows.some((r) => r.some((c) => String(c).trim()))) sheets.push({ name: sheet.attrs.name ?? '', rows });
  }
  return sheets;
}

/** Whether a zip's entries are a workbook's. */
export const isWorkbook = (entries) => entries.some((e) => e.name.replace(/^\/+/, '') === 'xl/workbook.xml');

/* -------------------------------- the files ------------------------------- */

/** A file's name without its folder and its extension: "Shopping 2026.xlsx" → "Shopping 2026". */
export const stem = (name) => baseName(name).replace(/\.[^.]+$/, '');

/**
 * The tables in what was chosen: [{ file, sheet, rows, encoding }]: a CSV (or TSV or TXT) as it is,
 * each sheet of a workbook, and the CSVs and workbooks in a zip (Any.do emails one). An old binary
 * Excel file (.xls) is not read: `unread` names it, for the page to ask for .xlsx or CSV.
 */
export async function readTables(files) {
  const tables = [];
  const unread = [];
  const fromText = (name, bytes) => {
    const { text, encoding } = decodeText(bytes);
    tables.push({ file: baseName(name), sheet: null, rows: parseDelimited(text), encoding });
  };
  for (const file of files) {
    const name = file.name || '';
    if (await isZip(file)) {
      const entries = await readZip(file);
      if (isWorkbook(entries)) {
        for (const sheet of await readXlsx(entries)) tables.push({ file: baseName(name), sheet: sheet.name, rows: sheet.rows, encoding: null });
        continue;
      }
      for (const entry of entries) {
        if (entry.size > MAX_ENTRY_BYTES || /(^|\/)(__MACOSX|\.)/.test(entry.name)) continue;
        if (/\.(csv|tsv|txt)$/i.test(entry.name)) fromText(entry.name, await entry.read());
        else unread.push(baseName(entry.name));
      }
      continue;
    }
    if (file.size > MAX_ENTRY_BYTES) {
      unread.push(baseName(name));
      continue;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    // An .xls of Excel 97–2003 (an OLE file) is binary: not a CSV, however it is named.
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) unread.push(baseName(name));
    else fromText(name, bytes);
  }
  return { tables, unread };
}

/* ----------------------------- the template ------------------------------- */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A zip of `files` ([{ name, text }]), stored: small, and every reader opens it. */
function storedZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = enc.encode(file.name);
    const data = enc.encode(file.text);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2]]
      .forEach(([at, value, size]) => (size === 4 ? local.setUint32(at, value, true) : local.setUint16(at, value, true)));
    const head = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [42, offset, 4]]
      .forEach(([at, value, size]) => (size === 4 ? head.setUint32(at, value, true) : head.setUint16(at, value, true)));
    parts.push(new Uint8Array(local.buffer), name, data);
    central.push(new Uint8Array(head.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const dirLength = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirLength, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const escapeXml = (text) => String(text).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])
  // Characters XML 1.0 can't hold at all.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const letters = (i) => (i < 26 ? String.fromCharCode(65 + i) : letters(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));
const serialOf = (day) => (Date.parse(`${day}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000;

/**
 * A workbook of one sheet, `name`, with `rows` (arrays of texts; a "YYYY-MM-DD" is written as a
 * day, in the format of the computer that opens it), as the bytes of an .xlsx. The first row is
 * bold, as column names are.
 */
export function writeXlsx(rows, name = 'Sheet1') {
  const sheetName = escapeXml(String(name).replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Sheet1');
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => {
    const ref = `${letters(c)}${r + 1}`;
    if (r > 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) return `<c r="${ref}" s="1"><v>${serialOf(value)}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${r === 0 ? ' s="2"' : ''}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const NS = 'http://schemas.openxmlformats.org';
  return storedZip([
    { name: '[Content_Types].xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` }, // i18n-exempt: the workbook’s XML
    { name: '_rels/.rels', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` }, // i18n-exempt: the workbook’s XML
    { name: 'xl/workbook.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>` }, // i18n-exempt: the workbook’s XML
    { name: 'xl/_rels/workbook.xml.rels', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` }, // i18n-exempt: the workbook’s XML
    { name: 'xl/styles.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>` }, // i18n-exempt: the workbook’s XML
    { name: 'xl/worksheets/sheet1.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${NS}/spreadsheetml/2006/main"><cols><col min="1" max="1" width="36" customWidth="1"/><col min="2" max="${Math.max(2, rows[0]?.length ?? 2)}" width="16" customWidth="1"/></cols><sheetData>${body}</sheetData></worksheet>` }, // i18n-exempt: the workbook’s XML
  ]);
}
