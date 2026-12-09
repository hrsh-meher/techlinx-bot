// npm run gemini:models  -> lists the Gemini models your key can use for text answers
import { config } from './config.js';

try {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
    headers: { 'x-goog-api-key': config.llm.geminiKey },
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const models = (json.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => m.name.replace('models/', ''))
    .filter((n) => n.includes('flash') || n.includes('pro'));
  console.log('Models usable as GEMINI_MODEL:\n');
  models.forEach((m) => console.log('  ' + m));
  console.log(`\nCurrently set: GEMINI_MODEL=${config.llm.geminiModel}`);
} catch (err) {
  console.error('Could not list models:', err.message);
  process.exitCode = 1;
}
