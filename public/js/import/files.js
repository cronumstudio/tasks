/**
 * The files someone chooses on the file import page (file-page.js), read in this browser: a zip's
 * entries or a text file as it is. Nothing is uploaded; what reaches the server is the bundle the
 * converters make of them (google-tasks.js, todoist.js, trello.js).
 *
 * A zip is read with nothing but the platform: its central directory at the end, then only the
 * entries asked for, each inflated with DecompressionStream('deflate-raw'). A File is a Blob and is
 * read by slices, so a 2 GB Takeout part costs only what is read from it. Zip64 is understood
 * (Takeout writes it for big parts); a zip with a password is refused, as the platform can't open it.
 */

/** Why a file couldn't be read: `not_zip`, `broken`, `encrypted`, `method` (neither stored nor deflated), `unreadable`. */
export class ImportFileError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** An entry bigger than this is never read: no export of tasks comes near it. */
export const MAX_ENTRY_BYTES = 200 * 1024 * 1024;

const utf8 = new TextDecoder('utf-8');
const strict = new TextDecoder('utf-8', { fatal: true });
/**
 * The old DOS code page a name is in when the zip doesn't say UTF-8 and it isn't UTF-8 anyway: 850,
 * the one Windows' "Compressed (zipped) folder" writes names in on most Western European and Latin
 * American systems (437 is the US one, and has every lowercase letter with an accent 850 has). A
 * Todoist backup zipped again with Windows gives its projects their names from these.
 */
const CP850 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0'; // i18n-exempt: a code page's characters, not words

/** An entry's name: UTF-8 when the zip says so (flag 0x800) or when it is valid UTF-8, else code page 850. */
export function nameOf(bytes, flags = 0) {
  if (flags & 0x800) return utf8.decode(bytes);
  try {
    return strict.decode(bytes);
  } catch {
    return Array.from(bytes, (b) => (b < 128 ? String.fromCharCode(b) : CP850[b - 128])).join('');
  }
}

const bytesOf = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Whether a file starts as a zip does ("PK\3\4", or "PK\5\6" for an empty one). */
export async function isZip(blob) {
  const head = await bytesOf(blob, 0, 4);
  return head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5);
}

/** A zip's files (not its folders): [{ name, size, read() → Uint8Array }]. */
export async function readZip(blob) {
  const size = blob.size;
  const tail = await bytesOf(blob, Math.max(0, size - (22 + 0xffff + 20)), size);
  const view = viewOf(tail);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === EOCD) { end = i; break; }
  }
  if (end < 0) throw new ImportFileError('not_zip');
  let count = view.getUint16(end + 10, true);
  let length = view.getUint32(end + 12, true);
  let offset = view.getUint32(end + 16, true);
  if (end >= 20 && view.getUint32(end - 20, true) === ZIP64_LOCATOR) {
    const at = Number(view.getBigUint64(end - 12, true));
    const record = viewOf(await bytesOf(blob, at, at + 56));
    if (record.byteLength < 56 || record.getUint32(0, true) !== ZIP64_EOCD) throw new ImportFileError('broken');
    count = Number(record.getBigUint64(32, true));
    length = Number(record.getBigUint64(40, true));
    offset = Number(record.getBigUint64(48, true));
  }
  if (offset + length > size) throw new ImportFileError('broken');
  const dir = await bytesOf(blob, offset, offset + length);
  const cv = viewOf(dir);
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > dir.length || cv.getUint32(p, true) !== CENTRAL) throw new ImportFileError('broken');
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    let packed = cv.getUint32(p + 20, true);
    let unpacked = cv.getUint32(p + 24, true);
    const nameLength = cv.getUint16(p + 28, true);
    const extraLength = cv.getUint16(p + 30, true);
    const commentLength = cv.getUint16(p + 32, true);
    let local = cv.getUint32(p + 42, true);
    const name = nameOf(dir.subarray(p + 46, p + 46 + nameLength), flags);
    // Zip64's sizes and offset, in the extra field, in this order, only those that didn't fit.
    for (let e = p + 46 + nameLength, stop = e + extraLength; e + 4 <= stop;) {
      const id = cv.getUint16(e, true);
      const len = cv.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        if (unpacked === 0xffffffff) { unpacked = Number(cv.getBigUint64(q, true)); q += 8; }
        if (packed === 0xffffffff) { packed = Number(cv.getBigUint64(q, true)); q += 8; }
        if (local === 0xffffffff) local = Number(cv.getBigUint64(q, true));
      }
      e += 4 + len;
    }
    p += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    const entry = { local, packed, method, flags };
    entries.push({ name, size: unpacked, read: () => readEntry(blob, entry) });
  }
  return entries;
}

async function readEntry(blob, { local, packed, method, flags }) {
  if (flags & 1) throw new ImportFileError('encrypted');
  const head = viewOf(await bytesOf(blob, local, local + 30));
  if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw new ImportFileError('broken');
  const start = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + packed);
  if (method === 0) return new Uint8Array(await data.arrayBuffer());
  if (method !== 8) throw new ImportFileError('method');
  try {
    const stream = data.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw new ImportFileError('broken');
  }
}

/** Bytes as text: UTF-8, its BOM left out (the platform's decoder does that). */
export const textOf = (bytes) => new TextDecoder('utf-8').decode(bytes);

/** The last part of a path: "Takeout/Tasks/Tasks.json" → "Tasks.json". */
export const baseName = (name) => String(name).split(/[\\/]/).pop();

/**
 * The texts in what was chosen: each file as it is, or, a zip, each of its entries `wanted` takes
 * (by name). [{ name, text }], in the order chosen and, in a zip, the zip's.
 */
export async function readChosen(files, wanted) {
  const out = [];
  for (const file of files) {
    if (await isZip(file)) {
      for (const entry of await readZip(file)) {
        if (!wanted(entry.name) || entry.size > MAX_ENTRY_BYTES) continue;
        out.push({ name: entry.name, text: textOf(await entry.read()) });
      }
    } else if (file.size <= MAX_ENTRY_BYTES) {
      out.push({ name: file.name || '', text: textOf(new Uint8Array(await file.arrayBuffer())) });
    }
  }
  return out;
}

/** A JSON text read, or null when it isn't JSON. */
export function jsonOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
