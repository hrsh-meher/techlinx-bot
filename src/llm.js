// One function for the AI step, whichever provider is configured.
//   LLM_PROVIDER=gemini     Google Gemini API (free tier, key from aistudio.google.com)
//   LLM_PROVIDER=anthropic  Claude API
import { config } from './config.js';

/**
 * @param {{ system: string, user: string, maxTokens?: number, json?: boolean }} args
 * @returns {Promise<{ text: string, usage: { input_tokens: number, output_tokens: number }, model: string }>}
 */
export async function generate({ system, user, maxTokens = 1200, json = false }) {
  return config.llm.provider === 'anthropic'
    ? generateAnthropic({ system, user, maxTokens })
    : generateGeminiWithFallback({ system, user, maxTokens, json });
}

/* ----------------------------- Gemini ----------------------------- */

const BUSY = new Set([429, 500, 503, 504]);
const noThinkingModels = new Set(); // models that rejected thinkingConfig

/** Try the main model, then each fallback, so one overloaded model doesn't break answers. */
async function generateGeminiWithFallback(args) {
  const models = config.llm.geminiModels;
  let lastError;

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = await callGemini(model, args);
        if (model !== models[0]) console.log(`Gemini answered with fallback model ${model}`);
        return result;
      } catch (err) {
        lastError = err;
        if (err.status === 404) {
          console.warn(`Gemini model ${model} not available for this key, skipping.`);
          break; // next model
        }
        if (!BUSY.has(err.status)) throw err; // real error (bad key, bad request): stop
        if (attempt === 1) {
          console.warn(`Gemini ${model} busy (${err.status}), retrying once in 3s...`);
          await new Promise((r) => setTimeout(r, 3000));
        } else {
          console.warn(`Gemini ${model} still busy, trying next model...`);
        }
      }
    }
  }

  const err = new Error(`All Gemini models busy or unavailable (${models.join(', ')}). Last error: ${lastError?.message}`);
  err.code = 'AI_UNAVAILABLE';
  throw err;
}

async function callGemini(model, { system, user, maxTokens, json = false }) {
  // Thinking models spend output tokens on hidden reasoning, so allow a big budget
  const outputBudget = Math.max(maxTokens * 6, 8192);
  // Keep reasoning short: Gemini 3.x uses thinkingLevel, 2.5 uses thinkingBudget
  const thinkingConfig = noThinkingModels.has(model)
    ? undefined
    : /gemini-2\.5/.test(model)
      ? { thinkingBudget: /pro/.test(model) ? 128 : 0 }
      : /gemini-3/.test(model)
        ? { thinkingLevel: 'low' }
        : undefined;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.llm.geminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          maxOutputTokens: outputBudget,
          temperature: 0.2,
          ...(thinkingConfig ? { thinkingConfig } : {}),
          ...(json ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    },
  );

  if (!res.ok) {
    const body = await res.text();
    // Model doesn't accept thinkingConfig: remember and retry without it
    if (res.status === 400 && thinkingConfig && /thinking/i.test(body)) {
      noThinkingModels.add(model);
      return callGemini(model, { system, user, maxTokens, json });
    }
    const err = new Error(`Gemini ${model} failed (${res.status}): ${body.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const candidate = data.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();

  if (candidate?.finishReason === 'MAX_TOKENS') {
    console.warn(`Gemini ${model} hit the token limit; answer may be cut off.`);
  }
  if (!text) {
    const err = new Error(`Gemini ${model} returned no text (${candidate?.finishReason || data.promptFeedback?.blockReason || 'empty'}).`);
    err.status = 503; // treat as busy so the next model is tried
    throw err;
  }

  return {
    text,
    model,
    usage: {
      input_tokens: data.usageMetadata?.promptTokenCount ?? 0,
      output_tokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}

/* ----------------------------- Claude ----------------------------- */

let anthropicClient;
async function generateAnthropic({ system, user, maxTokens }) {
  if (!anthropicClient) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    anthropicClient = new Anthropic({ apiKey: config.llm.anthropicKey });
  }
  try {
    const response = await anthropicClient.messages.create({
      model: config.llm.claudeModel,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
    });
    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    return { text, usage: response.usage, model: config.llm.claudeModel };
  } catch (err) {
    if ([429, 500, 503, 529].includes(err.status)) err.code = 'AI_UNAVAILABLE';
    throw err;
  }
}
