import { isFulfilled, isRejected } from "@reduxjs/toolkit";
import { useCallback, useMemo, useState } from "react";

import {
  METABOT_ERR_MSG,
  METABOT_PROFILE_OVERRIDES,
} from "metabase/metabot/constants";
import {
  type MetabotAgentTurnDisplayError,
  addDeveloperMessage,
  getMessages,
  getMetabotState,
  getMetabotSuggestedCodeEdit,
  removeSuggestedCodeEdit,
  startNewConversation,
} from "metabase/metabot/state";
import { useDispatch, useSelector, useStore } from "metabase/redux";
import type { State } from "metabase/redux/store";
import type { SuggestionModel } from "metabase/rich_text_editing/tiptap/extensions/shared/types";
import type { DatabaseId } from "metabase-types/api";

import { useMetabotAgent } from "./use-metabot-agent";

export interface UseMetabotSQLSuggestionOptions {
  databaseId: DatabaseId | null;
  bufferId: string;
  onGenerated?: () => void;
}

type SubmitInputResult = Awaited<
  ReturnType<ReturnType<typeof useMetabotAgent>["submitInput"]>
>;

// Michael and Associates fork: exported for the SQL editor's "fix it" button (FixSqlQueryButton).
export const responseHasCodeEdit = (action: SubmitInputResult) => {
  return (
    isFulfilled(action) &&
    action.payload.data?.processedResponse.data.some(
      (dp) => dp.type === "data-code_edit",
    )
  );
};

// Michael and Associates fork: what the prompt box shows under the input. Besides an error, it can be the
// assistant's own answer when it wrote no SQL (it asks something back, or says why it can't), shown as a note.
export type MetabotSQLPromptNote =
  | MetabotAgentTurnDisplayError
  | { type: "reply"; message: string };

// Michael and Associates fork: what the assistant answered in a turn that ran (a slash command runs none) and wrote
// no SQL: its text after the person's last message. Used by the prompt box and the "fix it" button.
export const lastTurnReply = (
  state: State,
  conversationId: string | undefined,
  action: SubmitInputResult,
): MetabotSQLPromptNote | undefined => {
  if (
    !conversationId ||
    !isFulfilled(action) ||
    !action.payload?.success ||
    !action.payload.data ||
    !getMetabotState(state).conversations[conversationId]
  ) {
    return undefined;
  }
  const messages = getMessages(state, conversationId);
  const lastUserMessage = messages.findLastIndex(
    (message) => message.role === "user",
  );
  const text = messages
    .slice(lastUserMessage + 1)
    .flatMap((message) => message.parts)
    .flatMap((part) =>
      part.role === "agent" && part.type === "text" ? [part.message] : [],
    )
    .join(" ")
    .trim();
  return text ? { type: "reply", message: text } : undefined;
};

export function useMetabotSQLSuggestion({
  bufferId,
  onGenerated,
}: UseMetabotSQLSuggestionOptions) {
  const { isDoingScience, submitInput, cancelRequest, conversationId } =
    useMetabotAgent("sql");

  const [error, setError] = useState<MetabotSQLPromptNote>();

  const dispatch = useDispatch();
  const store = useStore();
  const source = useSelector((state) =>
    getMetabotSuggestedCodeEdit(state, bufferId),
  )?.value;

  const generate = useCallback(
    async ({
      prompt,
    }: {
      prompt: string;
      sourceSql?: string;
      referencedEntities?: unknown;
    }) => {
      setError(undefined);
      const action = await submitInput(prompt, {
        profile: METABOT_PROFILE_OVERRIDES.SQL,
        preventOpenSidebar: true,
      });

      const nextError =
        isFulfilled(action) && !action.payload.success && action.payload.error;

      if (
        isRejected(action) ||
        (isFulfilled(action) && !action.payload?.success) ||
        !responseHasCodeEdit(action)
      ) {
        const reply = lastTurnReply(store.getState(), conversationId, action);
        const error = nextError ||
          reply || {
            type: "message",
            message: METABOT_ERR_MSG.default,
          };

        setError(error);
      } else {
        onGenerated?.();
      }
    },
    [submitInput, onGenerated, store, conversationId],
  );

  const reject = useCallback(() => {
    dispatch(
      addDeveloperMessage({
        conversationId,
        message: `User rejected the following suggestion:\n\n${source}`,
      }),
    );
  }, [dispatch, source, conversationId]);

  const clear = useCallback(() => {
    dispatch(removeSuggestedCodeEdit(bufferId));
  }, [dispatch, bufferId]);

  const reset = useCallback(() => {
    dispatch(removeSuggestedCodeEdit(bufferId));
    dispatch(startNewConversation({ agentId: "sql" }));
  }, [dispatch, bufferId]);

  const suggestionModels: SuggestionModel[] = useMemo(
    () => ["dataset", "table"],
    [],
  );

  return {
    source,
    isLoading: isDoingScience,
    generate,
    error,
    cancelRequest,
    clear,
    reject,
    reset,
    suggestionModels,
  };
}
