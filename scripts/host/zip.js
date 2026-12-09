"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { isPortableSegment, ensureOwnedPath } = require("./app-paths");

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const DEFAULT_MAX_FILES = 500;
const DEFAULT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const UNIX_TYPE_MASK = 0o170000;
const UNIX_SYMLINK = 0o120000;
const UNIX_REGULAR = 0o100000;
const UNIX_DIR = 0o040000;

function readArchiveBuffer(zipBufferOrPath, maxArchiveBytes) {
  if (Buffer.isBuffer(zipBufferOrPath)) {
    if (zipBufferOrPath.length > maxArchiveBytes) throw new Error("ZIP archive file size exceeds limit");
    return zipBufferOrPath;
  }
  if (typeof zipBufferOrPath !== "string" || !zipBufferOrPath) {
    throw new Error("ZIP source must be a Buffer or file path");
  }
  const stat = fs.statSync(zipBufferOrPath);
  if (!stat.isFile()) throw new Error("ZIP source path is not a file");
  if (stat.size > maxArchiveBytes) {
    throw new Error(`ZIP archive file size exceeds limit (${maxArchiveBytes} bytes)`);
  }
  return fs.readFileSync(zipBufferOrPath);
}

function findEocdOffset(buf) {
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) !== SIG_EOCD) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLen === buf.length) return i;
  }
  throw new Error("Invalid ZIP archive: End of Central Directory not found");
}

function parseCentralDirectory(buf) {
  if (buf.length < 22) throw new Error("Invalid ZIP archive: file too small");
  const eocdOffset = findEocdOffset(buf);

  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw new Error("Multi-disk ZIP archives are not supported");
  }
  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported");
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Invalid ZIP archive: Central Directory extends past EOCD");
  }

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > cdOffset + cdSize) throw new Error("Truncated Central Directory entry");
    if (buf.readUInt32LE(pos) !== SIG_CENTRAL) throw new Error("Invalid Central Directory signature");

    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc32 = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttr = buf.readUInt32LE(pos + 38);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    const nameEnd = pos + 46 + nameLen;
    const nextPos = nameEnd + extraLen + commentLen;
    if (nextPos > cdOffset + cdSize) throw new Error("Central Directory entry overflows bounds");

    const name = buf.subarray(pos + 46, nameEnd).toString("utf8");
    entries.push({
      name,
      flags,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      externalAttr,
      localHeaderOffset,
    });
    pos = nextPos;
  }

  return { entries, cdOffset };
}

function validateEntrySecurity(entry) {
  if (entry.flags & 0x0001) {
    throw new Error(`Encrypted ZIP entry is not supported: ${entry.name}`);
  }
  const unixType = (entry.externalAttr >>> 16) & UNIX_TYPE_MASK;
  if (unixType === UNIX_SYMLINK) {
    throw new Error(`Symlink entry blocked in ZIP archive: ${entry.name}`);
  }
  if (unixType !== 0 && unixType !== UNIX_REGULAR && unixType !== UNIX_DIR) {
    throw new Error(`Unsupported special file entry in ZIP archive: ${entry.name}`);
  }
}

function validateRelativeZipPath(rawName) {
  if (typeof rawName !== "string" || !rawName) {
    throw new Error("ZIP entry has an empty path");
  }
  if (rawName.includes("\0")) {
    throw new Error(`ZIP entry contains null byte: ${rawName}`);
  }
  if (rawName.startsWith("/") || rawName.includes("\\") || /^[a-zA-Z]:/.test(rawName)) {
    throw new Error(`Unsafe absolute or backslash path in ZIP entry: ${rawName}`);
  }

  const isDirectory = rawName.endsWith("/");
  const trimmed = isDirectory ? rawName.slice(0, -1) : rawName;
  if (!trimmed) throw new Error(`Invalid ZIP entry path: ${rawName}`);

  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (!isPortableSegment(segment)) {
      throw new Error(`Unsafe path traversal segment in ZIP entry: ${rawName}`);
    }
  }
  return { segments, isDirectory };
}

