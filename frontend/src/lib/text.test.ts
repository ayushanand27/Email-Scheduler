// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { htmlToPreview } from "./text";

describe("htmlToPreview", () => {
  it("strips tags and joins blocks with a space", () => {
    expect(htmlToPreview("<p>Hello</p><p>World <b>now</b></p>")).toBe("Hello World now");
  });
});
