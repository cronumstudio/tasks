/**
 * Zips made in the tests, as an export would make them: each entry stored or deflated, its name in
 * UTF-8 (or, with `utf8: false`, bytes as they are and no UTF-8 flag, as Windows' "Compressed
 * (zipped) folder" writes them), a central directory at the end. What public/js/import/files.js reads
 * in the browser.
 */
import zlib from 'node:zlib';

/** A zip of `entries` ([{ name: string | Buffer, data: Buffer | string, store?: true, encrypted?: true, utf8?: false }]), as a Buffer. */
export function zipOf(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.isBuffer(entry.name) ? entry.name : Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    const packed = entry.store ? data : zlib.deflateRawSync(data);
    const method = entry.store ? 0 : 8;
    const flags = (entry.utf8 === false ? 0 : 0x0800) | (entry.encrypted ? 1 : 0);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, packed);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(flags, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(head, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

/** A file as the page's file box gives it: a Blob with a name. */
export const fileOf = (name, bytes, type = '') => new File([bytes], name, { type });
