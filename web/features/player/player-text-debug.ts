import type { DebugTone } from "./player-debug";

export type TextDiagnosticSurface = "dialogue" | "bitmap_font" | "ui" | "overlay" | "choice" | "backlog";

export type TextDiagnosticAnomaly = {
  atMs: number;
  surface: string;
  kind: "mojibake" | "replacement" | "missing_glyph";
  score: number;
  font: string | null;
  encoding: string | null;
  source: string | null;
  sample: string;
  reason: string;
};

export type BitmapFontGlyphStats = {
  geometry: string | null;
  glyphs: number;
  missing: number;
};

export type TextDiagnosticsSnapshot = {
  observable: boolean;
  sampleCount: number;
  surfaces: Record<string, number>;
  missingGlyphCount: number;
  replacementCharCount: number;
  mojibakeAnomalyCount: number;
  bitmapFontGlyphs: Record<string, BitmapFontGlyphStats>;
  recentAnomalies: TextDiagnosticAnomaly[];
};

export type TextDiagnosticsSummary = {
  label: string;
  tone: DebugTone;
  detail: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseSurfaces(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) {
    return {};
  }
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      result[key] = Math.floor(value);
    }
  }
  return result;
}

function parseBitmapFonts(raw: unknown): Record<string, BitmapFontGlyphStats> {
  if (!isRecord(raw)) {
    return {};
  }
  const result: Record<string, BitmapFontGlyphStats> = {};
  for (const [name, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) {
      continue;
    }
    result[name] = {
      geometry: optionalString(entry.geometry),
      glyphs: nonNegativeInt(entry.glyphs),
      missing: nonNegativeInt(entry.missing),
    };
  }
  return result;
}

function parseAnomalies(raw: unknown): TextDiagnosticAnomaly[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const items: TextDiagnosticAnomaly[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const kind = entry.kind;
    if (kind !== "mojibake" && kind !== "replacement" && kind !== "missing_glyph") {
      continue;
    }
    items.push({
      atMs: nonNegativeInt(entry.atMs),
      surface: typeof entry.surface === "string" ? entry.surface : "dialogue",
      kind,
      score: typeof entry.score === "number" && Number.isFinite(entry.score) ? entry.score : 0,
      font: optionalString(entry.font),
      encoding: optionalString(entry.encoding),
      source: optionalString(entry.source),
      sample: typeof entry.sample === "string" ? entry.sample : "",
      reason: typeof entry.reason === "string" ? entry.reason : "",
    });
  }
  return items;
}

export function extractTextDiagnostics(
  coreDiagnostics: Record<string, unknown> | null | undefined,
): TextDiagnosticsSnapshot | null {
  if (!isRecord(coreDiagnostics)) {
    return null;
  }
  const raw = coreDiagnostics.textDiagnostics;
  if (!isRecord(raw) || typeof raw.observable !== "boolean") {
    return null;
  }
  return {
    observable: raw.observable,
    sampleCount: nonNegativeInt(raw.sampleCount),
    surfaces: parseSurfaces(raw.surfaces),
    missingGlyphCount: nonNegativeInt(raw.missingGlyphCount),
    replacementCharCount: nonNegativeInt(raw.replacementCharCount),
    mojibakeAnomalyCount: nonNegativeInt(raw.mojibakeAnomalyCount),
    bitmapFontGlyphs: parseBitmapFonts(raw.bitmapFontGlyphs),
    recentAnomalies: parseAnomalies(raw.recentAnomalies),
  };
}

function formatAnomalyDetail(anomaly: TextDiagnosticAnomaly | undefined): string {
  if (!anomaly) {
    return "";
  }
  const parts = [anomaly.reason || anomaly.kind];
  if (anomaly.font) {
    parts.push(anomaly.font);
  }
  if (anomaly.sample) {
    parts.push(anomaly.sample.slice(0, 40));
  }
  return parts.join(" · ");
}

export function describeTextDiagnostics(
  snapshot: TextDiagnosticsSnapshot | null,
): TextDiagnosticsSummary | null {
  if (!snapshot || !snapshot.observable) {
    return null;
  }
  const bitmapFonts = Object.keys(snapshot.bitmapFontGlyphs);
  const issueParts: string[] = [];
  if (snapshot.mojibakeAnomalyCount > 0) {
    issueParts.push(`乱码 ${snapshot.mojibakeAnomalyCount}`);
  }
  if (snapshot.replacementCharCount > 0) {
    issueParts.push(`替换字 ${snapshot.replacementCharCount}`);
  }
  if (snapshot.missingGlyphCount > 0) {
    issueParts.push(`缺字 ${snapshot.missingGlyphCount}`);
  }
  if (snapshot.mojibakeAnomalyCount > 0 || snapshot.replacementCharCount > 0) {
    const label = `异常 · ${issueParts.join(" / ")}`;
    const detail = formatAnomalyDetail(snapshot.recentAnomalies.at(-1)) || label;
    return { label, tone: "bad", detail };
  }
  if (snapshot.missingGlyphCount > 0) {
    const label = `缺字 ${snapshot.missingGlyphCount} · 采样 ${snapshot.sampleCount}`;
    const detail = formatAnomalyDetail(snapshot.recentAnomalies.at(-1)) || label;
    return { label, tone: "warn", detail };
  }
  if (snapshot.sampleCount === 0) {
    return { label: "等待文本采样", tone: "muted", detail: "已开启文本与编码观测，等待引擎输出文字" };
  }
  const fontSuffix = bitmapFonts.length > 0 ? ` · 点阵字体 ${bitmapFonts.length}` : "";
  const label = `正常 · 采样 ${snapshot.sampleCount}${fontSuffix}`;
  const surfaceSummary = Object.entries(snapshot.surfaces)
    .map(([surface, count]) => `${surface}:${count}`)
    .join(", ");
  return {
    label,
    tone: "good",
    detail: surfaceSummary ? `${label} (${surfaceSummary})` : label,
  };
}
