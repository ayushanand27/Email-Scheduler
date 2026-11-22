import { describe, expect, it } from "vitest";
import { deliveryLabel } from "./webhookText";

describe("deliveryLabel", () => {
  it("names each state", () => {
    expect(deliveryLabel("delivered", 1)).toBe("Delivered");
    expect(deliveryLabel("failed", 4)).toBe("Failed");
    expect(deliveryLabel("pending", 1)).toBe("Sending…");
    expect(deliveryLabel("pending", 3)).toBe("Retrying (try 3)");
  });
});
