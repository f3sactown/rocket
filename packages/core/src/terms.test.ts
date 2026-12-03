import { describe, expect, it } from "vitest";
import { inTermsOf, termsFor } from "./terms";

describe("reuse in FiA's words", () => {
  it("is 🫧x2 for FiA and Reuse for F3", () => {
    expect(termsFor("fia").reuse).toMatchObject({
      title: "🫧x2",
      many: "🫧x2s",
    });
    expect(termsFor("f3").reuse.title).toBe("Reuse");
  });

  it("puts fixed text in FiA's words", () => {
    expect(
      inTermsOf(
        "Like it or reuse it. Most reused, likes and reuses, reusing lately. Reuse it.",
        "fia",
      ),
    ).toBe(
      "Like it or 🫧x2 it. Most 🫧x2'd, likes and 🫧x2s, 🫧x2'ing lately. 🫧x2 it.",
    );
    expect(inTermsOf("Reuse it", "f3")).toBe("Reuse it");
  });
});
