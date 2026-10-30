import { describe, expect, it } from "vitest";
import { extractEmails } from "./csv";

describe("extractEmails", () => {
  it("reads one address per line", () => {
    expect(extractEmails("a@x.com\nb@y.org")).toEqual(["a@x.com", "b@y.org"]);
  });
  it("reads any column of a CSV and ignores other text", () => {
    const csv = 'name,email,city\nAsha,"asha@x.com",Jaipur\nRavi,ravi@y.in,Delhi';
    expect(extractEmails(csv)).toEqual(["asha@x.com", "ravi@y.in"]);
  });
  it("removes duplicates ignoring case", () => {
    expect(extractEmails("A@X.com, a@x.com")).toEqual(["a@x.com"]);
  });
  it("returns an empty list when there are no addresses", () => {
    expect(extractEmails("hello world")).toEqual([]);
  });
  it("stays fast on a huge file with no addresses", () => {
    const start = Date.now();
    expect(extractEmails("a".repeat(200_000))).toEqual([]);
    expect(Date.now() - start).toBeLessThan(500);
  });
});
