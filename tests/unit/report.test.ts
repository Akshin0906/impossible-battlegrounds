import { describe, expect, it } from "vitest";
import { combatEffectiveCount } from "../../src/domain/report";

describe("combatEffectiveCount", () => {
  it("excludes routed and downed survivors from fighting strength", () => {
    expect(combatEffectiveCount({ survivors: 12, routed: 1, downed: 11 })).toBe(0);
    expect(combatEffectiveCount({ survivors: 20, routed: 0, downed: 0 })).toBe(20);
  });

  it("never exposes a negative count for malformed legacy reports", () => {
    expect(combatEffectiveCount({ survivors: 1, routed: 1, downed: 1 })).toBe(0);
  });
});
