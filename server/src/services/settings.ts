import type { Queryable } from '../db/pool.js';
import { type FileKind, KNOWN_KINDS } from '../lib/fileType.js';

export interface SystemSettings {
  allowed_file_types: FileKind[];
  max_upload_mb: number;
  max_extension_days: number;
  max_late_penalty_percent: number;
  file_retention_days: number;
}

export const SETTING_KEYS = ['allowed_file_types', 'max_upload_mb', 'max_extension_days', 'max_late_penalty_percent', 'file_retention_days'] as const;

export async function getSettings(q: Queryable): Promise<SystemSettings> {
  const r = await q.query('SELECT key, value FROM system_settings');
  const map = Object.fromEntries(r.rows.map((x) => [x.key, x.value]));
  return {
    allowed_file_types: ((map.allowed_file_types as string[]) ?? ['pdf']).filter((k): k is FileKind => (KNOWN_KINDS as string[]).includes(k)),
    max_upload_mb: Number(map.max_upload_mb ?? 50),
    max_extension_days: Number(map.max_extension_days ?? 30),
    max_late_penalty_percent: Number(map.max_late_penalty_percent ?? 100),
    file_retention_days: Number(map.file_retention_days ?? 730),
  };
}
