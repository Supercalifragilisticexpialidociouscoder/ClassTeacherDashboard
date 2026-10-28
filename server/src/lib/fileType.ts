import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Content-based file type detection. The file extension is never trusted on its own:
 * the detected type must be allowed AND consistent with the extension the user supplied.
 */
export type FileKind = 'pdf' | 'pptx' | 'ppt' | 'docx' | 'doc' | 'xlsx' | 'xls' | 'png' | 'jpg' | 'zip';

export const MIME: Record<FileKind, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  png: 'image/png',
  jpg: 'image/jpeg',
  zip: 'application/zip',
};

export const KNOWN_KINDS = Object.keys(MIME) as FileKind[];

const EXT_TO_KIND: Record<string, FileKind> = {
  '.pdf': 'pdf', '.pptx': 'pptx', '.ppt': 'ppt', '.docx': 'docx', '.doc': 'doc',
  '.xlsx': 'xlsx', '.xls': 'xls', '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.zip': 'zip',
};

export function kindFromExtension(filename: string): FileKind | null {
  return EXT_TO_KIND[path.extname(filename).toLowerCase()] ?? null;
}

const OLE2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const utf16 = (s: string) => Buffer.from(s, 'utf16le');

/** Reads entry names from a ZIP central directory (handles the common non-ZIP64 case). */
async function zipEntryNames(fh: fs.FileHandle, size: number): Promise<string[] | null> {
  const tailLen = Math.min(size, 65_557);
  const tail = Buffer.alloc(tailLen);
  await fh.read(tail, 0, tailLen, size - tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > size || cdSize > 8 * 1024 * 1024) return null;
  const cd = Buffer.alloc(cdSize);
  await fh.read(cd, 0, cdSize, cdOffset);
  const names: string[] = [];
  let p = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    names.push(cd.subarray(p + 46, p + 46 + nameLen).toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

export async function detectFileKind(filePath: string): Promise<FileKind | null> {
  const fh = await fs.open(filePath, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 8) return null;
    const head = Buffer.alloc(Math.min(size, 1024));
    await fh.read(head, 0, head.length, 0);

    if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    if (head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';

    if (head.readUInt32LE(0) === 0x04034b50) {
      const names = await zipEntryNames(fh, size);
      if (!names) return null;
      const set = new Set(names);
      if (set.has('[Content_Types].xml')) {
        if (set.has('ppt/presentation.xml')) return 'pptx';
        if (set.has('word/document.xml')) return 'docx';
        if (set.has('xl/workbook.xml')) return 'xlsx';
      }
      return 'zip';
    }

    if (head.subarray(0, 8).equals(OLE2)) {
      // Legacy Office: identify by the stream names stored (UTF-16LE) in the compound file directory.
      const buf = await fh.readFile();
      if (buf.includes(utf16('PowerPoint Document'))) return 'ppt';
      if (buf.includes(utf16('WordDocument'))) return 'doc';
      if (buf.includes(utf16('Workbook')) || buf.includes(utf16('Book'))) return 'xls';
      return null;
    }
    return null;
  } finally {
    await fh.close();
  }
}

/** Removes path components and characters that are unsafe in headers or filesystems. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^A-Za-z0-9._ ()-]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const ext = path.extname(cleaned).slice(0, 10);
  const stem = cleaned.slice(0, cleaned.length - ext.length).slice(0, 100) || 'file';
  return `${stem}${ext}`;
}

export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
