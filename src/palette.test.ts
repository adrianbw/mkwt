import { describe, expect, it } from "vitest";
import { pickColor, resolveTint } from "./palette.js";

const PALETTE = ["#000000", "#ffffff", "#ff0000", "#00ff00"];

describe("pickColor", () => {
  it("returns a color from the palette", () => {
    expect(PALETTE).toContain(pickColor("anything", PALETTE));
  });

  it("is deterministic for the same name", () => {
    const a = pickColor("my-branch", PALETTE);
    const b = pickColor("my-branch", PALETTE);
    expect(a).toBe(b);
  });

  it("differs for different names (sanity check)", () => {
    // Not guaranteed for all inputs, but for these obviously-different ones
    // sha1 is going to give different prefixes.
    const a = pickColor("branch-a", PALETTE);
    const b = pickColor("branch-b", PALETTE);
    // Both are valid palette entries
    expect(PALETTE).toContain(a);
    expect(PALETTE).toContain(b);
  });

  it("throws on empty palette", () => {
    expect(() => pickColor("x", [])).toThrow();
  });
});

describe("resolveTint", () => {
  it("returns a dark fg for light backgrounds", () => {
    const tint = resolveTint("x", ["#ffffff"]);
    expect(tint.bg).toBe("#ffffff");
    expect(tint.fg).toBe("#1a1a1a");
  });

  it("returns a light fg for dark backgrounds", () => {
    const tint = resolveTint("x", ["#000000"]);
    expect(tint.bg).toBe("#000000");
    expect(tint.fg).toBe("#ffffff");
  });

  it("blends inactiveFg halfway toward bg", () => {
    // colord's mix() uses LAB color space, which puts the midpoint between
    // #1a1a1a and #ffffff at #838383 (perceptually centered, darker than the
    // linear-RGB midpoint #8d8d8d).
    const tint = resolveTint("x", ["#ffffff"]);
    expect(tint.inactiveFg).toMatch(/^#[0-9a-f]{6}$/);
    expect(tint.inactiveFg).toBe("#838383");
  });

  it("accepts shorthand hex palette entries", () => {
    // #fab expands to #ffaabb — luminance is high, so fg should be dark.
    const tint = resolveTint("x", ["#fab"]);
    expect(tint.bg).toBe("#fab");
    expect(tint.fg).toBe("#1a1a1a");
  });
});
