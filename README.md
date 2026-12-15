# Techlinx — Slack knowledge bot

Answers Phenom **CRM / CMS / IX** questions in Slack with numbered steps from Confluence, source links and video tutorials.

```
Slack (DM / @mention) → Bolt app → pgvector search (Confluence chunks + videos) → Claude → Slack reply
                                         ↑
                    nightly sync: Confluence spaces + videos.json → chunk → Voyage embeddings
```

## 1. Prerequisites
- Node 20+
- Postgres with pgvector: **Docker Desktop** (`docker compose up -d`) **or** a free **Neon** / **Supabase** project (pgvector is built in)
- Keys: Gemini API (free tier, aistudio.google.com) or Anthropic, Confluence API token (account with read access to the spaces)
- Embeddings: **free local model by default** (no key). Optional: Voyage AI for better search quality

## 2. Create the Slack app (5 min)
1. api.slack.com/apps → **Create New App** → **From a manifest** → pick the workspace → paste `slack-manifest.yml`.
2. **Basic Information → App-Level Tokens** → generate one with scope `connections:write` → `SLACK_APP_TOKEN`.
3. **Install App** to the workspace → copy **Bot User OAuth Token** → `SLACK_BOT_TOKEN`.
4. **Basic Information → Signing Secret** → `SLACK_SIGNING_SECRET`.

Installed once = every workspace member can DM **Techlinx** or `@Techlinx` in any channel it's invited to. Nobody needs to connect their own account.

## 3. Run
```
copy .env.example .env      # fill in values
npm install
npm run db:init             # create tables
npm run ingest              # pull Confluence spaces (add -- --full to re-embed all)
npm run ask -- "What is CRM?"                                  # test without Slack (shows the tier used)
npm run ask -- "How do I create an email campaign in CRM?"
npm start                   # bot goes live
```

## How answers are chosen (cheapest first)
Every question is embedded first (free with the local model). Claude tokens are only spent at tier 4.

| Tier | When | AI tokens |
|---|---|---|
| 1. FAQ | Question matches an entry in `faqs.json` ("what is CRM") | 0 |
| 2. Cache | Someone asked nearly the same thing before and nobody 👎'd it | 0 |
| 3. Search | Lookups ("where can I find…", "what is…") → top Confluence pages + snippet + videos | 0 |
| 4. AI | How-to / troubleshooting ("how do I…", "steps", "error") → Claude writes steps | yes |

- Non-AI answers show a **✨ Explain step-by-step** button, so AI runs only when someone asks for it.
- AI answers are cached for 30 days and reused for the same question. A 👎 or a change to the source Confluence page stops the reuse.
- `AI_MODE` in `.env`: `auto` (default), `never` (zero Claude tokens), `always`.
- Add your team's most-asked questions to `faqs.json`, then run `npm run faqs`. Entries still containing "Replace this text" are skipped.

## Embeddings: local (free) vs Voyage
- `EMBEDDINGS_PROVIDER=local` (default): open-source `bge-small-en-v1.5` runs on the bot's machine. No key, no limits. First run downloads ~35 MB.
- `EMBEDDINGS_PROVIDER=voyage`: better search quality. Needs `VOYAGE_API_KEY` and a card on the Voyage account (200M free tokens, then pay-as-you-go).
- Switching? Vectors aren't compatible between the two, so rebuild:
  ```
  npm run db:reset
  npm run faqs
  npm run ingest
  ```
- `npm run ask` prints the best match score. If FAQs aren't matching, lower `FAQ_MATCH_SCORE`; if unrelated pages show up, raise `MIN_CHUNK_SCORE`.

## FAQ sheet (easiest way to add answers)
Team editing: upload the sheet to Google Drive, File → Save as Google Sheets, Share → "Anyone with the link" → Viewer (editors added by name), and put its link in `FAQ_SHEET_URL` in `.env`. `npm run faqs:sheet` then reads it straight from Google.

1. Or edit `Techlinx-Bot FAQ.xlsx` in the project folder: one question per row, short answer, step-by-step guide, Drive / Confluence / video links.
2. Run `npm run faqs:sheet`. It rebuilds `faqs.json` and loads it into the bot (no restart needed).
Rows with no answer yet are skipped.

**Auto-fill the sheet from Confluence:** `npm run faqs:generate -- --limit 10` writes 1-3 Q&As per imported page (Status = Review, with the Confluence link). Close the sheet in Excel first. Re-run without `--limit` to do every page; pages already in the sheet are skipped.

## Videos
- Loom / YouTube / Vimeo / SharePoint / Stream links **inside Confluence pages** are picked up automatically and linked to that page's answers.
- Extra tutorials: add them to `videos.json` and re-run `npm run ingest`.

## Useful queries
```sql
-- questions with no good answer (fill these Confluence gaps)
SELECT question, created_at FROM qa_log WHERE tier = 'none' OR helpful = false ORDER BY created_at DESC;

-- most-asked questions (candidates for faqs.json)
SELECT lower(question) q, count(*) FROM qa_log GROUP BY 1 ORDER BY 2 DESC LIMIT 30;

-- how many answers used AI vs free tiers
SELECT tier, count(*) FROM qa_log GROUP BY tier;
```

## Deploy
Socket Mode means no public URL is needed. Any always-on Node host works (Render background worker, Railway, Azure App Service, a VM). Set the same env vars there.
