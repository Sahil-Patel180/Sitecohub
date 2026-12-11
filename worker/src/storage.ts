import { gzipSync } from 'node:zlib';
import { db } from './db.js';
import { log } from './log.js';

const BUCKET = 'extractions';

/** Upload the raw sample dump for a confirmed snapshot; returns the object key or null. */
export async function uploadRaw(key: string, payload: unknown): Promise<string | null> {
  const body = gzipSync(Buffer.from(JSON.stringify(payload)));
  const { error } = await db().storage.from(BUCKET).upload(key, body, {
    contentType: 'application/gzip',
    upsert: true,
  });
  if (error) {
    log.warn('raw upload failed', { key, err: error.message });
    return null;
  }
  return key;
}
