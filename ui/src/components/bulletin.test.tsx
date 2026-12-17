import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Bulletin } from "./bulletin";

describe("Bulletin", () => {
  it("renders markdown content inside the info-tinted card", () => {
    const html = renderToStaticMarkup(<Bulletin content="**More features** are coming soon." />);
    expect(html).toContain("Bulletin");
    expect(html).toContain("More features");
    expect(html).toContain("bg-info-muted");
  });

  it("includes the under-construction footer link", () => {
    const html = renderToStaticMarkup(
      <Bulletin
        content="More is coming."
        runtimeConfig={{ repository: "https://github.com/example/example" }}
      />,
    );
    expect(html).toContain("In progress");
  });
});
