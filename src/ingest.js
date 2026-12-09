import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { db, closeDb, toVector } from './db.js';
import { getSpaces, getPagesInSpace, storageToText, extractVideoUrls } from './confluence.js';
import { chunkText } from './chunk.js';
import { embedDocuments } from './embeddings.js';

/**
 * Sync Confluence spaces + videos.json into Postgres.
 * Only pages whose version changed are re-embedded.
 * Pages deleted in Confluence are removed.
 * @param {{ full?: boolean }} opts  full=true re-embeds everything
 */
export async function runIngest({ full = false } = {}) {
  const started = Date.now();
  const pool = db();
  const wanted = config.confluence.spaces;
  const spaces = await getSpaces(wanted.map((s) => s.key));

  const missing = wanted.filter((w) => !spaces.find((s) => s.key === w.key));
  if (missing.length) console.warn(`Spaces not found / no access: ${missing.map((m) => m.key).join(', ')}`);

  const stats = { pages: 0, updated: 0, skipped: 0, removed: 0, videos: 0, faqs: 0 };

  for (const space of spaces) {
    const label = wanted.find((w) => w.key === space.key)?.label || space.key;
    console.log(`\n== ${space.key} (${space.name}) -> ${label}`);

    const existing = new Map(
      (await pool.query('SELECT id, version FROM pages WHERE space_key = $1', [space.key])).rows.map((r) => [r.id, r.version]),
    );
    const seen = new Set();

    for await (const page of getPagesInSpace(space.id)) {
      stats.pages++;
      seen.add(page.id);

      if (!full && existing.get(page.id) === page.version) {
        stats.skipped++;
        continue;
      }

      const text = storageToText(page.html);
      if (text.length < 40) { stats.skipped++; continue; }

      const header = `Product: ${label} | Page: ${page.title}`;
      const chunks = chunkText(text).map((c) => `${header}\n\n${c}`);
      const vectors = await embedDocuments(chunks);

      const videoUrls = extractVideoUrls(page.html);
      const videoDesc = `${header}\n\n${text.slice(0, 600)}`;
      const videoVectors = videoUrls.length ? await embedDocuments(videoUrls.map(() => videoDesc)) : [];

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO pages (id, space_key, product, title, url, version, synced_at)
           VALUES ($1,$2,$3,$4,$5,$6, now())
           ON CONFLICT (id) DO UPDATE SET space_key=$2, product=$3, title=$4, url=$5, version=$6, synced_at=now()`,
          [page.id, space.key, label, page.title, page.url, page.version],
        );
        await client.query('DELETE FROM chunks WHERE page_id = $1', [page.id]);
        for (let i = 0; i < chunks.length; i++) {
          await client.query(
            'INSERT INTO chunks (page_id, chunk_index, content, embedding) VALUES ($1,$2,$3,$4::vector)',
            [page.id, i, chunks[i], toVector(vectors[i])],
          );
        }
        await client.query('DELETE FROM videos WHERE source_page_id = $1', [page.id]);
        for (let i = 0; i < videoUrls.length; i++) {
          await client.query(
            `INSERT INTO videos (url, title, product, description, source_page_id, embedding)
             VALUES ($1,$2,$3,$4,$5,$6::vector)
             ON CONFLICT (url) DO UPDATE SET title=$2, product=$3, description=$4, source_page_id=$5, embedding=$6::vector`,
            [videoUrls[i], `${page.title} (video)`, label, videoDesc, page.id, toVector(videoVectors[i])],
          );
        }
        // Page changed -> earlier AI answers built on it may be stale
        await client.query('UPDATE qa_log SET cacheable = false WHERE $1 = ANY(page_ids)', [page.id]);
        await client.query('COMMIT');
        stats.updated++;
        stats.videos += videoUrls.length;
        console.log(`  ✓ ${page.title} — ${chunks.length} chunks${videoUrls.length ? `, ${videoUrls.length} video(s)` : ''}`);
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`  ✗ ${page.title}: ${err.message}`);
      } finally {
        client.release();
      }
    }

    // Remove pages that no longer exist in Confluence
    const gone = [...existing.keys()].filter((id) => !seen.has(id));
    if (gone.length) {
      await pool.query('DELETE FROM pages WHERE id = ANY($1)', [gone]);
      stats.removed += gone.length;
    }
  }

  stats.videos += await ingestManualVideos();
  stats.faqs = await ingestFaqs();

  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\nSync done in ${secs}s:`, stats);
  return stats;
}

/** Load hand-curated tutorials from videos.json (title, url, product, description). */
async function ingestManualVideos() {
  let list;
  try {
    list = JSON.parse(await readFile(new URL('../videos.json', import.meta.url), 'utf8'));
  } catch {
    return 0;
  }
  list = list.filter((v) => v.url && v.title && !v.url.includes('replace-with-real-id'));
  if (!list.length) return 0;

  const texts = list.map((v) => `Product: ${v.product || 'General'} | Video: ${v.title}\n\n${v.description || ''}`);
  const vectors = await embedDocuments(texts);
  const pool = db();
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    await pool.query(
      `INSERT INTO videos (url, title, product, description, source_page_id, embedding)
       VALUES ($1,$2,$3,$4,NULL,$5::vector)
       ON CONFLICT (url) DO UPDATE SET title=$2, product=$3, description=$4, embedding=$5::vector`,
      [v.url, v.title, v.product || null, v.description || null, toVector(vectors[i])],
    );
  }
  console.log(`\n== videos.json -> ${list.length} video(s)`);
  return list.length;
}

/**
 * Load curated answers from faqs.json. Each wording in "questions" is embedded
 * separately so "what is crm" and "explain CRM" both match the same answer.
 * Entries still containing the template text "Replace this text" are skipped.
 */
async function ingestFaqs() {
  let list;
  try {
    list = JSON.parse(await readFile(new URL('../faqs.json', import.meta.url), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('faqs.json is not valid JSON:', err.message);
    return 0;
  }

  const rows = [];
  list.forEach((f, key) => {
    if (!f.answer || f.answer.includes('Replace this text')) return;
    for (const q of f.questions || []) rows.push({ key, q, f });
  });

  const pool = db();
  await pool.query('DELETE FROM faqs');
  if (!rows.length) return 0;

  const vectors = await embedDocuments(rows.map((r) => r.q));
  for (let i = 0; i < rows.length; i++) {
    const { key, q, f } = rows[i];
    await pool.query(
      `INSERT INTO faqs (faq_key, question, answer, product, links, videos, embedding)
       VALUES ($1,$2,$3,$4,$5,$6,$7::vector)`,
      [key, q, f.answer, f.product || null, JSON.stringify(f.links || []), JSON.stringify(f.videos || []), toVector(vectors[i])],
    );
  }
  const used = new Set(rows.map((r) => r.key)).size;
  console.log(`\n== faqs.json -> ${used} FAQ(s), ${rows.length} question wording(s)`);
  return used;
}

// Run directly:
//   npm run ingest                 Confluence + videos.json + faqs.json (changed pages only)
//   npm run ingest -- --full       re-embed every Confluence page
//   npm run ingest -- --faqs-only  just reload faqs.json + videos.json (no Confluence needed)
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const job = process.argv.includes('--faqs-only')
    ? async () => console.log({ videos: await ingestManualVideos(), faqs: await ingestFaqs() })
    : () => runIngest({ full: process.argv.includes('--full') });
  job()
    .catch((err) => { console.error(err); process.exitCode = 1; })
    .finally(closeDb);
}
