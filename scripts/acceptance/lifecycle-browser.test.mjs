import assert from "node:assert/strict";
import test from "node:test";
import {createServer} from "node:http";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium} from "../../web/node_modules/@playwright/test/index.mjs";
import {attachLifecycleTimeline} from "./lifecycle-timeline.mjs";

test("the external timeline survives a real document replacement and captures trusted iframe input", async () => {
  const fixture = `export class CatSystem2 {
    constructor(){this.canvas=document.createElement('canvas');document.body.append(this.canvas);
      this.world={frame:0,runtime:{scheduler:{tasks:new Map()},handles:{records:new Map()}},objects:{objects:new Map()}};}
    initialize(){return Promise.resolve();} dispose(){} status(){return {stack:['title#WAIT']};}
    gameSaveStatus(){return {progress:false};}
  }`;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", request.url === "/engine.mjs" ? "text/javascript" : "text/html");
    response.end(request.url === "/engine.mjs" ? fixture : "<body></body>");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const root = `http://127.0.0.1:${server.address().port}`, directory = await mkdtemp(join(tmpdir(), "retrom-lifecycle-")),
    browser = await chromium.launch({headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {})});
  let trace;
  try {
    const context = await browser.newContext(), events = [];
    trace = await attachLifecycleTimeline(context, {path: join(directory, "trace.jsonl"), coreModuleURL: root + "/engine.mjs",
      onEvent: event => events.push(event)});
    const page = await context.newPage();
    const wait = async predicate => {for (let n = 0; n < 100 && !predicate(); n++) {await page.waitForTimeout(20);} assert(predicate());};
    await page.goto(root + "/games/fixture");
    await wait(() => events.some(e => e.kind === "core-instrumented"));
    await page.evaluate(async root => {
      const {CatSystem2} = await import(root + "/engine.mjs");
      globalThis.fixtureEngine = new CatSystem2(); await fixtureEngine.initialize({gameSave: []});
      const iframe = document.createElement("iframe"); document.body.append(iframe);
      iframe.contentDocument.body.innerHTML = '<button style="width:100px;height:40px">fixture</button>';
    }, root);
    await page.frameLocator("iframe").getByRole("button").click();
    await wait(() => events.some(e => e.kind === "input-delivered" && e.trusted));
    await page.reload();
    await wait(() => events.filter(e => e.kind === "core-instrumented").length === 2);
    await page.evaluate(async root => {const {CatSystem2} = await import(root + "/engine.mjs"); globalThis.fixtureEngine = new CatSystem2(); await fixtureEngine.initialize();}, root);
    await wait(() => events.filter(e => e.kind === "core-init-end").length === 2);
    await trace.flush();
    const rows = (await readFile(join(directory, "trace.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(new Set(rows.filter(e => e.kind === "core-init-begin").map(e => e.doc)).size, 2);
    assert(rows.some(e => e.kind === "unload"));
    assert(rows.some(e => e.kind === "navigation-document" && e.route === "detail"));
    assert(rows.some(e => e.kind === "frame-detached"));
    assert(rows.some(e => e.kind === "input-delivered" && e.parent !== 0 && e.trusted));
  } finally {
    await browser.close(); await trace?.flush(); await new Promise(resolve => server.close(resolve));
    await rm(directory, {recursive: true, force: true});
  }
});
