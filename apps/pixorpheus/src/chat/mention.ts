import { app } from "../slack/app.js";
import { botIdentity } from "../slack/identity.js";
import { SILENCED_CHANNELS } from "../constants.js";
import { answerQuestion } from "../ai/answerFromDocs.js";
import { DOCS_LINKS } from "../ai/docs.js";
import { stripBotMention } from "./mentionText.js";
import { AI_RATE_LIMIT_MESSAGE, checkAiRateLimit } from "../ai/rateLimit.js";

/**
 * Pixo only talks when someone @mentions it. It answers from the docs (and the
 * support team's remembered facts) and nothing else, in the thread of the
 * message that pinged it. It does not auto-answer plain messages, and the
 * question is not stored in the answer cache (store: false), so a ping never
 * leaves a kid's message in the database.
 */
app.message(async ({ message, client }) => {
  const m = message as any;
  const botUserId = botIdentity.userId;
  if (!botUserId) return;
  if (m.bot_id || (m.subtype && m.subtype !== "thread_broadcast")) return;
  if (typeof m.user !== "string" || typeof m.text !== "string") return;
  if (SILENCED_CHANNELS.has(m.channel)) return;
  if (!m.text.includes(`<@${botUserId}`)) return;

  const threadTs = m.thread_ts || m.ts;
  const post = (text: string) =>
    client.chat.postMessage({ channel: m.channel, thread_ts: threadTs, text, unfurl_links: false, unfurl_media: false });

  try {
    if (!checkAiRateLimit(m.user)) {
      await post(AI_RATE_LIMIT_MESSAGE);
      return;
    }
    const question = stripBotMention(m.text, botUserId);
    if (!question) {
      await post("yo, ask me something about pixl :eyes:");
      return;
    }
    const ans = await answerQuestion(question, { store: false });
    await post(
      ans
        ? ans.answer
        : `not sure about that one, the <${DOCS_LINKS.docs}|docs> might have it, or ask in the help channel`,
    );
  } catch (e) {
    console.error("[mention] reply failed:", (e as Error)?.message);
  }
});
