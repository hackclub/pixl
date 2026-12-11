/** Removes the bot's own @mention (plain or labelled) from a message. */
export function stripBotMention(text: string, botUserId: string): string {
  return text.replace(new RegExp(`<@${botUserId}(\\|[^>]*)?>`, "g"), " ").replace(/\s+/g, " ").trim();
}
