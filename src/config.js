import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value || value.includes('...')) {
    throw new Error(`Missing env var ${name}. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

// Embeddings: "local" = free open-source model on this machine, "voyage" = Voyage AI API
const PROVIDER = optional('EMBEDDINGS_PROVIDER', 'local').toLowerCase();

const PROVIDERS = {
  local: {
    dim: 384,
    // bge similarity scores run higher than Voyage's, so thresholds are higher
    thresholds: { chunk: 0.6, video: 0.65, faq: 0.85, cache: 0.93 },
  },
  voyage: {
    dim: 1024,
    thresholds: { chunk: 0.25, video: 0.35, faq: 0.8, cache: 0.9 },
  },
};

if (!PROVIDERS[PROVIDER]) {
  throw new Error(`EMBEDDINGS_PROVIDER must be "local" or "voyage" (got "${PROVIDER}")`);
}
const P = PROVIDERS[PROVIDER];

// Lazy getters so scripts only fail on the vars they actually use.
export const config = {
  get databaseUrl() { return required('DATABASE_URL'); },

  slack: {
    get appToken() { return required('SLACK_APP_TOKEN'); },
    get botToken() { return required('SLACK_BOT_TOKEN'); },
    get signingSecret() { return required('SLACK_SIGNING_SECRET'); },
    get fallbackChannel() { return optional('FALLBACK_CHANNEL', '#phenom-help'); },
  },

  confluence: {
    get baseUrl() { return required('CONFLUENCE_BASE_URL').replace(/\/+$/, ''); },
    get email() { return required('CONFLUENCE_EMAIL'); },
    get apiToken() { return required('CONFLUENCE_API_TOKEN'); },
    // "CRM:CRM,CMS:CMS,IX" -> [{ key: 'CRM', label: 'CRM' }, ...]
    get spaces() {
      return required('CONFLUENCE_SPACES')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [key, label] = s.split(':').map((p) => p.trim());
          return { key, label: label || key };
        });
    },
  },

  ai: {
    // auto   = AI only for how-to / troubleshooting questions (default)
    // never  = no AI at all, FAQ + search results only (zero AI tokens)
    // always = AI for everything not covered by FAQ / cache
    get mode() { return optional('AI_MODE', 'auto').toLowerCase(); },
  },

  // Which AI writes step-by-step answers
  llm: {
    get provider() { return optional('LLM_PROVIDER', 'gemini').toLowerCase(); },
    get geminiKey() { return required('GEMINI_API_KEY'); },
    get geminiModel() { return optional('GEMINI_MODEL', 'gemini-3.5-flash'); },
    // Tried in order when the main model is busy (503) or rate-limited (429)
    get geminiModels() {
      const fallbacks = optional('GEMINI_FALLBACK_MODELS', 'gemini-2.5-flash,gemini-3.1-flash-lite,gemini-flash-latest')
        .split(',').map((m) => m.trim()).filter(Boolean);
      return [...new Set([this.geminiModel, ...fallbacks])];
    },
    get anthropicKey() { return required('ANTHROPIC_API_KEY'); },
    get claudeModel() { return optional('CLAUDE_MODEL', 'claude-sonnet-5-5'); },
  },

  embeddings: {
    provider: PROVIDER,
    get localModel() { return optional('LOCAL_EMBED_MODEL', 'Xenova/bge-small-en-v1.5'); },
    get voyageKey() { return required('VOYAGE_API_KEY'); },
    get voyageModel() { return optional('VOYAGE_MODEL', 'voyage-3.5'); },
  },

  get syncCron() { return optional('SYNC_CRON', ''); },

  // Retrieval + tier thresholds (cosine similarity 0..1). Override in .env to tune.
  retrieval: {
    chunkLimit: 6,
    videoLimit: 2,
    minChunkScore: Number(optional('MIN_CHUNK_SCORE', P.thresholds.chunk)),
    minVideoScore: Number(optional('MIN_VIDEO_SCORE', P.thresholds.video)),
    faqScore: Number(optional('FAQ_MATCH_SCORE', P.thresholds.faq)),
    cacheScore: Number(optional('CACHE_MATCH_SCORE', P.thresholds.cache)),
    cacheDays: Number(optional('CACHE_DAYS', '30')),
    searchResults: 3, // pages shown in a no-AI answer
  },
};

export const EMBEDDING_DIM = P.dim;
