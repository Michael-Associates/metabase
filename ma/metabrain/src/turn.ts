// Michael and Associates fork: one chat turn, MetaBrain's own agent loop. Each step sends the conversation to the
// firm's LLM Router (route "analytics"), which answers or asks for Metabase tools; the tools run as the signed-in
// person, their results go back, and so on until the model answers, hands the request off to Claude.ai, or uses up
// its steps. What happens streams back as the parts Metabase's chat stream takes
// (`metabase.metabot.self.core/parts->aisdk-sse-xf` lists them).
import {
  loadConversation,
  saveConversation,
  type StoredConversation,
} from "./conversations.ts";
import { HAND_OFF_TOOL, HAND_OFF_TOOL_NAME, handOffText } from "./handoff.ts";
import { MetabaseTools, type ToolResult } from "./metabase.ts";
import { instructions, turnMessage, WRAP_UP } from "./prompt.ts";
import {
  callRouter,
  type FunctionCall,
  type FunctionTool,
  type Item,
  type RouterReply,
} from "./router.ts";
import { toolTitle } from "./tools.ts";

export interface HistoryEntry {
  role: "user" | "assistant";
  text: string;
}

export interface TurnRequest {
  conversationId: string;
  message: string;
  // Metabase's chat context: what the person is looking at, their local time, what they may do.
  context: unknown;
  // The conversation before this message, as Metabase saved it (text only).
  history: HistoryEntry[];
  user: { id: number; name: string };
  // Metabase's MCP endpoint and an access token for the signed-in person, good for this turn only.
  mcp: { url: string; token: string };
}

export type Part =
  | { type: "start" }
  | { type: "text"; id: string; text: string }
  | { type: "tool-input-start"; id: string; function: string }
  | {
      type: "tool-input";
      id: string;
      function: string;
      arguments: unknown;
      title: string;
    }
  | { type: "tool-output"; id: string; result: { output: string } }
  | { type: "tool-output"; id: string; error: { message: string } }
  | {
      type: "usage";
      model: string;
      usage: {
        promptTokens: number;
        completionTokens: number;
        cacheCreationTokens: number;
        cacheReadTokens: number;
      };
    };

const ROUTE = "analytics";
const APP = "metabrain";
// Rounds of tool calls one message gets. A request that needs more belongs in Claude.ai.
export const MAX_STEPS = 10;
// The panel shows the start of a tool's result; the model gets it whole.
const MAX_PANEL_OUTPUT_CHARS = 2000;
// The display of a custom graph card. MetaBrain never builds one (they are built in Claude.ai).
const CUSTOM_GRAPH_DISPLAY = "ma_graph";

export async function* runTurn(
  request: TurnRequest,
  abort: AbortController,
): AsyncGenerator<Part> {
  const turn = new Turn(request, abort.signal);
  try {
    yield* turn.run();
  } finally {
    turn.save();
  }
}

class Turn {
  private readonly request: TurnRequest;
  private readonly signal: AbortSignal;
  private readonly started = Date.now();
  // The conversation before this message: what this service stored, or Metabase's own history when it has none.
  private readonly earlier: Item[];
  // How many of the person's messages the conversation has, this one included.
  private readonly turns: number;
  // What this message adds, as sent: the person's message (without the context), then every step's items.
  private readonly items: Item[];
  private readonly usage = {
    model: "",
    prompt: 0,
    completion: 0,
    cached: 0,
    reasoning: 0,
  };
  private steps = 0;
  private toolCalls = 0;
  private outcome = "unfinished";

  constructor(request: TurnRequest, signal: AbortSignal) {
    this.request = request;
    this.signal = signal;
    const earlierTurns = request.history.filter(
      (entry) => entry.role === "user",
    ).length;
    this.turns = earlierTurns + 1;
    this.earlier = earlierItems(
      loadConversation(request.conversationId),
      earlierTurns,
      request.history,
    );
    this.items = [{ role: "user", content: request.message }];
  }

  async *run(): AsyncGenerator<Part> {
    const tools = await MetabaseTools.connect(
      this.request.mcp.url,
      this.request.mcp.token,
      this.signal,
    );
    try {
      yield* this.loop([...tools.tools, HAND_OFF_TOOL], tools);
    } finally {
      await tools.close();
    }
    const usage = this.usagePart();
    if (usage) {
      yield usage;
    }
  }

