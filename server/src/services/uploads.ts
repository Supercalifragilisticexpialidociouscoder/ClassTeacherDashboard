import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyRequest } from 'fastify';
import type { Pool, Queryable } from '../db/pool.js';
import { AppError, badRequest, storageUnavailable, tooLarge } from '../lib/errors.js';
import { type FileKind, MIME, detectFileKind, kindFromExtension, safeFilename } from '../lib/fileType.js';
import type { StorageDriver } from '../storage/index.js';

const TMP_DIR = path.join(os.tmpdir(), 'classflow-uploads');

export interface ReceivedFile {
  tmpPath: string;
  originalName: string;
  safeName: string;
  size: number;
  sha256: string;
}

export interface StoredFile extends ReceivedFile {
  kind: FileKind;
  mime: string;
  storageKey: string;
}

/** Streams a single multipart file to a private temp file, hashing it and enforcing the size limit. */
export async function receiveFile(req: FastifyRequest, maxBytes: number): Promise<ReceivedFile> {
  if (!req.isMultipart()) throw badRequest('Expected a multipart/form-data upload');
  const part = await req.file({ limits: { fileSize: maxBytes, files: 1, fields: 5 } });
  if (!part) throw badRequest('No file was uploaded');
  await fsp.mkdir(TMP_DIR, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(TMP_DIR, randomUUID());
  const hash = createHash('sha256');
  let size = 0;
  try {
    await pipeline(
      part.file,
      new Transform({
        transform(chunk, _enc, cb) {
          hash.update(chunk);
          size += chunk.length;
          cb(null, chunk);
        },
      }),
      fs.createWriteStream(tmpPath, { mode: 0o600 }),
    );
  } catch (err) {
    await fsp.rm(tmpPath, { force: true });
    throw err;
  }
  if (part.file.truncated) {
    await fsp.rm(tmpPath, { force: true });
    throw tooLarge(`File exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MB limit`);
  }
  if (size === 0) {
    await fsp.rm(tmpPath, { force: true });
    throw badRequest('The uploaded file is empty');
  }
  const originalName = (part.filename || 'upload').slice(0, 255);
  return { tmpPath, originalName, safeName: safeFilename(originalName), size, sha256: hash.digest('hex') };
}

/** Verifies the actual content type (file signature) and that it matches the extension. */
export async function verifyKind(file: ReceivedFile, allowed: FileKind[]): Promise<FileKind> {
  const extKind = kindFromExtension(file.originalName);
  if (!extKind) throw badRequest(`Unsupported file extension. Allowed: ${allowed.join(', ')}`);
  const detected = await detectFileKind(file.tmpPath);
  if (!detected) throw badRequest('The file content is not a recognised document type');
  if (detected !== extKind) throw badRequest(`The file content (${detected}) does not match its .${extKind} extension`);
  if (!allowed.includes(detected)) throw badRequest(`${detected.toUpperCase()} files are not accepted here. Allowed: ${allowed.join(', ')}`);
  return detected;
}

/** Writes the verified file to private storage under a random key. Throws 503 if storage fails. */
export async function storeFile(storage: StorageDriver, file: ReceivedFile, kind: FileKind, purpose: string): Promise<StoredFile> {
  const storageKey = `${purpose}/${new Date().getUTCFullYear()}/${randomBytes(16).toString('hex')}`;
  try {
    await storage.put(storageKey, file.tmpPath, MIME[kind], file.size);
  } catch {
    throw storageUnavailable();
  }
  return { ...file, kind, mime: MIME[kind], storageKey };
}

export async function insertFileRow(
  q: Queryable,
  f: StoredFile,
  meta: { driver: string; purpose: string; taskId: string | null; classId: string | null; uploadedBy: string; retentionDays: number },
): Promise<string> {
  const r = await q.query(
    `INSERT INTO files (storage_key, storage_driver, original_name, safe_name, mime_type, detected_type, size_bytes, sha256,
                        purpose, task_id, class_id, uploaded_by, retain_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now() + make_interval(days => $13)) RETURNING id`,
    [f.storageKey, meta.driver, f.originalName, f.safeName, f.mime, f.kind, f.size, f.sha256, meta.purpose, meta.taskId, meta.classId, meta.uploadedBy, meta.retentionDays],
  );
  return r.rows[0].id;
}

export async function cleanupTemp(file: ReceivedFile | null) {
  if (file) await fsp.rm(file.tmpPath, { force: true }).catch(() => {});
}

export async function recordUploadFailure(
  pool: Pool,
  info: { userId: string; taskId: string | null; purpose: string; originalName?: string; size?: number; error: unknown },
) {
  const reason = info.error instanceof AppError ? `${info.error.code}: ${info.error.message}` : 'internal_error';
  await pool
    .query(
      `INSERT INTO upload_failures (user_id, task_id, purpose, original_name, size_bytes, reason) VALUES ($1, $2, $3, $4, $5, $6)`,
      [info.userId, info.taskId, info.purpose, (info.originalName ?? '').slice(0, 255), info.size ?? null, reason.slice(0, 500)],
    )
    .catch(() => {});
}

/**
 * Full upload pipeline: receive -> verify signature -> store blob -> persist metadata.
 * If persisting fails the stored blob is removed, so a failed request never leaves a
 * submission that looks successful; every failure is recorded for the storage report.
 */
export async function handleUpload<T>(
  deps: { pool: Pool; storage: StorageDriver },
  req: FastifyRequest,
  opts: { maxBytes: number; allowed: FileKind[]; purpose: 'question_paper' | 'reference' | 'submission' | 'lab_evidence'; taskId: string | null; userId: string },
  persist: (stored: StoredFile) => Promise<T>,
): Promise<T> {
  let received: ReceivedFile | null = null;
  let stored: StoredFile | null = null;
  try {
    received = await receiveFile(req, opts.maxBytes);
    const kind = await verifyKind(received, opts.allowed);
    stored = await storeFile(deps.storage, received, kind, opts.purpose);
    return await persist(stored);
  } catch (err) {
    if (stored) await deps.storage.remove(stored.storageKey).catch(() => {});
    await recordUploadFailure(deps.pool, {
      userId: opts.userId, taskId: opts.taskId, purpose: opts.purpose, originalName: received?.originalName, size: received?.size, error: err,
    });
    throw err;
  } finally {
    await cleanupTemp(received);
  }
}
