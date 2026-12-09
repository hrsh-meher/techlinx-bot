// Test answers without Slack:
//   npm run ask -- "What is CRM?"
//   npm run ask -- "How do I create a campaign in CRM?"
//   npm run ask -- --ai "What is CRM?"        (force the AI tier)
import { answerQuestion } from './answer.js';
import { closeDb } from './db.js';

const args = process.argv.slice(2);
const forceAi = args.includes('--ai');
const question = args.filter((a) => a !== '--ai').join(' ').trim();

if (!question) {
  console.log('Usage: npm run ask -- "your question"   (add --ai to force AI)');
  process.exit(1);
}

try {
  const r = await answerQuestion(question, { forceAi });
  console.log(`\nTier: ${r.tier.toUpperCase()}${r.tier === 'ai' ? `  (tokens in/out: ${r.usage?.input_tokens}/${r.usage?.output_tokens})` : '  (0 AI tokens)'}`);
  console.log(`Best match score: ${Number(r.score || 0).toFixed(3)}  (tune thresholds in .env if answers are too loose/strict)\n`);

  if (!r.found) console.log('(Nothing relevant found in Confluence)');
  else if (r.tier === 'search') r.sources.forEach((s) => console.log(`• ${s.title} — ${s.url}\n  ${s.snippet}\n`));
  else {
    console.log(r.text);
    if (r.sources.length) {
      console.log('\nSources:');
      r.sources.forEach((s, i) => console.log(`  [${i + 1}] ${s.title} — ${s.url}`));
    }
  }
  if (r.videos.length) {
    console.log('\nVideos:');
    r.videos.forEach((v) => console.log(`  ▶ ${v.title} — ${v.url}`));
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await closeDb();
}