  private async *loop(
    functionTools: FunctionTool[],
    tools: MetabaseTools,
  ): AsyncGenerator<Part> {
    for (let step = 1; step <= MAX_STEPS; step++) {
      yield { type: "start" };
      const reply = await this.step(functionTools);
      yield* this.textParts(reply);
      const calls = reply.tool_calls ?? [];
      if (calls.length === 0) {
        this.outcome = "answered";
        return;
      }
      const handOff = calls.find((call) => call.name === HAND_OFF_TOOL_NAME);
      if (handOff) {
        yield* this.handOff(calls, handOff);
        return;
      }
      yield* this.runCalls(calls, tools);
    }
    // Every round is used: the model says what it found, and the person gets the way to Claude.ai.
    yield { type: "start" };
    const reply = await this.step(functionTools, {
      note: WRAP_UP,
      overrides: { tool_choice: "none" },
    });
    yield* this.textParts(reply);
    const text = handOffText(
      this.request.message,
      "This needs more steps than I take for one question; Claude.ai can finish it.",
      this.siteOrigin(),
    );
    this.items.push({ role: "assistant", content: text });
    this.outcome = "out of steps";
    yield { type: "text", id: `hand-off-${this.started}`, text };
  }

  private async step(
    functionTools: FunctionTool[],
    {
      note,
      overrides,
    }: { note?: string; overrides?: Record<string, unknown> } = {},
  ): Promise<RouterReply> {
    this.steps++;
    const input: Item[] = [
      { role: "developer", content: instructions(MAX_STEPS) },
      ...this.earlier,
      // This message with what the person is looking at; it is stored without it.
      { role: "user", content: turnMessage(this.request) },
      ...this.items.slice(1),
      ...(note ? [{ role: "developer", content: note }] : []),
    ];
    const reply = await callRouter(
      { route: ROUTE, app: APP, input, tools: functionTools, overrides },
      this.signal,
    );
    this.items.push(...(reply.output ?? []));
    this.addUsage(reply);
    return reply;
  }

  private *textParts(reply: RouterReply): Generator<Part> {
    const messages = (reply.output ?? []).filter(
      (item) => item.type === "message",
    );
    for (const [index, message] of messages.entries()) {
      const content = Array.isArray(message.content) ? message.content : [];
      const text = content
        .map((part: { text?: string }) => part.text ?? "")
        .join("");
      if (text) {
        yield {
          type: "text",
          id: String(message.id ?? `${this.started}-${this.steps}-${index}`),
          text,
        };
      }
    }
  }

  private *handOff(
    calls: FunctionCall[],
    handOff: FunctionCall,
  ): Generator<Part> {
    const args = parseArguments(handOff.arguments) ?? {};
    for (const call of calls) {
      this.items.push({
        type: "function_call_output",
        call_id: call.call_id,
        output:
          call === handOff
            ? "The person was shown the link to Claude.ai."
            : "Not run: the request was handed off to Claude.ai.",
      });
    }
    const text = handOffText(
      typeof args.question === "string" && args.question.trim()
        ? args.question
        : this.request.message,
      typeof args.reason === "string" ? args.reason : "",
      this.siteOrigin(),
    );
    this.items.push({ role: "assistant", content: text });
    this.outcome = "handed off";
    yield { type: "text", id: `hand-off-${this.started}`, text };
  }

  private async *runCalls(
    calls: FunctionCall[],
    tools: MetabaseTools,
  ): AsyncGenerator<Part> {
    const prepared = calls.map((call) => ({
      call,
      args: parseArguments(call.arguments),
    }));
    for (const { call, args } of prepared) {
      yield { type: "tool-input-start", id: call.call_id, function: call.name };
      yield {
        type: "tool-input",
        id: call.call_id,
        function: call.name,
        arguments: args ?? call.arguments,
        title: toolTitle(call.name),
      };
    }
    // The calls of one step are independent of each other, so they run together.
    const results = await Promise.all(
      prepared.map(({ call, args }) => this.runCall(call, args, tools)),
    );
    for (const [index, { call }] of prepared.entries()) {
      const result = results[index];
      this.toolCalls++;
      this.items.push({
        type: "function_call_output",
        call_id: call.call_id,
        output: result.output,
      });
      const shown = result.output.slice(0, MAX_PANEL_OUTPUT_CHARS);
      yield result.isError
        ? {
            type: "tool-output",
            id: call.call_id,
            error: { message: shown || "The tool failed." },
          }
        : { type: "tool-output", id: call.call_id, result: { output: shown } };
    }
  }

