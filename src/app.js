import bolt from '@slack/bolt';
import cron from 'node-cron';
import { config } from './config.js';
import { answerQuestion, logAnswer, recordFeedback, getLoggedQuestion } from './answer.js';
import { answerBlocks, fallbackText } from './slackFormat.js';
import { runIngest } from './ingest.js';

const { App, LogLevel } = bolt;

const app = new App({
  token: config.slack.botToken,
  appToken: config.slack.appToken,
  signingSecret: config.slack.signingSecret,
  socketMode: true,
  logLevel: LogLevel.INFO,
});

// Greetings / thanks / "help" get a friendly reply instead of a Confluence search
const SMALL_TALK_RE =
  /^(hi+|hello+|hey+|hai|hlo|yo|good\s+(morning|afternoon|evening)|gm|thanks?|thank\s*you|thx|ty|ok(ay)?|cool|great|help|\?+|test(ing)?)[\s!.,?]*$/i;

const INTRO_TEXT =
  "Hi! 👋 I'm *Techlinx-Bot*. Ask me anything about Phenom *CRM*, *CMS* or *IX* and I'll answer from our Confluence, with tutorial videos where we have them.\n\n" +
  'Try:\n• _What is CRM?_\n• _Where can I find widgets in CMS?_\n• _How do I enable the NPS widget?_';

async function handleQuestion({ question, user, channel, threadTs, client, logger, forceAi = false }) {
  question = question.trim();
  if (!question || (!forceAi && SMALL_TALK_RE.test(question))) {
    const isThanks = /^(thanks?|thank\s*you|thx|ty)/i.test(question);
    await client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: isThanks ? 'Happy to help! 🙌' : INTRO_TEXT,
    });
    return;
  }

  // Very short inputs rarely make a good search
  if (!forceAi && question.split(/\s+/).length < 2 && question.length < 4) {
    await client.chat.postMessage({ channel, thread_ts: threadTs, text: INTRO_TEXT });
    return;
  }

  const thinking = await client.chat.postMessage({
    channel,
    thread_ts: threadTs,
    text: forceAi ? ':sparkles: Writing step-by-step answer...' : ':mag: Looking that up...',
  });

  try {
    const result = await answerQuestion(question, { forceAi });
    const qaId = await logAnswer({ user, channel, question, result });
    logger.info(`Q#${qaId} [${result.tier}] ${question}`);

    await client.chat.update({
      channel,
      ts: thinking.ts,
      text: fallbackText(result),
      blocks: answerBlocks(result, qaId),
    });
  } catch (err) {
    logger.error(err);
    await client.chat.update({
      channel,
      ts: thinking.ts,
      text: `:warning: Something went wrong while answering. Please try again, or ask in ${config.slack.fallbackChannel}.`,
    });
  }
}

// @Techlinx in any channel it's been added to
app.event('app_mention', async ({ event, client, logger }) => {
  await handleQuestion({
    question: event.text.replace(/<@[A-Z0-9]+>/g, ''),
    user: event.user,
    channel: event.channel,
    threadTs: event.thread_ts || event.ts,
    client,
    logger,
  });
});

// Direct messages to the bot
app.message(async ({ message, client, logger }) => {
  if (message.channel_type !== 'im' || message.subtype || message.bot_id) return;
  await handleQuestion({
    question: message.text || '',
    user: message.user,
    channel: message.channel,
    threadTs: message.thread_ts || message.ts,
    client,
    logger,
  });
});

// "✨ Explain step-by-step" on a FAQ / search / cached answer -> run the AI tier
app.action('ask_ai', async ({ ack, body, action, client, logger }) => {
  await ack();
  const question = await getLoggedQuestion(Number(action.value));
  if (!question) return;
  await handleQuestion({
    question,
    user: body.user.id,
    channel: body.channel.id,
    threadTs: body.message.thread_ts || body.message.ts,
    client,
    logger,
    forceAi: true,
  });
});

// Feedback buttons
async function onFeedback({ ack, body, action, client, helpful }) {
  await ack();
  await recordFeedback(Number(action.value), helpful);
  await client.chat.postEphemeral({
    channel: body.channel.id,
    user: body.user.id,
    thread_ts: body.message.thread_ts || body.message.ts,
    text: helpful ? 'Thanks for the feedback! 🙌' : `Thanks, noted. For more help, try ${config.slack.fallbackChannel}.`,
  });
}
app.action('feedback_up', (args) => onFeedback({ ...args, helpful: true }));
app.action('feedback_down', (args) => onFeedback({ ...args, helpful: false }));

// "Watch" link buttons still send an action; acknowledge them
app.action(/^watch_video_/, async ({ ack }) => ack());

// Nightly Confluence + FAQ sync
if (config.syncCron) {
  cron.schedule(
    config.syncCron,
    async () => {
      console.log('Scheduled sync starting...');
      try { await runIngest(); } catch (err) { console.error('Scheduled sync failed:', err); }
    },
    { timezone: 'Asia/Kolkata' },
  );
}

await app.start();
console.log(`⚡ Techlinx is running (Socket Mode, AI_MODE=${config.ai.mode}).`);
