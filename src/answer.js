import { config } from './config.js';
import { db } from './db.js';
import { generate } from './llm.js';
import { questionVector, matchFaq, matchCache, retrieve } from './retrieve.js';

const SYSTEM_PROMPT = `You are "Techlinx", an internal assistant for the Techlinx team, who implement and administer the Phenom HR tech platform (CRM, CMS, IX / Intelligent Experience and related modules).

Rules:
- Answer ONLY from the Confluence excerpts provided. Do not invent menu names, settings or steps.
- If the excerpts don't cover the question, say so in one sentence and stop. Do not guess.
- For "how do I" questions give a short one-line intro, then numbered steps (1. 2. 3.), one action per step, with exact UI labels in *bold*.
- Add a short "Notes" line only for real gotchas, permissions or prerequisites mentioned in the excerpts.
- Cite sources inline as [1], [2] matching the excerpt numbers.
- Write for Slack: *bold* with single asterisks, no # headings, no tables. Keep it under ~250 words.`;

// Questions that need steps or reasoning -> worth spending AI tokens on.
const HOW_TO_RE =
  /\b(how\s+(do|can|to|should|would)|steps?|step[-\s]by[-\s]step|walk ?me|configure|configuration|set ?up|setup|create|enable|disable|add|edit|update|change|delete|remove|map|integrate|troubleshoot|fix|error|issue|failing|not working|broken|why)\b/i;

export function needsAi(question) {
  return HOW_TO_RE.test(question);
}

/**
 * Tiered answering — cheapest first:
 *   1. faq     curated faqs.json answer             (0 AI tokens)
 *   2. cache   earlier AI answer to same question   (0 AI tokens)
 *   3. search  top Confluence pages + videos        (0 AI tokens)  for "what is / where is" lookups
 *   4. ai      Gemini/Claude writes steps           (tokens)       for how-to / troubleshooting
 * Only a tiny embedding call (Voyage) is made for every question.
 *
 * @param {string} question
 * @param {{ forceAi?: boolean }} opts  forceAi = user clicked "Explain step-by-step"
 */
export async function answerQuestion(question, { forceAi = false } = {}) {
  const vec = await questionVector(question);
  const base = { vec, cacheOf: null };

  if (!forceAi) {
    const faq = await matchFaq(vec);
    if (faq) {
      return {
        ...base,
        tier: 'faq',
        score: faq.score,
        found: true,
        text: faq.answer,
        sources: (faq.links || []).map((l) => ({ title: l.title, url: l.url })),
        videos: faq.videos || [],
      };
    }

    const cached = await matchCache(vec);
    if (cached) {
      return {
        ...base,
        tier: 'cache',
        score: cached.score,
        found: true,
        cacheOf: cached.id,
        text: cached.answer,
        sources: cached.sources || [],
        videos: cached.videos || [],
      };
    }
  }

  const { chunks, sources, videos, topScore } = await retrieve(vec);
  base.score = topScore;
  if (!chunks.length) {
    return { ...base, tier: 'none', found: false, text: null, sources: [], videos };
  }

  const mode = config.ai.mode;
  const useAi = forceAi || mode === 'always' || (mode === 'auto' && needsAi(question));

  if (!useAi) {
    return {
      ...base,
      tier: 'search',
      found: true,
      text: null,
      sources: sources.slice(0, config.retrieval.searchResults),
      videos,
    };
  }

  // Tier 4: AI
  const sourceIndex = new Map(sources.map((s, i) => [s.pageId, i + 1]));
  const context = chunks
    .map((c) => `[${sourceIndex.get(c.page_id)}] ${c.title} (${c.product})\n${c.content}`)
    .join('\n\n---\n\n');

  let text, usage;
  try {
    ({ text, usage } = await generate({
      system: SYSTEM_PROMPT,
      user: `Confluence excerpts:\n\n${context}\n\n---\n\nQuestion: ${question}`,
    }));
  } catch (err) {
    if (err.code !== 'AI_UNAVAILABLE') throw err;
    // AI is overloaded: still help with the matching Confluence pages
    console.warn(err.message);
    return {
      ...base,
      tier: 'search',
      aiBusy: true,
      found: true,
      text: null,
      sources: sources.slice(0, config.retrieval.searchResults),
      videos,
    };
  }

  return {
    ...base,
    tier: 'ai',
    found: true,
    text,
    sources: sources.map(({ pageId, title, url, product }) => ({ pageId, title, url, product })),
    videos,
    usage,
  };
}

/** Save an answer; returns its qa_log id (used by feedback + "Explain" buttons). */
export async function logAnswer({ user, channel, question, result }) {
  const { rows } = await db().query(
    `INSERT INTO qa_log (slack_user, channel, question, answer, page_ids, tier, embedding, sources, videos, cache_of)
     VALUES ($1,$2,$3,$4,$5,$6,$7::vector,$8,$9,$10) RETURNING id`,
    [
      user,
      channel,
      question,
      result.text,
      (result.sources || []).map((s) => s.pageId).filter(Boolean),
      result.tier,
      result.vec,
      JSON.stringify(result.sources || []),
      JSON.stringify(result.videos || []),
      result.cacheOf,
    ],
  );
  return rows[0].id;
}

/** 👍/👎 — a 👎 on a reused answer also stops the original being reused. */
export async function recordFeedback(qaId, helpful) {
  const { rows } = await db().query(
    'UPDATE qa_log SET helpful = $1 WHERE id = $2 RETURNING cache_of',
    [helpful, qaId],
  );
  const origin = rows[0]?.cache_of;
  if (origin && !helpful) {
    await db().query('UPDATE qa_log SET cacheable = false WHERE id = $1', [origin]);
  }
}

export async function getLoggedQuestion(qaId) {
  const { rows } = await db().query('SELECT question FROM qa_log WHERE id = $1', [qaId]);
  return rows[0]?.question || null;
}
