CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS pages (
  id          TEXT PRIMARY KEY,           -- Confluence page id
  space_key   TEXT NOT NULL,
  product     TEXT NOT NULL,              -- CRM / CMS / IX label
  title       TEXT NOT NULL,
  url         TEXT NOT NULL,
  version     INT  NOT NULL,
  synced_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chunks (
  id          BIGSERIAL PRIMARY KEY,
  page_id     TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  chunk_index INT  NOT NULL,
  content     TEXT NOT NULL,
  embedding   vector({{DIM}}) NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_page_idx ON chunks(page_id);
CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS videos (
  id              BIGSERIAL PRIMARY KEY,
  url             TEXT UNIQUE NOT NULL,
  title           TEXT NOT NULL,
  product         TEXT,
  description     TEXT,
  source_page_id  TEXT REFERENCES pages(id) ON DELETE CASCADE,  -- null = from videos.json
  embedding       vector({{DIM}}) NOT NULL
);
CREATE INDEX IF NOT EXISTS videos_embedding_idx ON videos USING hnsw (embedding vector_cosine_ops);

-- Curated answers from faqs.json (one row per question wording). Answered with zero AI tokens.
CREATE TABLE IF NOT EXISTS faqs (
  id          BIGSERIAL PRIMARY KEY,
  faq_key     INT  NOT NULL,              -- index of the entry in faqs.json
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  product     TEXT,
  links       JSONB NOT NULL DEFAULT '[]',
  videos      JSONB NOT NULL DEFAULT '[]',
  embedding   vector({{DIM}}) NOT NULL
);
CREATE INDEX IF NOT EXISTS faqs_embedding_idx ON faqs USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS qa_log (
  id          BIGSERIAL PRIMARY KEY,
  slack_user  TEXT,
  channel     TEXT,
  question    TEXT NOT NULL,
  answer      TEXT,
  page_ids    TEXT[],
  helpful     BOOLEAN,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Tiered answering columns (safe to re-run on an existing DB)
ALTER TABLE qa_log ADD COLUMN IF NOT EXISTS tier       TEXT;           -- faq | cache | search | ai | none
ALTER TABLE qa_log ADD COLUMN IF NOT EXISTS embedding  vector({{DIM}});
ALTER TABLE qa_log ADD COLUMN IF NOT EXISTS sources    JSONB;
ALTER TABLE qa_log ADD COLUMN IF NOT EXISTS videos     JSONB;
ALTER TABLE qa_log ADD COLUMN IF NOT EXISTS cache_of   BIGINT;         -- original AI answer this reused
ALTER TABLE qa_log ADD COLUMN IF NOT EXISTS cacheable  BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS qa_log_embedding_idx ON qa_log USING hnsw (embedding vector_cosine_ops);

-- Remembers which embedding size the tables were built for
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
