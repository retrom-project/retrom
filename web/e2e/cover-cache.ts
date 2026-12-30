import { deflateSync } from "node:zlib";
import { expect } from "@playwright/test";
import type { CDPSession, Locator, Page, TestInfo } from "@playwright/test";
import type { Schema } from "../lib/api/types";

const IMMUTABLE_CACHE_CONTROL = "private, max-age=31536000, immutable, no-transform";

type RGB = { r: number; g: number; b: number };

interface ObservedResponse {
  url: string;
  status: number;
  contentType: string;
  cacheControl: string;
  etag: string;
  vary: string;
  fromCache: boolean;
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, payload])), 0);
  return Buffer.concat([header, typeBytes, payload, checksum]);
}

function texturedPng(width: number, height: number, color: RGB, seed: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  let state = seed >>> 0;
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const inCenter = Math.abs(x - width / 2) < 12 && Math.abs(y - height / 2) < 12;
      const delta = inCenter ? 0 : (((state >>> 24) & 0x3f) - 32);
      const offset = rowStart + 1 + x * 4;
      raw[offset] = Math.max(0, Math.min(255, color.r + delta));
      raw[offset + 1] = Math.max(0, Math.min(255, color.g + delta));
      raw[offset + 2] = Math.max(0, Math.min(255, color.b + delta));
      raw[offset + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

async function attachMediaObserver(page: Page) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const requestURLs = new Map<string, string>();
  const servedFromCache = new Set<string>();
  const records: ObservedResponse[] = [];
  cdp.on("Network.requestWillBeSent", (event) => {
    requestURLs.set(event.requestId, event.request.url);
  });
  cdp.on("Network.requestServedFromCache", (event) => {
    servedFromCache.add(event.requestId);
  });
  cdp.on("Network.responseReceived", (event) => {
    const url = event.response.url || requestURLs.get(event.requestId) || "";
    if (!url.includes("/api/v1/games/") || !url.includes("/media/")) {
      return;
    }
    const headers = normalizeHeaders(event.response.headers);
    records.push({
      url,
      status: event.response.status,
      contentType: headers["content-type"] ?? "",
      cacheControl: headers["cache-control"] ?? "",
      etag: headers["etag"] ?? "",
      vary: headers["vary"] ?? "",
      fromCache: Boolean(event.response.fromDiskCache || servedFromCache.has(event.requestId)),
    });
  });
  return {
    records,
    forPath(path: string) {
      return records.filter((item) => {
        const parsed = new URL(item.url);
        return `${parsed.pathname}${parsed.search}` === path;
      });
    },
    async detach() {
      await cdp.detach();
    },
  };
}

async function uploadCover(page: Page, gameId: string, name: string, buffer: Buffer): Promise<Schema<"GameMedia">> {
  await page.goto(`/admin/games/${gameId}`);
  const coverSection = page.locator("#game-media-rail section").filter({
    has: page.getByRole("heading", { name: "封面", exact: true }),
  });
  await expect(coverSection).toBeVisible();
  const uploaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1/admin/games/${gameId}/media` &&
      response.request().method() === "POST",
  );
  await coverSection.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: "image/png",
    buffer,
  });
  const response = await uploaded;
  expect(response.status()).toBe(200);
  const detail = (await response.json()) as Schema<"GameDetail">;
  const cover = detail.game.media.find((item) => item.kind === "cover");
  expect(cover).toBeDefined();
  await expect(coverSection.locator(`img[src="${cover!.url}"]`)).toBeVisible();
  await waitImageLoaded(coverSection.locator(`img[src="${cover!.url}"]`));
  return cover!;
}

async function waitImageLoaded(img: Locator) {
  await expect(img).toBeVisible();
  await expect
    .poll(() =>
      img.evaluate((element) => {
        const image = element as HTMLImageElement;
        return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
      }),
    )
    .toBe(true);
}

async function sampleImageCenterPixel(img: Locator): Promise<RGB> {
  return img.evaluate((element) => {
    const image = element as HTMLImageElement;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
    return { r: data[0] ?? 0, g: data[1] ?? 0, b: data[2] ?? 0 };
  });
}

function expectNearColor(actual: RGB, target: RGB) {
  expect(Math.abs(actual.r - target.r)).toBeLessThanOrEqual(8);
  expect(Math.abs(actual.g - target.g)).toBeLessThanOrEqual(8);
  expect(Math.abs(actual.b - target.b)).toBeLessThanOrEqual(8);
}

async function expectLibraryCover(page: Page, game: Schema<"Game">, coverUrl: string, color: RGB) {
  await page.goto(`/library?q=${encodeURIComponent(game.title)}`);
  const card = page.locator(`article.library-game-card[data-window-item="${game.id}"]`);
  const img = card.locator(`img[src="${coverUrl}"]`);
  await waitImageLoaded(img);
  const dims = await img.evaluate((element) => {
    const image = element as HTMLImageElement;
    return { width: image.naturalWidth, height: image.naturalHeight };
  });
  expect(dims).toEqual({ width: 240, height: 336 });
  expectNearColor(await sampleImageCenterPixel(img), color);
}

async function expectDetailCover(page: Page, gameId: string, coverUrl: string, color: RGB) {
  await page.goto(`/games/${gameId}`);
  const img = page.locator(`.game-detail-poster img[src="${coverUrl}"]`);
  await waitImageLoaded(img);
  expectNearColor(await sampleImageCenterPixel(img), color);
}

export async function verifyCoverCache(page: Page, info: TestInfo, game: Schema<"Game">) {
  const firstColor: RGB = { r: 220, g: 40, b: 40 };
  const secondColor: RGB = { r: 30, g: 185, b: 95 };
  const observer = await attachMediaObserver(page);
  try {
    const firstCover = await uploadCover(page, game.id, "cover-first.png", texturedPng(240, 336, firstColor, 0x11223344));
    await expect.poll(() => observer.forPath(firstCover.url).length).toBeGreaterThanOrEqual(1);
    const firstNetwork = observer.forPath(firstCover.url)[0]!;
    expect(firstNetwork.status).toBe(200);
    expect(firstNetwork.contentType).toBe("image/webp");
    expect(firstNetwork.vary).toContain("Accept");
    expect(firstNetwork.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(firstNetwork.etag).toMatch(/^"opt-cover-opt-[0-9a-f]{64}"$/u);

    // Viewing in library and detail reuses the browser HTTP cache for the uploaded cover.
    await expectLibraryCover(page, game, firstCover.url, firstColor);
    await page.screenshot({ path: info.outputPath("cover-cache-first.png") });
    await expectDetailCover(page, game.id, firstCover.url, firstColor);
    const firstEntries = observer.forPath(firstCover.url);
    expect(firstEntries.some((entry) => entry.fromCache)).toBe(true);

    // Replacing the cover mints a new immutable media ID so the browser displays the updated cover.
    const secondCover = await uploadCover(page, game.id, "cover-second.png", texturedPng(240, 336, secondColor, 0x55667788));
    expect(secondCover.id).not.toBe(firstCover.id);
    expect(secondCover.url).not.toBe(firstCover.url);
    await expect.poll(() => observer.forPath(secondCover.url).length).toBeGreaterThanOrEqual(1);
    const secondNetwork = observer.forPath(secondCover.url)[0]!;
    expect(secondNetwork.status).toBe(200);
    expect(secondNetwork.contentType).toBe("image/webp");
    expect(secondNetwork.vary).toContain("Accept");
    expect(secondNetwork.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);
    expect(secondNetwork.etag).toMatch(/^"opt-cover-opt-[0-9a-f]{64}"$/u);
    expect(secondNetwork.etag).not.toBe(firstNetwork.etag);

    await expectLibraryCover(page, game, secondCover.url, secondColor);
    await page.screenshot({ path: info.outputPath("cover-cache-replaced.png") });
    await expectDetailCover(page, game.id, secondCover.url, secondColor);
    const secondEntries = observer.forPath(secondCover.url);
    expect(secondEntries.some((entry) => entry.fromCache)).toBe(true);

    const retiredStatus = await page.evaluate(async (url) => {
      const response = await fetch(url, { cache: "no-store" });
      return response.status;
    }, firstCover.url);
    expect(retiredStatus).toBe(404);

    await info.attach("cover-cache-evidence", {
      body: JSON.stringify({ firstCover, secondCover, firstEntries, secondEntries, retiredStatus }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await observer.detach();
  }
}
