import { describe, expect, it } from "vitest";
import { htmlToText } from "../src/text";

describe("htmlToText", () => {
  it("keeps line breaks and decodes entities", () => {
    expect(htmlToText("<p>Hi&nbsp;there</p><p>A &amp; B<br>next</p>")).toBe("Hi there\nA & B\nnext");
  });
  it("renders list items", () => {
    expect(htmlToText("<ul><li>one</li><li>two</li></ul>")).toBe("• one\n• two");
  });
  it("leaves plain text alone", () => {
    expect(htmlToText("plain text")).toBe("plain text");
  });
  it("does not leave a tag behind when tags are nested", () => {
    expect(htmlToText("<<b>script>alert(1)<</b>/script>")).not.toContain("<script");
  });
});
