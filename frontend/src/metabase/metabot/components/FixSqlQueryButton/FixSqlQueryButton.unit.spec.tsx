import userEvent from "@testing-library/user-event";

import { renderWithProviders, screen } from "__support__/ui";
import { METABOT_ERR_MSG } from "metabase/metabot/constants";
import {
  useMetabotAgent,
  useUserMetabotPermissions,
} from "metabase/metabot/hooks";
import { lastTurnReply } from "metabase/metabot/hooks/use-metabot-sql-suggestion";
import { setIsNativeEditorOpen } from "metabase/redux/query-builder";

import { trackQueryFixClicked } from "../../analytics";

import { FixSqlQueryButton } from "./FixSqlQueryButton";

const mockSubmitInput = jest.fn();
const mockSetIsNativeEditorOpen = jest.fn();

jest.mock("../../analytics", () => ({
  trackQueryFixClicked: jest.fn(),
}));

jest.mock("metabase/metabot/hooks", () => ({
  ...jest.requireActual("metabase/metabot/hooks"),
  useMetabotAgent: jest.fn(),
  useUserMetabotPermissions: jest.fn(),
}));

jest.mock("metabase/redux/query-builder", () => ({
  ...jest.requireActual("metabase/redux/query-builder"),
  setIsNativeEditorOpen: jest.fn(),
}));

// Michael and Associates fork: the turn's answer, read from the conversation in the store.
jest.mock("metabase/metabot/hooks/use-metabot-sql-suggestion", () => ({
  ...jest.requireActual("metabase/metabot/hooks/use-metabot-sql-suggestion"),
  lastTurnReply: jest.fn(),
}));

function setup(options?: {
  canUseSqlGeneration?: boolean;
  hasSqlGenerationAccess?: boolean;
  isDoingScience?: boolean;
}) {
  const {
    canUseSqlGeneration = true,
    hasSqlGenerationAccess = true,
    isDoingScience = false,
  } = options ?? {};

  jest.mocked(useUserMetabotPermissions).mockReturnValue({
    isLoading: false,
    isError: false,
    isConfigured: canUseSqlGeneration,
    canConfigure: true,
    hasMetabotAccess: hasSqlGenerationAccess,
    canUseMetabot: canUseSqlGeneration,
    hasSqlGenerationAccess,
    canUseSqlGeneration,
    hasNlqAccess: hasSqlGenerationAccess,
    canUseNlq: canUseSqlGeneration,
    hasOtherToolsAccess: hasSqlGenerationAccess,
    canUseOtherTools: canUseSqlGeneration,
  });
  // Unjustified type cast. FIXME
  jest.mocked(useMetabotAgent).mockReturnValue({
    submitInput: mockSubmitInput,
    isDoingScience,
  } as any);
  jest
    .mocked(setIsNativeEditorOpen)
    // Unjustified type cast. FIXME
    .mockImplementation(mockSetIsNativeEditorOpen as any);

  return renderWithProviders(<FixSqlQueryButton />, { withUndos: true });
}

