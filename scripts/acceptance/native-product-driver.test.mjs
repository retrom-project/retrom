import assert from "node:assert/strict";
import test from "node:test";
import {chromium} from "../../web/node_modules/@playwright/test/index.mjs";
import {nativeCanvasAttached} from "./native-product-driver.mjs";

test("a canvas in a removed iframe cannot remain the current input target", async () => {
  const browser = await chromium.launch({headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?
      {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {})});
  try {
    const page = await browser.newPage();
    await page.setContent("<iframe></iframe>");
    await page.evaluate(() => {
      const frame = document.querySelector("iframe"), canvas = frame.contentDocument.createElement("canvas");
      frame.contentDocument.body.append(canvas);
      globalThis.retainedCanvas = canvas;
    });
    const expression = `(${nativeCanvasAttached})(globalThis.retainedCanvas)`;
    assert.equal(await page.evaluate(expression), true);
    await page.evaluate(() => document.querySelector("iframe").remove());
    assert.equal(await page.evaluate(expression), false);
    await page.setContent("<canvas></canvas>");
    assert.equal(await page.evaluate(`(${nativeCanvasAttached})(document.querySelector('canvas'))`), true);
  } finally {await browser.close();}
});

test("native text event bytes contribute to dialogue hashes when no source string exists", async () => {
  const {nativeMetrics} = await import("./native-product-driver.mjs");
  const browser = await chromium.launch({headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?
      {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {})});
  try {
    const page = await browser.newPage();
    await page.route("http://localhost/fixture", route => route.fulfill({contentType: "text/html", body: "<body></body>"}));
    await page.goto("http://localhost/fixture");
    await page.evaluate(() => {
      const engine = {mode: "running", narrowEncoding: "cp932", status: () => ({stack: []}),
        gameSaveStatus: () => ({progress: false, revision: "0", slotRevision: "0"}),
        nativeStorage: {store: {records: new Map()}}, world: {frame: 1,
          configuration: {fields: {}}, runtime: {scheduler: {tasks: new Map()}, handles: {records: new Map()}},
          objects: {objects: new Map([[1, {implementation: {text: {sourceEvents:
            [{kind: "append", bytes: Uint8Array.of(0x82, 0xa0)}]}}}]])}}};
      globalThis.authoredEngine = engine;
      globalThis.__retromAcceptanceCore = new WeakRef(engine);
    });
    const a = await nativeMetrics(page);
    await page.evaluate(() => {authoredEngine.world.objects.objects.get(1).implementation.text.sourceEvents[0].bytes[1] = 0xa2;});
    const b = await nativeMetrics(page);
    assert.equal(a.textLength, 1); assert.equal(b.textLength, 1);
    assert.notEqual(a.textHash, b.textHash);
    assert.equal(Object.hasOwn(a, "text"), false);
  } finally {await browser.close();}
});