  private runCall(
    call: FunctionCall,
    args: Record<string, unknown> | null,
    tools: MetabaseTools,
  ): Promise<ToolResult> | ToolResult {
    if (!args) {
      return {
        output:
          "The arguments were not valid JSON. Send the call again with a JSON object.",
        isError: true,
      };
    }
    if (call.name === HAND_OFF_TOOL_NAME) {
      return { output: "Call hand_off_to_claude on its own.", isError: true };
    }
    if (setsCustomGraph(args)) {
      return {
        output: `MetaBrain doesn't build custom graphs. Hand this request off with ${HAND_OFF_TOOL_NAME}.`,
        isError: true,
      };
    }
    return tools.call(call.name, args, this.signal);
  }

  // MetaDefense's address: Metabase's MCP endpoint is on it.
  private siteOrigin(): string {
    return new URL(this.request.mcp.url).origin;
  }

  private addUsage(reply: RouterReply) {
    this.usage.model = reply.model || this.usage.model;
    this.usage.prompt += reply.usage?.prompt_tokens ?? 0;
    this.usage.completion += reply.usage?.completion_tokens ?? 0;
    this.usage.cached += reply.usage?.cached_tokens ?? 0;
    this.usage.reasoning += reply.usage?.reasoning_tokens ?? 0;
  }

  // The turn's tokens, one total (Metabase keeps the last usage part of each model).
  private usagePart(): Part | null {
    if (this.steps === 0) {
      return null;
    }
    return {
      type: "usage",
      model: `llm-router/${this.usage.model || ROUTE}`,
      usage: {
        promptTokens: this.usage.prompt,
        completionTokens: this.usage.completion,
        cacheCreationTokens: 0,
        cacheReadTokens: this.usage.cached,
      },
    };
  }

  // Stores what this message added, whatever happened, so the next message builds on it.
  save() {
    if (this.signal.aborted && this.outcome === "unfinished") {
      this.outcome = "stopped";
    }
    console.log("Turn finished", {
      conversationId: this.request.conversationId,
      outcome: this.outcome,
      steps: this.steps,
      toolCalls: this.toolCalls,
      seconds: Math.round((Date.now() - this.started) / 1000),
      model: this.usage.model,
      promptTokens: this.usage.prompt,
      cachedTokens: this.usage.cached,
      completionTokens: this.usage.completion,
      reasoningTokens: this.usage.reasoning,
    });
    try {
      saveConversation(
        this.request.conversationId,
        [...this.earlier, ...withOpenCallsClosed(this.items)],
        this.turns,
      );
    } catch (error) {
      console.error("Could not store the conversation", {
        conversationId: this.request.conversationId,
        error,
      });
    }
  }
}

// What the conversation said before this message. The stored conversation has the tool calls and results; it is
// used when it has exactly the turns Metabase has (a reply Metabase dropped and asked again, or a conversation this
// service never saw, takes Metabase's own text history instead).
function earlierItems(
  stored: StoredConversation | null,
  earlierTurns: number,
  history: HistoryEntry[],
): Item[] {
  if (stored && stored.turns === earlierTurns) {
    return stored.items;
  }
  return history.map(({ role, text }) => ({ role, content: text }));
}

// A call left without its output (the person stopped the reply mid-step) gets one, since every call needs one.
function withOpenCallsClosed(items: Item[]): Item[] {
  const answered = new Set(
    items
      .filter((item) => item.type === "function_call_output")
      .map((item) => item.call_id),
  );
  const closed: Item[] = [];
  for (const item of items) {
    closed.push(item);
    if (item.type === "function_call" && !answered.has(item.call_id)) {
      closed.push({
        type: "function_call_output",
        call_id: item.call_id,
        output: "Not run: the reply was stopped.",
      });
    }
  }
  return closed;
}

function parseArguments(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

// Whether a call sets a card's display to a custom graph, anywhere in its arguments.
function setsCustomGraph(value: unknown): boolean {
  if (value === CUSTOM_GRAPH_DISPLAY) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(setsCustomGraph);
  }
  if (value && typeof value === "object") {
    return Object.values(value).some(setsCustomGraph);
  }
  return false;
}