describe("FixSqlQueryButton", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSubmitInput.mockResolvedValue(undefined);
    mockSetIsNativeEditorOpen.mockReturnValue({
      type: "metabase/qb/SET_IS_NATIVE_EDITOR_OPEN",
      isNativeEditorOpen: true,
    });
  });

  it("should render the button with correct text when metabot is enabled", () => {
    setup({ canUseSqlGeneration: true });
    expect(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    ).toBeInTheDocument();
    expect(useMetabotAgent).toHaveBeenCalledWith("sql");
  });

  it("should not render the button when metabot is disabled", () => {
    setup({ canUseSqlGeneration: false, hasSqlGenerationAccess: false });
    expect(
      screen.queryByRole("button", { name: /Have Metabot fix it/ }),
    ).not.toBeInTheDocument();
  });

  it("is visible when SQL generation access exists but Metabot is not configured", () => {
    setup({ canUseSqlGeneration: false, hasSqlGenerationAccess: true });

    expect(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    ).toBeInTheDocument();
  });

  it("shows the not-configured toast instead of starting SQL fixing when Metabot is not configured", async () => {
    setup({ canUseSqlGeneration: false, hasSqlGenerationAccess: true });

    await userEvent.click(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    );

    expect(await screen.findByTestId("toast-undo")).toBeInTheDocument();
    expect(await screen.findByText(/connect to a model/)).toBeInTheDocument();
    expect(trackQueryFixClicked).not.toHaveBeenCalled();
    expect(mockSetIsNativeEditorOpen).not.toHaveBeenCalled();
    expect(mockSubmitInput).not.toHaveBeenCalled();
  });

  it("should submit an SQL fix prompt when clicked", async () => {
    setup();

    await userEvent.click(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    );

    expect(trackQueryFixClicked).toHaveBeenCalled();
    expect(mockSetIsNativeEditorOpen).toHaveBeenCalledWith(true);
    expect(mockSubmitInput).toHaveBeenCalledWith("Fix this SQL query", {
      preventOpenSidebar: true,
    });
  });

  it("should show a loading state while the SQL agent is processing", () => {
    setup({ isDoingScience: true });

    expect(
      screen.getByRole("button", {
        name: /Have Metabot fix it/,
      }),
    ).toBeDisabled();
  });

  it("shows the managed-provider lockout toast when SQL fixing is locked", async () => {
    mockSubmitInput.mockResolvedValue({
      meta: { requestStatus: "fulfilled", requestId: "1" },
      payload: {
        success: false,
        error: {
          type: "locked",
          message: "unused",
        },
      },
    });

    setup();

    await userEvent.click(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    );

    expect(
      await screen.findByText("You've run out of AI service tokens"),
    ).toBeInTheDocument();
  });

  it("shows the error when fixing SQL fails", async () => {
    mockSubmitInput.mockResolvedValue({
      meta: { requestStatus: "fulfilled", requestId: "1" },
      payload: {
        success: false,
        error: {
          type: "message",
          message: "Something went wrong",
        },
      },
    });

    setup();

    await userEvent.click(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    );

    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
  });

  // Michael and Associates fork: a fix that changed no SQL shows the assistant's answer.
  it("shows the assistant's answer when the fix changed no SQL", async () => {
    jest.mocked(lastTurnReply).mockReturnValue({
      type: "reply",
      message: "There is no editor here to change; the table is ORDERS.",
    });
    mockSubmitInput.mockResolvedValue({
      meta: { requestStatus: "fulfilled", requestId: "1" },
      payload: { success: true, data: { processedResponse: { data: [] } } },
    });

    setup();

    await userEvent.click(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    );

    expect(
      await screen.findByText(
        "There is no editor here to change; the table is ORDERS.",
      ),
    ).toBeInTheDocument();
  });

  it("shows nothing more when the fix changed the SQL", async () => {
    mockSubmitInput.mockResolvedValue({
      meta: { requestStatus: "fulfilled", requestId: "1" },
      payload: {
        success: true,
        data: {
          processedResponse: {
            data: [
              {
                type: "data-code_edit",
                data: { buffer_id: "qb", mode: "rewrite", value: "SELECT 1" },
              },
            ],
          },
        },
      },
    });

    setup();

    await userEvent.click(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    );

    expect(mockSubmitInput).toHaveBeenCalled();
    expect(lastTurnReply).not.toHaveBeenCalled();
    expect(screen.queryByTestId("toast-undo")).not.toBeInTheDocument();
  });

  it("falls back to the default Metabot error message when none is returned", async () => {
    mockSubmitInput.mockResolvedValue({
      meta: { requestStatus: "fulfilled", requestId: "1" },
      payload: {
        success: false,
      },
    });

    setup();

    await userEvent.click(
      screen.getByRole("button", { name: /Have Metabot fix it/ }),
    );

    expect(
      await screen.findByText(METABOT_ERR_MSG.default),
    ).toBeInTheDocument();
  });
});
