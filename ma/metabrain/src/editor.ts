// Michael and Associates fork: SQL for the person's SQL editor. When they are in one (Metabase's chat context names a
// code editor buffer), MetaBrain gets a tool that puts SQL in it: the service sends Metabase a code edit, which the
// editor shows as a proposed change the person accepts or rejects. In the editor's own prompt box ("Write SQL for
// me", the `sql` profile) writing the SQL is the answer and ends the turn.
import type { FunctionTool } from "./router.ts";

export const WRITE_SQL_TOOL_NAME = "write_sql_to_editor";

export interface EditorBuffer {
  id: string;
  databaseId: number | null;
}

export const WRITE_SQL_TOOL: FunctionTool = {
  type: "function",
  name: WRITE_SQL_TOOL_NAME,
  description:
    "Put SQL in the person's SQL editor, replacing what is there: they see it as a proposed change and accept or " +
    "reject it. Send the complete query, for the editor's database and its engine, after it ran without errors with " +
    "execute_sql.",
  parameters: {
    type: "object",
    properties: {
      sql: { type: "string", description: "The complete SQL query." },
    },
    required: ["sql"],
    additionalProperties: false,
  },
  strict: true,
};

// The first SQL editor in Metabase's chat context: in what the person is looking at, or the context's own editor key.
export function editorBuffer(context: unknown): EditorBuffer | null {
  const ctx = (context ?? {}) as {
    user_is_viewing?: { type?: string; buffers?: RawBuffer[] }[];
    code_editor?: { buffers?: RawBuffer[] };
  };
  const viewing = Array.isArray(ctx.user_is_viewing) ? ctx.user_is_viewing : [];
  const buffer =
    viewing.find((item) => item?.type === "code_editor")?.buffers?.[0] ??
    ctx.code_editor?.buffers?.[0];
  if (!buffer || typeof buffer.id !== "string") {
    return null;
  }
  const databaseId = buffer.source?.database_id;
  return {
    id: buffer.id,
    databaseId: typeof databaseId === "number" ? databaseId : null,
  };
}

interface RawBuffer {
  id?: unknown;
  source?: { database_id?: unknown };
}

// The data part Metabase passes to the editor (`metabase.metabot.agent.streaming/code-edit-part`).
export function codeEditPart(buffer: EditorBuffer, sql: string) {
  return {
    type: "data" as const,
    "data-type": "code_edit" as const,
    data: { buffer_id: buffer.id, mode: "rewrite" as const, value: sql },
  };
}
