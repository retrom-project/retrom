import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {lifecycleRecord, lifecycleRoute, lifecycleWriter} from "./lifecycle-timeline.mjs";

test("new frame URLs and navigation credentials reduce to a route category", () => {
  assert.equal(lifecycleRoute(""), "blank");
  assert.equal(lifecycleRoute("about:blank"), "blank");
  assert.equal(lifecycleRoute("https://user:FAKE_PRIVATE@example.test/play/run?token=FAKE#secret"), "play");
  assert.equal(lifecycleRoute("invalid"), "other");
});

test("lifecycle diagnostics omit arbitrary request, save, exception and dialogue content", () => {
  const fake = "FAKE_PRIVATE_VALUE_DO_NOT_LOG";
  assert.deepEqual(lifecycleRecord({kind: "core-state", phase: "dialogue", gameFrame: 8,
    dialogueHash: "a".repeat(64), cookie: fake, text: fake, stack: fake,
    headers: {Authorization: fake}, save: new Uint8Array(3)}),
  {kind: "core-state", dialogueHash: "a".repeat(64), gameFrame: 8, phase: "dialogue"});
  assert.equal(lifecycleRecord({kind: fake}), null);
  assert.deepEqual(lifecycleRecord({kind: "navigation-document", initiator: "script", origin: "development",
    url: fake, request: {headers: {Cookie: fake}}, reason: fake}),
  {kind: "navigation-document", origin: "development", initiator: "script"});
  assert.deepEqual(lifecycleRecord({kind: "exception", fingerprint: "b".repeat(64), message: fake}),
    {kind: "exception", fingerprint: "b".repeat(64)});
});

test("one external writer retains document generations and frame replacements in order", async () => {
  const directory = await mkdtemp(join(tmpdir(), "retrom-lifecycle-")), path = join(directory, "trace.jsonl");
  try {
    const writer = lifecycleWriter(path);
    writer.record({kind: "document-init", doc: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}, 1);
    writer.record({kind: "core-init-begin", core: 1}, 1);
    writer.record({kind: "frame-detached"}, 1);
    writer.record({kind: "document-init", doc: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}, 2);
    writer.record({kind: "core-init-begin", core: 1}, 2);
    assert.deepEqual(await writer.flush(), {events: 5, dropped: 0});
    const rows = (await readFile(path, "utf8")).trim().split("\n").map(JSON.parse);
    assert.deepEqual(rows.map(r => r.sequence), [1, 2, 3, 4, 5]);
    assert.equal(rows[0].doc, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    assert.equal(rows[3].doc, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
    assert.equal(rows[4].frame, 2);
  } finally {await rm(directory, {recursive: true, force: true});}
});
