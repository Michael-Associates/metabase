import { screen } from "__support__/ui";

import { setup } from "./setup";

describe("HomeHelpCard (OSS)", () => {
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
