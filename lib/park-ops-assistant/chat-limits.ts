import {
  PARK_OPS_ASSISTANT_MAX_ASSISTANT_MESSAGE_CHARS,
  PARK_OPS_ASSISTANT_MAX_HISTORY_CHARS,
  PARK_OPS_ASSISTANT_MAX_MESSAGES,
  PARK_OPS_ASSISTANT_MAX_USER_MESSAGE_CHARS,
  PARK_OPS_ASSISTANT_MAX_USER_TEXT_CHARS,
} from "./limits";

type ChatMessage = {
  role?: unknown;
  parts?: unknown;
};

function userTextChars(message: ChatMessage): number {
  if (!Array.isArray(message.parts)) return 0;
  let total = 0;
  for (const part of message.parts) {
    if (
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      total += (part as { text: string }).text.length;
    }
  }
  return total;
}

/** Bound chat history without rejecting normal tool outputs on the next turn. */
export function chatMessagesWithinLimits(messages: unknown[]): boolean {
  if (
    messages.length === 0 ||
    messages.length > PARK_OPS_ASSISTANT_MAX_MESSAGES
  ) {
    return false;
  }

  let total = 0;
  for (const entry of messages) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return false;
    }
    const message = entry as ChatMessage;
    let encoded: string;
    try {
      encoded = JSON.stringify(message);
    } catch {
      return false;
    }
    const user = message.role === "user";
    const maxChars = user
      ? PARK_OPS_ASSISTANT_MAX_USER_MESSAGE_CHARS
      : PARK_OPS_ASSISTANT_MAX_ASSISTANT_MESSAGE_CHARS;
    if (encoded.length > maxChars) return false;
    if (user && userTextChars(message) > PARK_OPS_ASSISTANT_MAX_USER_TEXT_CHARS) {
      return false;
    }
    total += encoded.length;
    if (total > PARK_OPS_ASSISTANT_MAX_HISTORY_CHARS) return false;
  }
  return true;
}
