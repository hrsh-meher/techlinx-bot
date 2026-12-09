// One function for the AI step, whichever provider is configured.
//   LLM_PROVIDER=gemini     Google Gemini API (free tier, key from aistudio.google.com)
//   LLM_PROVIDER=anthropic  Claude API
import { config } from './config.js';

/**
 * @param {{ system: string, user: string, maxTokens?: number }} args
 * @returns {Promise<{ text: string, usage: { input_tokens: number, output_tokens: number } }>}
 */
export async function generate({ system, user, maxTokens = 1200 }) {
  // Gemini "thinking" models spend output tokens on hidden reasoning first,
  // so give Gemini a much larger budget than the visible answer needs.
  return config.llm.provider === 'anthropic'
    ? generateAnthropic({ system, user, maxTokens })
    : generateGemini({ system, user, maxTokens });
}

const useNoThinking = new Set();

async function generateGemini({ system, user, maxTokens }, attempt = 1) {
  const model = config.llm.geminiModel;
  const outputBudget = Math.max(maxTokens * 6, 8192);
  // Keep reasoning short: Gemini 3.x uses thinkingLevel, 2.5 uses thinkingBudget
  const thinkingConfig = /gemini-2\.5/.test(model)
    ? { thinkingBudget: /pro/.test(model) ? 128 : 0 }
    : /gemini-3/.test(model)
      ? { thinkingLevel: 'low' }
      : undefined;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.llm.geminiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: {
        maxOutputTokens: outputBudget,
        temperature: 0.2,
        ...(thinkingConfig && !useNoThinking.has(model) ? { thinkingConfig } : {}),
      },
    }),
  });

  // Free tier has per-minute limits: wait and retry a few times
  if ((res.status === 429 || res.status === 503) && attempt <= 3) {
    const wait = 5000 * attempt;
    console.warn(`Gemini busy/rate-limited (${res.status}), retrying in ${wait / 1000}s...`);
    await new Promise((r) => setTimeout(r, wait));
    return generateGemini({ system, user, maxTokens }, attempt + 1);
  }
  // Some models reject thinkingConfig: remember that and retry without it
  if (res.status === 400 && thinkingConfig && !useNoThinking.has(model)) {
    const body = await res.text();
    if (/thinking/i.test(body)) {
      useNoThinking.add(model);
      return generateGemini({ system, user, maxTokens }, attempt);
    }
    throw new Error(`Gemini failed (400): ${body.slice(0, 400)}`);
  }
  if (res.status === 404) {
    throw new Error(`Gemini model "${model}" not found for this key. Run "npm run gemini:models" and set GEMINI_MODEL in .env to one listed.`);
  }
  if (!res.ok) {
    throw new Error(`Gemini failed (${res.status}): ${(await res.text()).slice(0, 400)}`);
  }

  const json = await res.json();
  const candidate = json.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();

  if (candidate?.finishReason === 'MAX_TOKENS') {
    console.warn('Gemini answer hit the token limit and may be cut off.');
  }

  if (!text) {
    const reason = candidate?.finishReason || json.promptFeedback?.blockReason || 'empty response';
    throw new Error(`Gemini returned no text (${reason}).`);
  }

  return {
    text,
    usage: {
      input_tokens: json.usageMetadata?.promptTokenCount ?? 0,
      output_tokens: json.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}

let anthropicClient;
async function generateAnthropic({ system, user, maxTokens }) {
  if (!anthropicClient) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    anthropicClient = new Anthropic({ apiKey: config.llm.anthropicKey });
  }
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
  return { text, usage: response.usage };
}