function decompressEntry(buf, entry, cdOffset, maxBytes) {
  if (entry.localHeaderOffset + 30 > cdOffset) {
    throw new Error(`Invalid local header offset for ZIP entry: ${entry.name}`);
  }
  if (buf.readUInt32LE(entry.localHeaderOffset) !== SIG_LOCAL) {
    throw new Error(`Invalid local file header signature for ZIP entry: ${entry.name}`);
  }

  const lhNameLen = buf.readUInt16LE(entry.localHeaderOffset + 26);
  const lhExtraLen = buf.readUInt16LE(entry.localHeaderOffset + 28);
  const dataStart = entry.localHeaderOffset + 30 + lhNameLen + lhExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > cdOffset) {
    throw new Error(`ZIP entry data extends past Central Directory: ${entry.name}`);
  }

  const compressed = buf.subarray(dataStart, dataEnd);
  let data;
  if (entry.method === 0) {
    if (compressed.length !== entry.uncompressedSize) {
      throw new Error(`Stored ZIP entry size mismatch: ${entry.name}`);
    }
    if (compressed.length > maxBytes) {
      throw new Error(`ZIP archive exceeds maxTotalBytes limit (${maxBytes})`);
    }
    data = Buffer.from(compressed);
  } else if (entry.method === 8) {
    try {
      data = zlib.inflateRawSync(compressed, { maxOutputLength: maxBytes });
    } catch (err) {
      if (
        err &&
        (err.code === "ERR_BUFFER_OUT_OF_RANGE" ||
          err.code === "ERR_OUT_OF_RANGE" ||
          err instanceof RangeError ||
          /Cannot create a Buffer larger than/i.test(err.message))
      ) {
        throw new Error(`ZIP archive exceeds maxTotalBytes limit (${maxBytes})`);
      }
      throw new Error(`Failed to inflate ZIP entry ${entry.name}: ${err.message}`);
    }
    if (data.length !== entry.uncompressedSize) {
      throw new Error(`ZIP entry inflated size mismatch: ${entry.name}`);
    }
  } else {
    throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}`);
  }

  if ((zlib.crc32(data) >>> 0) !== (entry.crc32 >>> 0)) {
    throw new Error(`ZIP CRC-32 checksum mismatch for ${entry.name}`);
  }
  return data;
}

function extractZipSafe(zipBufferOrPath, targetDir, options = {}) {
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const buf = readArchiveBuffer(zipBufferOrPath, Math.max(maxTotalBytes * 2, 64 * 1024 * 1024));
  const { entries, cdOffset } = parseCentralDirectory(buf);

  if (entries.length > maxFiles) {
    throw new Error(`ZIP archive exceeds maxFiles limit (${maxFiles})`);
  }

  const resolvedTarget = ensureOwnedPath(path.resolve(targetDir));

  let declaredTotal = 0;
  let actualTotal = 0;
  const extractedFiles = [];
  const seen = new Set();

  for (const entry of entries) {
    validateEntrySecurity(entry);
    const { segments, isDirectory } = validateRelativeZipPath(entry.name);
    const identity = segments.join("/").normalize("NFC").toLowerCase();
    if (seen.has(identity)) throw new Error("Duplicate ZIP entry path");
    seen.add(identity);

    if (isDirectory) {
      ensureOwnedPath(resolvedTarget, segments);
      continue;
    }

    declaredTotal += entry.uncompressedSize;
    if (entry.uncompressedSize > maxTotalBytes || declaredTotal > maxTotalBytes) {
      throw new Error(`ZIP archive exceeds maxTotalBytes limit (${maxTotalBytes})`);
    }

    const remaining = maxTotalBytes - actualTotal;
    const data = decompressEntry(buf, entry, cdOffset, remaining);
    actualTotal += data.length;
    if (actualTotal > maxTotalBytes) {
      throw new Error(`ZIP archive exceeds maxTotalBytes limit (${maxTotalBytes})`);
    }

    const parent = ensureOwnedPath(resolvedTarget, segments.slice(0, -1));
    fs.writeFileSync(path.join(parent, segments.at(-1)), data, { flag: "wx", mode: 0o600 });
    extractedFiles.push(entry.name);
  }

  return { fileCount: extractedFiles.length, totalBytes: actualTotal, files: extractedFiles };
}

function readZipEntry(zipBufferOrPath, entryName, options = {}) {
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const buf = readArchiveBuffer(zipBufferOrPath, 64 * 1024 * 1024);
  const { entries, cdOffset } = parseCentralDirectory(buf);

  const match = entries.find((entry) => entry.name === entryName);
  if (!match) return null;

  validateEntrySecurity(match);
  const { isDirectory } = validateRelativeZipPath(match.name);
  if (isDirectory) return null;
  if (match.uncompressedSize > maxBytes) {
    throw new Error(`ZIP entry ${entryName} exceeds maxBytes limit (${maxBytes})`);
  }
  return decompressEntry(buf, match, cdOffset, maxBytes);
}

function createZipBuffer(entries) {
  if (!Array.isArray(entries)) throw new Error("entries must be an array");
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const item of entries) {
    const name = String(item.name);
    const nameBuf = Buffer.from(name, "utf8");
    const rawData = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data || "", "utf8");
    const method = item.method === 0 ? 0 : 8;
    const compressed = method === 0 ? rawData : zlib.deflateRawSync(rawData);
    const crc32 = zlib.crc32(rawData) >>> 0;
    const flags = 0x0800; // UTF-8 filename encoding
    const externalAttr = item.unixMode !== undefined ? ((item.unixMode & 0xffff) << 16) >>> 0 : (UNIX_REGULAR | 0o644) << 16;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(SIG_LOCAL, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc32, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(SIG_CENTRAL, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Unix creator
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc32, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(externalAttr >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

module.exports = {
  extractZipSafe,
  readZipEntry,
  createZipBuffer,
};
