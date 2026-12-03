import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import test from "node:test";
import {acceptanceDiagnostic, reportAcceptanceFailure} from "./safe-diagnostics.mjs";

const fake = "FAKE_PRIVATE_VALUE_DO_NOT_LOG";
const sensitive = new Error([
  `Authorization: Bearer ${fake}`, `Cookie: retrom_session=${fake}`,
  `Set-Cookie: retrom_session=${fake}`, `X-Retrom-Csrf: ${fake}`,
  `https://user:${fake}@example.test/path?password=${fake}#token=${fake}`,
].join("\n"));

test("Node request and browser same-origin failures share a metadata-only outlet", () => {
  for (const error of [sensitive, {message: sensitive.message, stack: sensitive.stack}]) {
    const output = [];
    reportAcceptanceFailure(error, {stage: "assets", method: "GET", status: 403,
      headers: {authorization: fake}, params: {token: fake}, body: fake,
      dialogue: fake, save: Uint8Array.of(1, 2, 3)}, line => output.push(line));
    assert.deepEqual(output, ['{"stage":"assets","method":"GET","status":403}']);
    assert.equal(output.join("").includes(fake), false);
  }
});

test("arbitrary phase/method/status values and exception properties never enter diagnostics", () => {
  const error = {get message() {throw new Error("must not inspect raw errors");}};
  const output = [];
  reportAcceptanceFailure(error, {stage: `launch?token=${fake}`, method: fake, status: fake},
    line => output.push(line));
  assert.deepEqual(output, ['{"stage":"unknown","status":"ERROR"}']);
  assert.deepEqual(acceptanceDiagnostic({stage: "session-revocation", method: "POST", status: 204}),
    {stage: "session-revocation", method: "POST", status: 204});
});

test("uncaught standalone failures do not print Playwright request headers", () => {
  const url = new URL("./safe-diagnostics.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import {installAcceptanceDiagnostics} from ${JSON.stringify(url)};` +
    `installAcceptanceDiagnostics({stage:'auth',method:'POST'});` +
    `throw new Error(${JSON.stringify(sensitive.message)});`], {encoding: "utf8"});
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.equal(child.stderr.trim(), '{"stage":"auth","method":"POST","status":"ERROR"}');
});
