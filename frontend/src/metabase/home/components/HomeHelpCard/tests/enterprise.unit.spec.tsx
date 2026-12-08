import { screen } from "__support__/ui";

import type { SetupOpts } from "./setup";
import { setup as baseSetup } from "./setup";

function setup(opts: SetupOpts = {}) {
  return baseSetup({ ...opts });
}

describe("HomeHelpCard (EE without token)", () => {
  // Michael and Associates fork: the app's name is the application-name setting without the whitelabel feature.
  it("should show the application name", () => {
    setup({ applicationName: "MetaDefense" });
    expect(screen.getByText("MetaDefense tips")).toBeInTheDocument();
  });

  it("should render help link when `show-metabase-links: true`", () => {
    setup({ showMetabaseLinks: true });
    expect(screen.getByText("Metabase tips")).toBeInTheDocument();
  });

  it("should render help link when `show-metabase-links: false`", () => {
    setup({ showMetabaseLinks: false });
    expect(screen.getByText("Metabase tips")).toBeInTheDocument();
  });
});
