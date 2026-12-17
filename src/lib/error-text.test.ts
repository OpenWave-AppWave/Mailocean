import { describe, expect, it } from "vitest";
import { errorText } from "./error-text";

const messages: Record<string, string> = { "errors.generic": "Something went wrong", "errors.rate_limited": "Slow down", "box.errors.rate_limited": "Box slow down" };
const t = Object.assign((key: string) => messages[key] ?? key, { has: (key: string) => key in messages });

describe("errorText", () => {
  it("prefers the namespace, then errors.*, and never shows a raw key", () => {
    expect(errorText(t, "rate_limited", "box")).toBe("Box slow down");
    expect(errorText(t, "rate_limited", "other")).toBe("Slow down");
    expect(errorText(t, "http_500", "box")).toBe("Something went wrong (http_500)");
    expect(errorText(t, "Failed to fetch")).toBe("Something went wrong");
  });
});
