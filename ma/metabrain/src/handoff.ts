// Michael and Associates fork: MetaBrain's hand-off to Claude.ai. MetaBrain is the quick helper inside MetaDefense;
// the firm's main AI tool is Claude.ai with its Metabase connector. When a request is too big for MetaBrain (a deep
// analysis, a large build, a whole report as a custom graph), the model calls the hand-off tool with the question
// written to stand on its own, and the service writes the reply: why, a link that opens Claude.ai with the question typed in, and the question
// itself in case the link doesn't fill it in. The service writes it, not the model, so the link is always right.
import type { FunctionTool } from "./router.ts";

export const HAND_OFF_TOOL_NAME = "hand_off_to_claude";
// The connector's name in Claude.ai, which differs per Metabase (the sandbox's is "M&A Metabase MCP").
const CONNECTOR = process.env.METABRAIN_CLAUDE_CONNECTOR ?? "M&A Metabase MCP";
// Claude.ai cuts a longer question it is handed by link.
const MAX_QUESTION_CHARS = 4_000;

export const HAND_OFF_TOOL: FunctionTool = {
  type: "function",
  name: HAND_OFF_TOOL_NAME,
  description:
    "Send the person to Claude.ai, the firm's main AI tool, for a request MetaBrain hands off (see 'What you hand off'). " +
    "Call it as your only tool call and write nothing else: the panel shows the person your reason, a link that opens " +
    "Claude.ai with the question typed in, and the question.",
  parameters: {
    type: "object",
    properties: {
      question: {
        type: "string",
        description:
          "The person's request, written as the person, so it stands on its own in a new Claude.ai chat that knows " +
          "nothing of this one: name what 'this' or 'here' means (the dashboard, question or table they are looking " +
          "at, with its name and its MetaDefense path, like /dashboard/3, which becomes a full link), the dates, and " +
          "anything they told you earlier that it needs.",
      },
      reason: {
        type: "string",
        description:
          "One short sentence to the person saying why Claude.ai is the place for this, for example: " +
          "'An analysis across this many tables is done in Claude.ai.'",
      },
    },
    required: ["question", "reason"],
    additionalProperties: false,
  },
  strict: true,
};

export function connectorName(): string {
  return CONNECTOR;
}

// A MetaDefense path in the question, such as /dashboard/3, after the start of the text, a space or an opening
// bracket or quote. Claude.ai doesn't know where MetaDefense is, so each becomes a full link here, never by the model.
const METADEFENSE_PATH =
  /(^|[\s([{"'])(\/(?:dashboard|question|card|model|metric|table|collection|document|browse)\/[^\s)\]}"'<>,]+)/g;

export function handOffText(
  question: string,
  reason: string,
  siteUrl: string,
): string {
  // Cut by characters, not UTF-16 units, so an emoji is never split in half; and any half that came in already
  // becomes a replacement character, since a link can't carry one.
  const text = Array.from(question.trim())
    .slice(0, MAX_QUESTION_CHARS)
    .join("")
    .toWellFormed()
    .replace(
      METADEFENSE_PATH,
      (_match, before: string, path: string) => `${before}${siteUrl}${path}`,
    );
  // Parentheses would end the Markdown link early.
  const link = `https://claude.ai/new?q=${encodeURIComponent(text).replace(/\(/g, "%28").replace(/\)/g, "%29")}`;
  return [
    reason.trim(),
    `**[Ask Claude.ai](${link})**: it opens with your question typed in. Make sure the **${CONNECTOR}** connector is on in that chat before you send it.`,
    "Your question, in case it isn't there:",
    text
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}
