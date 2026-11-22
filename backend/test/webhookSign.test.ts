import { describe, expect, it } from "vitest";
import { checkWebhookUrl, isPrivateIp, signPayload, verifySignature } from "../src/webhookSign";

const SECRET = "whsec_test_secret";
const BODY = JSON.stringify({ id: "e1", type: "email.sent", data: { recipient: "a@b.com" } });
const NOW = 1_800_000_000;

describe("signature", () => {
  it("a request signed with the secret verifies", () => {
    const header = signPayload(SECRET, NOW, BODY);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifySignature(SECRET, header, BODY, { nowSec: NOW })).toBe(true);
  });
  it("rejects a wrong secret", () => {
    const header = signPayload(SECRET, NOW, BODY);
    expect(verifySignature("another_secret", header, BODY, { nowSec: NOW })).toBe(false);
  });
  it("rejects a body that was changed after signing", () => {
    const header = signPayload(SECRET, NOW, BODY);
    expect(verifySignature(SECRET, header, BODY.replace("a@b.com", "x@y.com"), { nowSec: NOW })).toBe(false);
  });
  it("rejects a replayed old request but accepts one inside the tolerance", () => {
    const header = signPayload(SECRET, NOW, BODY);
    expect(verifySignature(SECRET, header, BODY, { nowSec: NOW + 299 })).toBe(true);
    expect(verifySignature(SECRET, header, BODY, { nowSec: NOW + 301 })).toBe(false);
  });
  it("rejects a changed timestamp (the time is part of the signed text)", () => {
    const mac = signPayload(SECRET, NOW, BODY).split("v1=")[1];
    expect(verifySignature(SECRET, `t=${NOW + 10},v1=${mac}`, BODY, { nowSec: NOW + 10 })).toBe(false);
  });
  it("rejects malformed headers without throwing", () => {
    for (const bad of ["", "garbage", "t=abc,v1=zz", `t=${NOW}`, `v1=abcd`, `t=${NOW},v1=`]) {
      expect(verifySignature(SECRET, bad, BODY, { nowSec: NOW })).toBe(false);
    }
  });
});

describe("private address detection", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"])(
    "%s is private",
    (ip) => expect(isPrivateIp(ip)).toBe(true)
  );
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "172.15.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "%s is public",
    (ip) => expect(isPrivateIp(ip)).toBe(false)
  );
});

describe("webhook URL check", () => {
  it("accepts a normal https URL", () => {
    expect(checkWebhookUrl("https://example.com/hooks/outbox", false)).toBeNull();
  });
  it("refuses http, localhost, internal IPs, credentials and junk in production mode", () => {
    for (const u of [
      "http://example.com/x",
      "https://localhost/x",
      "https://app.localhost/x",
      "https://127.0.0.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x",
      "https://user:pass@example.com/x",
      "ftp://example.com/x",
      "not a url",
    ]) {
      expect(checkWebhookUrl(u, false), u).not.toBeNull();
    }
  });
  it("allows http and localhost only when private mode is on (local testing)", () => {
    expect(checkWebhookUrl("http://localhost:9999/hook", true)).toBeNull();
    expect(checkWebhookUrl("ftp://localhost/hook", true)).not.toBeNull();
  });
});
