import pg from 'pg';
import { config } from './config.js';

let pool;

export function db() {
  if (!pool) {
    const url = new URL(config.databaseUrl);
    const needsSsl =
      /require|verify/.test(url.searchParams.get('sslmode') || '') || /neon\.tech|supabase\.co/.test(url.host);
    // Handle SSL here instead of via URL params (avoids pg's sslmode warning)
    url.searchParams.delete('sslmode');
    url.searchParams.delete('channel_binding');
    pool = new pg.Pool({
      connectionString: url.toString(),
      ssl: needsSsl ? { rejectUnauthorized: true } : undefined,
      max: 5,
    });
  }
  return pool;
}

export async function closeDb() {
  if (pool) await pool.end();
  pool = undefined;
}

// pgvector literal: [0.1,0.2,...]
export function toVector(arr) {
  return `[${arr.join(',')}]`;
}
