/**
 * Derive the goal from a DSH `agent/pre-step` message list.
 *
 * Only genuine user messages count: DSH also carries user-role context that
 * plugins inject (reminders, narration, skill preambles). An attachment-only
 * message still carries intent, so it gets a small explicit placeholder that
 * the model can resolve from the attachment blocks it receives.
 *
 * @param {readonly any[] | undefined} messages
 * @returns {string | null}
 */
export function goalFromPreStepMessages(messages) {
  if (!Array.isArray(messages)) return null;
  const parts = [];
  for (const message of messages) {
    if (message?.role !== 'user' || message?.source?.kind !== 'user') continue;
    if (!Array.isArray(message.content)) continue;
    const text = message.content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim();
    if (text) {
      parts.push(text);
      continue;
    }
    const attachments = message.content.filter(
      (block) => block && typeof block.type === 'string' && block.type !== 'text',
    ).length;
    if (attachments > 0) {
      parts.push(
        `[The user attached ${attachments} ${attachments === 1 ? 'item' : 'items'} without text. Inspect the attachment${attachments === 1 ? '' : 's'} and plan the requested work.]`,
      );
    }
  }
  const goal = parts.join('\n\n').trim();
  return goal || null;
}
