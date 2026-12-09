import { config, EMBEDDING_DIM } from './config.js';

/* ------------------------------------------------------------------ */
/*  Local (free): open-source bge-small model running on this machine  */
/* ------------------------------------------------------------------ */

// bge models expect this prefix on search queries (not on documents)
const BGE_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
const LOCAL_BATCH = 16;

let extractorPromise;
function localExtractor() {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline } = await import('@huggingface/transformers');
      console.log(`Loading local embedding model ${config.embeddings.localModel} (first run downloads ~35 MB)...`);
      return pipeline('feature-extraction', config.embeddings.localModel, { dtype: 'q8' });
    })();
  }
  return extractorPromise;
}

async function embedLocal(texts) {
  const extractor = await localExtractor();
  const out = [];
  for (let i = 0; i < texts.length; i += LOCAL_BATCH) {
    const batch = texts.slice(i, i + LOCAL_BATCH);
    const tensor = await extractor(batch, { pooling: 'cls', normalize: true });
    out.push(...tensor.tolist());
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Voyage AI (paid / free trial with card): higher quality            */
/* ------------------------------------------------------------------ */

const VOYAGE_BATCH = 64;

async function callVoyage(inputs, inputType, attempt = 1) {
  const res = await fetch('https://api.voyageai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.embeddings.voyageKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      input: inputs,
      model: config.embeddings.voyageModel,
      input_type: inputType,
      output_dimension: EMBEDDING_DIM,
    }),
  });

  if (res.status === 429 && attempt <= 6) {
    const wait = 10000 * attempt;
    console.warn(`Voyage rate limit, retrying in ${wait / 1000}s...`);
    await new Promise((r) => setTimeout(r, wait));
    return callVoyage(inputs, inputType, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`Voyage embeddings failed (${res.status}): ${await res.text()}`);
  }
  const json = await res.json();
  return json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

async function embedVoyage(texts, inputType) {
  const out = [];
  for (let i = 0; i < texts.length; i += VOYAGE_BATCH) {
    out.push(...(await callVoyage(texts.slice(i, i + VOYAGE_BATCH), inputType)));
  }
  return out;
}

/* ------------------------------------------------------------------ */

/** Embed many document texts (for storage). */
export async function embedDocuments(texts) {
  if (!texts.length) return [];
  return config.embeddings.provider === 'voyage' ? embedVoyage(texts, 'document') : embedLocal(texts);
}

/** Embed one user question (for search). */
export async function embedQuery(text) {
  const [vec] =
    config.embeddings.provider === 'voyage'
      ? await embedVoyage([text], 'query')
      : await embedLocal([BGE_QUERY_PREFIX + text]);
  return vec;
}
