import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { Config } from '../config.js';

/** Private object storage. Keys are random and never exposed as public URLs. */
export interface StorageDriver {
  readonly name: string;
  put(key: string, sourcePath: string, contentType: string, size: number): Promise<void>;
  open(key: string): Promise<Readable>;
  /** Short-lived signed URL when the backend supports it; null means stream through the API. */
  signedUrl(key: string, opts: { filename: string; contentType: string; ttlSeconds: number; disposition: string }): Promise<string | null>;
  remove(key: string): Promise<void>;
  check(): Promise<void>;
}

const KEY_RE = /^[a-z_]+\/\d{4}\/[a-f0-9]{32}$/;

function assertKey(key: string) {
  if (!KEY_RE.test(key)) throw new Error('invalid storage key');
}

export class LocalStorage implements StorageDriver {
  readonly name = 'local';
  private root: string;

  constructor(dir: string) {
    this.root = path.resolve(dir);
  }

  private pathFor(key: string) {
    assertKey(key);
    return path.join(this.root, key);
  }

  async put(key: string, sourcePath: string) {
    const dest = this.pathFor(key);
    await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    const tmp = `${dest}.partial`;
    await fsp.copyFile(sourcePath, tmp);
    await fsp.chmod(tmp, 0o600);
    await fsp.rename(tmp, dest);
  }

  async open(key: string): Promise<Readable> {
    const p = this.pathFor(key);
    await fsp.access(p);
    return fs.createReadStream(p);
  }

  async signedUrl() {
    return null;
  }

  async remove(key: string) {
    await fsp.rm(this.pathFor(key), { force: true });
  }

  async check() {
    await fsp.mkdir(this.root, { recursive: true, mode: 0o700 });
    const probe = path.join(this.root, `.probe-${process.pid}`);
    await fsp.writeFile(probe, 'ok');
    await fsp.rm(probe, { force: true });
  }
}

/**
 * S3-compatible driver (AWS S3, MinIO, Cloudflare R2...). Configure the bucket as private with
 * default encryption; downloads use presigned GET URLs that expire after SIGNED_URL_TTL_SECONDS.
 */
export class S3Storage implements StorageDriver {
  readonly name = 's3';
  private clientPromise: Promise<any>;

  constructor(private config: Config) {
    this.clientPromise = import('@aws-sdk/client-s3').then(({ S3Client }) =>
      new S3Client({
        region: config.S3_REGION,
        endpoint: config.S3_ENDPOINT || undefined,
        forcePathStyle: config.S3_FORCE_PATH_STYLE,
        credentials: config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY
          ? { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY }
          : undefined,
      }),
    );
  }

  async put(key: string, sourcePath: string, contentType: string, size: number) {
    assertKey(key);
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const client = await this.clientPromise;
    await client.send(new PutObjectCommand({
      Bucket: this.config.S3_BUCKET, Key: key, Body: fs.createReadStream(sourcePath), ContentLength: size, ContentType: contentType,
    }));
  }

  async open(key: string): Promise<Readable> {
    assertKey(key);
    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    const client = await this.clientPromise;
    const r = await client.send(new GetObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key }));
    return r.Body as Readable;
  }

  async signedUrl(key: string, opts: { contentType: string; ttlSeconds: number; disposition: string }) {
    assertKey(key);
    const [{ GetObjectCommand }, { getSignedUrl }] = await Promise.all([import('@aws-sdk/client-s3'), import('@aws-sdk/s3-request-presigner')]);
    const client = await this.clientPromise;
    return getSignedUrl(client, new GetObjectCommand({
      Bucket: this.config.S3_BUCKET, Key: key, ResponseContentDisposition: opts.disposition, ResponseContentType: opts.contentType,
    }), { expiresIn: opts.ttlSeconds });
  }

  async remove(key: string) {
    assertKey(key);
    const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
    const client = await this.clientPromise;
    await client.send(new DeleteObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key }));
  }

  async check() {
    const { HeadBucketCommand } = await import('@aws-sdk/client-s3');
    const client = await this.clientPromise;
    await client.send(new HeadBucketCommand({ Bucket: this.config.S3_BUCKET }));
  }
}

export function createStorage(config: Config): StorageDriver {
  return config.STORAGE_DRIVER === 's3' ? new S3Storage(config) : new LocalStorage(config.STORAGE_LOCAL_DIR);
}
