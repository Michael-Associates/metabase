import { createHash } from "node:crypto";
// Michael and Associates fork: what MetaBrain remembers of each Metabase conversation, so a follow-up question builds
// on the earlier ones (the queries it ran, what they returned, what it said). Nothing is stored on the model
// provider's side, so the conversation lives here, one file per conversation on the service's volume, and survives a
// redeploy.
//
// Earlier turns are kept compact: the model's private reasoning and the provider's item ids are dropped (the model
// reasons afresh each turn, and the stored turns stay valid if the router's route moves to another model), and each
// tool result keeps only its start. The newest turns are kept when a conversation grows too long.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Item } from "./router.ts";

const DATA_DIR = process.env.METABRAIN_DATA_DIR ?? "/data";
const CONVERSATIONS_DIR = join(DATA_DIR, "conversations");
// A tool result from an earlier turn keeps this much: enough to refer back to it, not the whole result.
const MAX_STORED_TOOL_OUTPUT_CHARS = 4_000;
// About 100,000 tokens of earlier turns at most; the oldest turns go first.
const MAX_STORED_CHARS = 400_000;

mkdirSync(CONVERSATIONS_DIR, { recursive: true });

// Metabase's conversation ids are UUIDs; anything else is hashed, so an id never becomes a path.
function fileFor(conversationId: string): string {
  const name = /^[A-Za-z0-9-]{1,100}$/.test(conversationId)
    ? conversationId
    : createHash("sha256").update(conversationId).digest("hex");
  return join(CONVERSATIONS_DIR, `${name}.json`);
}

export interface StoredConversation {
  items: Item[];
  // How many of the person's messages the conversation had when it was stored, counting turns dropped for length.
  turns: number;
}

// The conversation's earlier turns, or null when this service has none (a new conversation, or one it never saw).
export function loadConversation(
  conversationId: string,
): StoredConversation | null {
  try {
    const stored = JSON.parse(readFileSync(fileFor(conversationId), "utf8"));
    return Array.isArray(stored.items) && typeof stored.turns === "number"
      ? { items: stored.items, turns: stored.turns }
      : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("Could not read a conversation; it starts over", {
        conversationId,
        error,
      });
    }
    return null;
  }
}

export function saveConversation(
  conversationId: string,
  items: Item[],
  turns: number,
) {
  const file = fileFor(conversationId);
  const temporary = `${file}.tmp`;
  writeFileSync(
    temporary,
    JSON.stringify({ items: keepNewest(items.flatMap(compact)), turns }),
  );
  renameSync(temporary, file);
}

function compact(item: Item): Item[] {
  switch (item.type) {
    case "reasoning":
      return [];
    case "function_call":
      return [
        {
          type: "function_call",
          call_id: item.call_id,
          name: item.name,
          arguments: item.arguments,
        },
      ];
    case "function_call_output": {
      const output = String(item.output ?? "");
      return [
        {
          type: "function_call_output",
          call_id: item.call_id,
          output:
            output.length <= MAX_STORED_TOOL_OUTPUT_CHARS
              ? output
              : `${output.slice(0, MAX_STORED_TOOL_OUTPUT_CHARS)}\n(cut when this turn was stored)`,
        },
      ];
    }
    case "message": {
      // A message the model wrote: its text, as a plain assistant message.
      const content = Array.isArray(item.content) ? item.content : [];
      const text = content
        .map((part: { text?: string }) => part.text ?? "")
        .join("");
      return text ? [{ role: "assistant", content: text }] : [];
    }
    default:
      // The person's messages and the assistant messages MetaBrain wrote itself are already plain. Instructions
      // (developer messages) are given afresh each turn.
      return item.role === "user" || item.role === "assistant"
        ? [{ role: item.role, content: item.content }]
        : [];
  }
}

// Drops the oldest turns (each starts at one of the person's messages) until the conversation fits.
function keepNewest(items: Item[]): Item[] {
  let kept = items;
  while (JSON.stringify(kept).length > MAX_STORED_CHARS) {
    const nextTurn = kept.findIndex(
      (item, index) => index > 0 && item.role === "user",
    );
    if (nextTurn === -1) {
      break;
    }
    kept = kept.slice(nextTurn);
  }
  return kept;
}
