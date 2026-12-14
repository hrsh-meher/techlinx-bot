import { config } from './config.js';

/** Convert common Markdown into Slack mrkdwn. */
export function toMrkdwn(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '*$1*')                      // **bold** -> *bold*
    .replace(/__(.+?)__/g, '*$1*')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<$2|$1>') // [t](url) -> <url|t>
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*');                 // headings -> bold line
}

/** Slack section blocks are capped at 3000 chars; split on line breaks. */
function splitSections(text, max = 2900) {
  const parts = [];
  let current = '';
  for (const line of text.split('\n')) {
    if ((current + '\n' + line).length > max) {
      parts.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function escapeLabel(s) {
  return String(s).replace(/[<>|]/g, ' ');
}

function section(text) {
  return { type: 'section', text: { type: 'mrkdwn', text } };
}

const TIER_LABEL = {
  faq: ':bookmark: From the team FAQ',
  cache: ':recycle: Answered before',
  search: ':mag: From Confluence search',
  ai: ':sparkles: AI summary of Confluence',
};

export function answerBlocks(result, qaId) {
  const { tier, text, sources, videos, found } = result;
  const blocks = [];

  if (!found) {
    blocks.push(section(`I couldn't find this in our Confluence yet. Try rephrasing, or ask in ${config.slack.fallbackChannel}.`));
  } else if (tier === 'search') {
    blocks.push(section(
      result.aiBusy
        ? ":hourglass: The AI is busy right now, so here are the matching Confluence pages. Tap *✨ Explain step-by-step* again in a minute for numbered steps."
        : "Here's what I found in Confluence:",
    ));
    for (const s of sources) {
      const product = s.product ? `  _(${escapeLabel(s.product)})_` : '';
      blocks.push(section(`*<${s.url}|${escapeLabel(s.title)}>*${product}\n> ${escapeLabel(s.snippet || '')}`));
    }
  } else {
    for (const part of splitSections(toMrkdwn(text))) blocks.push(section(part));

    if (sources.length) {
      blocks.push({
        type: 'context',
        elements: [{
          type: 'mrkdwn',
          text: ':page_facing_up: *Sources:* ' +
            sources.map((s, i) => `[${i + 1}] <${s.url}|${escapeLabel(s.title)}>`).join('  ·  '),
        }],
      });
    }
  }

  videos.forEach((v, i) => {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `:arrow_forward: *Video tutorial:* ${escapeLabel(v.title)}` },
      accessory: {
        type: 'button',
        text: { type: 'plain_text', text: 'Watch', emoji: true },
        url: v.url,
        action_id: `watch_video_${i}`,
      },
    });
  });

  if (found && TIER_LABEL[tier]) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: TIER_LABEL[tier] }] });
  }

  if (qaId) {
    const buttons = [];
    // Non-AI answers get an opt-in button, so tokens are only spent when someone asks.
    if (found && tier !== 'ai' && config.ai.mode !== 'never') {
      buttons.push({
        type: 'button',
        text: { type: 'plain_text', text: '✨ Explain step-by-step', emoji: true },
        action_id: 'ask_ai',
        value: String(qaId),
      });
    }
    buttons.push(
      { type: 'button', text: { type: 'plain_text', text: '👍 Helpful', emoji: true }, action_id: 'feedback_up', value: String(qaId) },
      { type: 'button', text: { type: 'plain_text', text: '👎 Not helpful', emoji: true }, action_id: 'feedback_down', value: String(qaId) },
    );
    blocks.push({ type: 'divider' }, { type: 'actions', elements: buttons });
  }

  return blocks;
}

/** Plain-text fallback for notifications. */
export function fallbackText({ tier, text, sources, found }) {
  if (!found) return "I couldn't find this in our Confluence yet.";
  if (tier === 'search') return `Found ${sources.length} Confluence page(s): ${sources.map((s) => s.title).join(', ')}`;
  return text.slice(0, 300);
}
