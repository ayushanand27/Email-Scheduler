import { describe, expect, it } from "vitest";
import { isAuthFailure } from "../src/mailer";

describe("isAuthFailure", () => {
  it("detects an SMTP 535 login rejection", () => {
    expect(isAuthFailure({ code: "EAUTH", responseCode: 535, message: "Invalid login: 535 Authentication failed" })).toBe(true);
    expect(isAuthFailure({ responseCode: 535 })).toBe(true);
    expect(isAuthFailure(new Error("Invalid login: 535 Authentication failed"))).toBe(true);
  });
  it("ignores other errors, so only a dead mailbox triggers a new one", () => {
    expect(isAuthFailure(new Error("connect ETIMEDOUT"))).toBe(false);
    expect(isAuthFailure({ code: "ECONNREFUSED" })).toBe(false);
    expect(isAuthFailure(null)).toBe(false);
  });
});
