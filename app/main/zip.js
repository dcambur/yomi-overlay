// Reads Yomitan dictionary archives with node:zlib only, entries straight into memory.
// CRC is not checked: some repacked archives fail it but hold valid JSON.

const fs = require('fs');
const zlib = require('zlib');

const EOCD_SIG = 0x06054b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const EOCD64_SIG = 0x06064b50;
const CENTRAL_SIG = 0x02014b50;

/** Read `len` bytes at `at` without loading the whole file. */
function readAt(fd, at, len) {
  const buf = Buffer.allocUnsafe(len);
  fs.readSync(fd, buf, 0, len, at);
  return buf;
}

/** Where the end-of-central-directory record starts, scanning back from EOF. */
function findEOCD(buf) {
  // 22 bytes plus a comment of up to 65535: scan the largest legal window.
  const min = Math.max(0, buf.length - (22 + 0xffff));
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

/** Parse a central directory read on its own; `p` is relative to its start. */
function parseCentralDirectory(cd, count) {
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.length; i++) {
    if (cd.readUInt32LE(p) !== CENTRAL_SIG) break;
    const method = cd.readUInt16LE(p + 10);
    let size = cd.readUInt32LE(p + 20);          // compressed
    const uncompressed = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let offset = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);

    // zip64 extra field (tag 0x0001) holds only the fields that overflowed, in
    // order uncompressed, compressed, offset.
    if (size === 0xffffffff || offset === 0xffffffff) {
      let e = p + 46 + nameLen;
      const stop = e + extraLen;
      while (e + 4 <= stop) {
        const tag = cd.readUInt16LE(e);
        const len = cd.readUInt16LE(e + 2);
        if (tag === 0x0001) {
          let q = e + 4;
          if (uncompressed === 0xffffffff) q += 8;   // present, unused here
          if (size === 0xffffffff) { size = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (offset === 0xffffffff) { offset = Number(cd.readBigUInt64LE(q)); }
          break;
        }
        e += 4 + len;
      }
    }

    entries.set(name, { offset, method, size });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** An opened archive. Only the central directory is read up front. */
function open(zipPath) {
  const fd = fs.openSync(zipPath, 'r');
  let entries;
  try {
    const size = fs.fstatSync(fd).size;
    // Read enough tail to find the record whatever the comment length.
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = readAt(fd, size - tailLen, tailLen);
    const at = findEOCD(tail);
    if (at < 0) throw new Error('not a zip file (no end-of-central-directory)');

    let count = tail.readUInt16LE(at + 10);
    let cdSize = tail.readUInt32LE(at + 12);
    let cdStart = tail.readUInt32LE(at + 16);

    // Zip64: the real values live in a record the locator just before points at.
    if (count === 0xffff || cdStart === 0xffffffff || cdSize === 0xffffffff) {
      const loc = at - 20;
      if (loc >= 0 && tail.readUInt32LE(loc) === EOCD64_LOCATOR_SIG) {
        const rec = Number(tail.readBigUInt64LE(loc + 8));
        const z64 = readAt(fd, rec, 56);
        if (z64.readUInt32LE(0) !== EOCD64_SIG) throw new Error('bad zip64 record');
        count = Number(z64.readBigUInt64LE(32));
        cdSize = Number(z64.readBigUInt64LE(40));
        cdStart = Number(z64.readBigUInt64LE(48));
      }
    }
    entries = parseCentralDirectory(readAt(fd, cdStart, cdSize), count);
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }

  function read(name) {
    const e = entries.get(name);
    if (!e) throw new Error(`no such entry: ${name}`);
    // Data starts after the LOCAL header's name/extra, which can differ from the central one.
    const local = readAt(fd, e.offset, 30);
    const nameLen = local.readUInt16LE(26);
    const extraLen = local.readUInt16LE(28);
    const raw = readAt(fd, e.offset + 30 + nameLen + extraLen, e.size);
    if (e.method === 0) return raw;                // stored
    if (e.method === 8) return zlib.inflateRawSync(raw);
    throw new Error(`unsupported compression method ${e.method} for ${name}`);
  }

  // The first `bytes` of an entry, without inflating the rest.
  // Z_SYNC_FLUSH returns what it has instead of failing on the truncated stream.
  function readPrefix(name, bytes = 64 * 1024) {
    const e = entries.get(name);
    if (!e) throw new Error(`no such entry: ${name}`);
    const local = readAt(fd, e.offset, 30);
    const at = e.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    const want = Math.min(e.size, bytes);
    const raw = readAt(fd, at, want);
    if (e.method === 0) return raw;
    return zlib.inflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  }

  return {
    names: () => [...entries.keys()],
    read,
    readPrefix,
    readJSON: (name) => JSON.parse(read(name).toString('utf8')),
    close: () => { try { fs.closeSync(fd); } catch { /* already closed */ } },
  };
}

module.exports = { open };
