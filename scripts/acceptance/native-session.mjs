import {parseArgs} from "node:util";
import {resolve} from "node:path";
import {mkdir, writeFile} from "node:fs/promises";
import readline from "node:readline";
import {chromium} from "../../web/node_modules/@playwright/test/index.mjs";
import {attachLifecycleTimeline} from "./lifecycle-timeline.mjs";
import {captureNativeCore, nativeMetrics} from "./native-product-driver.mjs";
import {installAcceptanceDiagnostics, reportAcceptanceFailure} from "./safe-diagnostics.mjs";

installAcceptanceDiagnostics({stage: "probe"});
const {values} = parseArgs({options: {
  url: {type: "string"}, core: {type: "string"}, output: {type: "string"},
  executable: {type: "string"}, "native-call": {type: "string", multiple: true},
}});
const start = new URL(values.url), core = new URL(values.core), output = resolve(values.output);
if (![start, core].every(url => ["http:", "https:"].includes(url.protocol) &&
    !url.username && !url.password && !url.search && !url.hash)) {
  throw new Error("ACCEPTANCE_URL_INVALID");
}
const nativeCalls = (values["native-call"] ?? []).map(Number);
if (nativeCalls.some(value => !Number.isSafeInteger(value) || value < 0)) {
  throw new Error("ACCEPTANCE_NATIVE_CALL_INVALID");
}
await mkdir(output, {recursive: true});
let browser, trace;
try {
  browser = await chromium.launch({headless: false,
    ...(values.executable ? {executablePath: values.executable} : {})});
  const context = await browser.newContext();
  trace = await attachLifecycleTimeline(context, {path: resolve(output, "timeline.jsonl"),
    coreModuleURL: core.href, nativeCalls});
  const page = await context.newPage();
  await page.goto(start.href);
  console.log("Use the normal login, details, game menus and input. Type snapshot or stop here.");
  const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
  process.once("SIGINT", () => input.close());
  browser.once("disconnected", () => input.close());
  let sequence = 0;
  for await (const command of input) {
    if (command === "stop") {break;}
    if (command !== "snapshot") {continue;}
    try {
      const found = await captureNativeCore(context, page, core.href);
      const state = found ? await nativeMetrics(page) : null;
      await writeFile(resolve(output, `snapshot-${++sequence}.json`), JSON.stringify(state, null, 2) + "\n");
      await trace.flush();
      console.log(JSON.stringify({stage: "checkpoint", status: "PASSED"}));
    } catch (error) {reportAcceptanceFailure(error, {stage: "checkpoint"});}
  }
  input.close();
  process.stdin.pause();
} catch (error) {
  reportAcceptanceFailure(error, {stage: "probe"}); process.exitCode = 1;
} finally {
  await browser?.close();
  if (trace) {await writeFile(resolve(output, "summary.json"), JSON.stringify(await trace.flush()) + "\n");}
}
