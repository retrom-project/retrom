import { describe, expect, it } from "vitest";
import { describeTextDiagnostics, extractTextDiagnostics } from "./player-text-debug";

describe("player-text-debug", () => {
  it("returns null when coreDiagnostics lacks an observable textDiagnostics payload", () => {
    expect(extractTextDiagnostics(null)).toBeNull();
    expect(extractTextDiagnostics({})).toBeNull();
    expect(extractTextDiagnostics({ textDiagnostics: { sampleCount: 3 } })).toBeNull();
    const unobservable = extractTextDiagnostics({
      textDiagnostics: {
        observable: false,
        sampleCount: 0,
        surfaces: {},
        missingGlyphCount: 0,
        replacementCharCount: 0,
        mojibakeAnomalyCount: 0,
        bitmapFontGlyphs: {},
        recentAnomalies: [],
      },
    });
    expect(unobservable?.observable).toBe(false);
    expect(describeTextDiagnostics(unobservable)).toBeNull();
  });

  it("summarizes healthy text sampling and bitmap fonts with good tone", () => {
    const parsed = extractTextDiagnostics({
      targetId: "nexas",
      textDiagnostics: {
        observable: true,
        sampleCount: 18,
        surfaces: { dialogue: 12, bitmap_font: 6 },
        missingGlyphCount: 0,
        replacementCharCount: 0,
        mojibakeAnomalyCount: 0,
        bitmapFontGlyphs: {
          "System24.fnt": { geometry: "127x191", glyphs: 42, missing: 0 },
        },
        recentAnomalies: [],
      },
    });
    expect(parsed).not.toBeNull();
    const summary = describeTextDiagnostics(parsed);
    expect(summary).toEqual({
      label: "正常 · 采样 18 · 点阵字体 1",
      tone: "good",
      detail: "正常 · 采样 18 · 点阵字体 1 (dialogue:12, bitmap_font:6)",
    });
  });

  it("flags mojibake or replacement characters as bad and missing glyphs as warn", () => {
    const mojibake = extractTextDiagnostics({
      textDiagnostics: {
        observable: true,
        sampleCount: 5,
        surfaces: { bitmap_font: 5 },
        missingGlyphCount: 0,
        replacementCharCount: 0,
        mojibakeAnomalyCount: 2,
        bitmapFontGlyphs: {},
        recentAnomalies: [
          {
            atMs: 1700000000000,
            surface: "bitmap_font",
            kind: "mojibake",
            score: 0.96,
            font: "System24.fnt",
            encoding: "gbk",
            source: "01：レイン編01.bin",
            sample: "枰齋偪傲偐墹偵懶偠",
            reason: "cp932_as_gbk_cluster",
          },
        ],
      },
    });
    expect(describeTextDiagnostics(mojibake)).toEqual({
      label: "异常 · 乱码 2",
      tone: "bad",
      detail: "cp932_as_gbk_cluster · System24.fnt · 枰齋偪傲偐墹偵懶偠",
    });

    const missingOnly = extractTextDiagnostics({
      textDiagnostics: {
        observable: true,
        sampleCount: 4,
        surfaces: { bitmap_font: 4 },
        missingGlyphCount: 3,
        replacementCharCount: 0,
        mojibakeAnomalyCount: 0,
        bitmapFontGlyphs: { "System24.fnt": { geometry: "48x189", glyphs: 20, missing: 3 } },
        recentAnomalies: [
          {
            atMs: 1700000000001,
            surface: "bitmap_font",
            kind: "missing_glyph",
            score: 1,
            font: "System24.fnt",
            encoding: "fnt-sjis",
            source: null,
            sample: "試",
            reason: "missing_bitmap_glyph",
          },
        ],
      },
    });
    expect(describeTextDiagnostics(missingOnly)).toEqual({
      label: "缺字 3 · 采样 4",
      tone: "warn",
      detail: "missing_bitmap_glyph · System24.fnt · 試",
    });
  });

  it("shows waiting state when observable with zero samples", () => {
    const empty = extractTextDiagnostics({
      textDiagnostics: {
        observable: true,
        sampleCount: 0,
        surfaces: {},
        missingGlyphCount: 0,
        replacementCharCount: 0,
        mojibakeAnomalyCount: 0,
        bitmapFontGlyphs: {},
        recentAnomalies: [],
      },
    });
    expect(describeTextDiagnostics(empty)?.tone).toBe("muted");
    expect(describeTextDiagnostics(empty)?.label).toBe("等待文本采样");
  });
});
