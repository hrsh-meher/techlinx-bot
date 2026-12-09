import { config } from './config.js';
import { db, toVector } from './db.js';
import { embedQuery } from './embeddings.js';

/** Embed a question once and reuse the vector for every tier. */
export async function questionVector(question) {
  return toVector(await embedQuery(question));
}

/** Tier 1: best curated FAQ match. */
export async function matchFaq(vec) {
  const { rows } = await db().query(
    `SELECT faq_key, question, answer, product, links, videos,
            1 - (embedding <=> $1::vector) AS score
       FROM faqs
      ORDER BY embedding <=> $1::vector
      LIMIT 1`,
    [vec],
  );
  const hit = rows[0];
  return hit && hit.score >= config.retrieval.faqScore ? hit : null;
}

/** Tier 2: an earlier AI answer to (almost) the same question that nobody down-voted. */
export async function matchCache(vec) {
  const { rows } = await db().query(
    `SELECT id, question, answer, sources, videos,
            1 - (embedding <=> $1::vector) AS score
       FROM qa_log
      WHERE tier = 'ai'
        AND cacheable
        AND helpful IS DISTINCT FROM false
        AND embedding IS NOT NULL
        AND created_at > now() - ($2 || ' days')::interval
      ORDER BY embedding <=> $1::vector
      LIMIT 1`,
    [vec, String(config.retrieval.cacheDays)],
  );
  const hit = rows[0];
  return hit && hit.score >= config.retrieval.cacheScore ? hit : null;
}

/**
 * Tier 3/4: Confluence chunks + tutorial videos most relevant to the question.
 * Videos linked on the matching pages are preferred over loose matches.
 */
export async function retrieve(vec) {
  const { chunkLimit, videoLimit, minChunkScore, minVideoScore } = config.retrieval;
  const pool = db();

  const { rows: chunks } = await pool.query(
    `SELECT c.content, c.page_id, p.title, p.url, p.product,
            1 - (c.embedding <=> $1::vector) AS score
       FROM chunks c JOIN pages p ON p.id = c.page_id
      ORDER BY c.embedding <=> $1::vector
      LIMIT $2`,
    [vec, chunkLimit],
  );
  const goodChunks = chunks.filter((c) => c.score >= minChunkScore);
  const pageIds = [...new Set(goodChunks.map((c) => c.page_id))];

  const { rows: videos } = await pool.query(
    `SELECT url, title, product, source_page_id,
            1 - (embedding <=> $1::vector) AS score,
            (source_page_id = ANY($2::text[])) AS on_matched_page
       FROM videos
      ORDER BY (source_page_id = ANY($2::text[])) DESC NULLS LAST, embedding <=> $1::vector
      LIMIT $3`,
    [vec, pageIds, videoLimit * 3],
  );
  const goodVideos = videos
    .filter((v) => v.on_matched_page || v.score >= minVideoScore)
    .slice(0, videoLimit)
    .map((v) => ({ title: v.title, url: v.url }));

  // Unique source pages, in order of best chunk, with that page's best snippet
  const sources = [];
  for (const c of goodChunks) {
    if (!sources.find((s) => s.pageId === c.page_id)) {
      sources.push({ pageId: c.page_id, title: c.title, url: c.url, product: c.product, snippet: snippetOf(c.content) });
    }
  }

  return { chunks: goodChunks, sources, videos: goodVideos, topScore: chunks[0]?.score ?? 0 };
}

/** Drop the "Product: X | Page: Y" header and trim to a readable preview. */
function snippetOf(content, max = 260) {
  const body = content.replace(/^Product:.*\n+/, '').replace(/\s+/g, ' ').trim();
  if (body.length <= max) return body;
  const cut = body.slice(0, max);
  return cut.slice(0, cut.lastIndexOf(' ')) + '…';
}
