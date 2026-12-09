// npm run db:init    create tables (safe to re-run)
// npm run db:reset   drop + recreate everything (needed when switching EMBEDDINGS_PROVIDER)
import { readFile } from 'node:fs/promises';
import { config, EMBEDDING_DIM } from './config.js';
import { db, closeDb } from './db.js';

const reset = process.argv.includes('--reset');
const sql = (await readFile(new URL('./schema.sql', import.meta.url), 'utf8')).replaceAll('{{DIM}}', String(EMBEDDING_DIM));

try {
  const pool = db();

  if (reset) {
    await pool.query('DROP TABLE IF EXISTS chunks, videos, faqs, qa_log, pages, app_meta CASCADE');
    console.log('Dropped all bot tables.');
  } else {
    // Refuse to mix embedding sizes (e.g. switched local <-> voyage without a reset)
    const { rows } = await pool.query(`SELECT to_regclass('app_meta') AS t, to_regclass('chunks') AS c`);
    if (rows[0].t) {
      const { rows: m } = await pool.query(`SELECT value FROM app_meta WHERE key = 'embedding_dim'`);
      if (m[0] && Number(m[0].value) !== EMBEDDING_DIM) {
        throw new Error(
          `Tables were built for ${m[0].value}-dim embeddings but EMBEDDINGS_PROVIDER=${config.embeddings.provider} uses ${EMBEDDING_DIM}. Run: npm run db:reset`,
        );
      }
    } else if (rows[0].c) {
      throw new Error(`Tables from an older version exist. Run: npm run db:reset`);
    }
  }

  await pool.query(sql);
  await pool.query(
    `INSERT INTO app_meta (key, value) VALUES ('embedding_dim', $1), ('embeddings_provider', $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [String(EMBEDDING_DIM), config.embeddings.provider],
  );
  console.log(`Database ready (pgvector, ${EMBEDDING_DIM}-dim embeddings, provider: ${config.embeddings.provider}).`);
  if (reset) console.log('Now reload content: npm run faqs  and  npm run ingest');
} catch (err) {
  const inner = err.errors?.map((e) => `${e.code || ''} ${e.message}`).join(' | ');
  console.error('DB init failed:', err.message || inner || err.code || err);
  if (err.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(inner || '')) {
    console.error('-> Postgres is not reachable at DATABASE_URL. Check the Neon connection string in .env.');
  }
  if (/extension "vector"/.test(err.message || '')) {
    console.error('-> This Postgres has no pgvector. Use Neon or the Docker image in docker-compose.yml.');
  }
  process.exitCode = 1;
} finally {
  await closeDb();
}
