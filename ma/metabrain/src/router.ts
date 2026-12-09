// Michael and Associates fork: MetaBrain's calls to the firm's LLM Router, the n8n workflow in front of AWS Bedrock
// that picks the model for each route. MetaBrain has its own webhook and key. A call with tools takes the router's
// tool path (Bedrock's Responses endpoint, with nothing stored on the provider's side, so every call sends the whole
// conversation); a call without tools takes its plain path. Every call is logged by the router, which is where
// MetaBrain's spending shows (app "metabrain").

const ROUTER_URL =
  process.env.METABRAIN_ROUTER_URL ??
  "https://n8n-production-6184f.up.railway.app/webhook/llm-router-metabrain";
// Checked when the service starts (server.ts).
const ROUTER_KEY = process.env.METABRAIN_ROUTER_KEY ?? "";
// A rate limit, or the router or Bedrock failing for a moment, waits and tries again: after 30, 60, then 120 seconds.
const RETRY_WAITS_MS = [30_000, 60_000, 120_000];
// One step: the model reasons, then answers or asks for tools.
const CALL_TIMEOUT_MS = 10 * 60_000;

// An item of a Responses API conversation: a message, a reasoning item, a function call or a function call's output.
export type Item = { type?: string; role?: string; [key: string]: unknown };

export interface FunctionCall {
  type: "function_call";
  call_id: string;
  name: string;
  // The call's arguments, as a JSON string.
  arguments: string;
}

export interface FunctionTool {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict: boolean;
}

export interface Usage {
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cached_tokens: number | null;
  reasoning_tokens: number | null;
}

// The router's reply on the tool path; the plain path fills only text, model and usage.
export interface RouterReply {
  text: string;
  output?: Item[];
  tool_calls?: FunctionCall[];
  finish_reason?: string;
  model: string;
  usage?: Usage;
}

export interface StepRequest {
  route: string;
  app: string;
  input: Item[];
  tools: FunctionTool[];
  // Passed to Bedrock as they are, over the route's settings: `tool_choice: "none"` asks for an answer without tools.
  overrides?: Record<string, unknown>;
}

export interface PlainRequest {
  route: string;
  app: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
}

export class RouterError extends Error {}

export async function callRouter(
  body: StepRequest | PlainRequest,
  signal: AbortSignal,
): Promise<RouterReply> {
  for (let attempt = 0; ; attempt++) {
    const wait = RETRY_WAITS_MS[attempt];
    let failure: string;
    try {
      const response = await fetch(ROUTER_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-LLM-Router-Key": ROUTER_KEY,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]),
      });
      const text = await response.text();
      const reply = parseJson(text);
      if (response.ok && reply && !reply.error) {
        return reply as unknown as RouterReply;
      }
      failure = `HTTP ${response.status}: ${String(reply?.error ?? text).slice(0, 800)}`;
      // A refused request (an unknown route, a bad key) fails the same way every time.
      if (response.status < 500 && response.status !== 429) {
        throw new RouterError(`The LLM Router refused the call (${failure})`);
      }
    } catch (error) {
      if (signal.aborted || !isTransient(error)) {
        throw error;
      }
      failure = describe(error);
    }
    if (wait === undefined) {
      throw new RouterError(
        `The LLM Router failed ${attempt + 1} times (${failure})`,
      );
    }
    console.warn("LLM Router call failed, trying again", {
      route: body.route,
      app: body.app,
      waitSeconds: wait / 1000,
      failure,
    });
    await sleep(wait, signal);
  }
}

// Only a network failure (fetch's "fetch failed", or "terminated" when the reply is cut off) or the call's own timeout
// is worth waiting for. Anything else thrown here is a mistake in the call itself and fails at once.
function isTransient(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" ||
      (error.name === "TypeError" &&
        (error.message === "fetch failed" || error.message === "terminated")))
  );
}

// fetch reports a network failure as "fetch failed"; what failed is in its cause.
function describe(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause = error.cause as { code?: string; message?: string } | undefined;
  return cause
    ? `${error.message} (${[cause.code, cause.message].filter(Boolean).join(": ")})`
    : error.message;
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}
