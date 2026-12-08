import { createMockSettingsState, createMockState } from "__support__/state";
import { renderWithProviders, screen } from "__support__/ui";
import type { User } from "metabase-types/api";
import { createMockUser } from "metabase-types/api/mocks";

import { HomeGreeting } from "./HomeGreeting";

interface SetupOpts {
  currentUser?: User;
  showLogo?: boolean;
}

const setup = ({ currentUser, showLogo }: SetupOpts) => {
  const state = createMockState({
    currentUser,
    settings: createMockSettingsState({
      "show-metabot": showLogo,
      "application-name": "MetaDefense",
    }),
  });

  renderWithProviders(<HomeGreeting />, { storeInitialState: state });
};

describe("HomeGreeting", () => {
  it("should render with logo", () => {
    setup({
      currentUser: createMockUser({ first_name: "John" }),
      showLogo: true,
    });

    expect(screen.getByText("Welcome to MetaDefense")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "MetaDefense" })).toHaveAttribute(
      "src",
      expect.stringContaining("app/assets/img/ma-home-icon.png"),
    );
  });

  it("should render nothing when the welcome message is turned off", () => {
    setup({
      currentUser: createMockUser({ first_name: "John" }),
      showLogo: false,
    });

    expect(
      screen.queryByText("Welcome to MetaDefense"),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});
