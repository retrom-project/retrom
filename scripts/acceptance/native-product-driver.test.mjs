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
