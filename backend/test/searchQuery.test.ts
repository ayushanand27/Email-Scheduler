import { describe, expect, it } from "vitest";
import { toBooleanQuery } from "../src/searchQuery";

describe("toBooleanQuery", () => {
  it("makes every word a required prefix match", () => {
    expect(toBooleanQuery("urgent testing")).toBe("+urgent* +testing*");
  });
  it("splits emails on punctuation", () => {
    expect(toBooleanQuery("tara.56@example.com")).toBe("+tara* +example*");
  });
  it("drops words InnoDB ignores, so they can not make a match impossible", () => {
    expect(toBooleanQuery("the www invoice")).toBe("+invoice*");
  });
  it("removes boolean-mode operators so input cannot change the query", () => {
    expect(toBooleanQuery('-secret +"all" (x) ~y <z> @dist')).toBe("+secret* +all* +dist*");
    expect(toBooleanQuery("'; DROP TABLE emails; --")).toBe("+drop* +table* +emails*");
  });
  it("returns null when nothing indexable is left (caller falls back to LIKE)", () => {
    expect(toBooleanQuery("ab")).toBeNull();
    expect(toBooleanQuery("  -- ")).toBeNull();
  });
  it("caps the number of terms", () => {
    expect(toBooleanQuery("aaa bbb ccc ddd eee fff ggg hhh iii jjj")!.split(" ")).toHaveLength(8);
  });
});
