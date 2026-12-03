import {appendFile, mkdir} from "node:fs/promises";
import {dirname} from "node:path";
import {createHash} from "node:crypto";

const kinds = new Set(["document-init", "dom-ready", "load", "pagehide", "beforeunload", "unload",
  "frame-attached", "frame-navigated", "frame-detached", "navigation-requested", "navigation-document", "core-instrumented", "core-init-begin",
  "core-init-end", "core-dispose", "core-state", "native-call", "exception", "dev-refresh",
  "request", "input", "input-delivered", "checkpoint"]);
const hashes = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const routes = new Set(["blank", "detail", "play", "auth", "other"]);
const phases = new Set(["title", "dialogue", "save-load", "name-input", "other"]);
const controls = new Set(["Enter", "Escape", "stage", "text", "native-menu", "left-button", "right-button"]);
const operations = new Set(["run", "save"]);

// Do not accept arbitrary diagnostic strings, request/response bodies or errors.
export function lifecycleRecord(event) {
  if (!kinds.has(event?.kind)) {return null;}
  const record = {kind: event.kind};
  for (const key of ["doc", "canvasDoc", "runId", "saveId"]) {
    if (typeof event[key] === "string" && uuid.test(event[key])) {record[key] = event[key];}
  }
  for (const key of ["fingerprint", "dialogueHash", "sceneHash", "coreFingerprint"]) {
    if (typeof event[key] === "string" && hashes.test(event[key])) {record[key] = event[key];}
  }
  for (const key of ["core", "world", "gameFrame", "counter", "pc", "pendingNative", "version",
    "textLength", "browserAt", "status"]) {
    if (Number.isSafeInteger(event[key]) && event[key] >= 0) {record[key] = event[key];}
  }
  for (const key of ["connected", "progress", "hasGameSave", "failed", "trusted"]) {
    if (typeof event[key] === "boolean") {record[key] = event[key];}
  }
  if (routes.has(event.route)) {record.route = event.route;}
  if (phases.has(event.phase)) {record.phase = event.phase;}
  if (controls.has(event.control)) {record.control = event.control;}
  if (operations.has(event.operation)) {record.operation = event.operation;}
  if (["browser", "core", "probe", "development"].includes(event.origin)) {record.origin = event.origin;}
  if (["reload", "scriptInitiated", "anchorClick", "formSubmissionGet", "formSubmissionPost", "metaTagRefresh", "httpHeaderRefresh", "pageBlockInterstitial"].includes(event.reason)) {record.reason = event.reason;}
  if (["parser", "script", "preload", "other"].includes(event.initiator)) {record.initiator = event.initiator;}
  if (["CANVAS", "BODY", "INPUT", "TEXTAREA", "BUTTON", "HTML", "IFRAME", "OTHER"].includes(event.tag)) {
    record.tag = event.tag;
  }
  if (["GET", "POST", "PUT", "DELETE"].includes(event.method)) {record.method = event.method;}
  return record;
}

export function lifecycleWriter(path, {limit = 8000} = {}) {
  let queue = mkdir(dirname(path), {recursive: true}), sequence = 0, dropped = 0;
  return {
    record(event, frame = 0, parent = 0) {
      const safe = lifecycleRecord(event);
      if (!safe) {return;}
      if (sequence >= limit) {dropped++; return;}
      const row = {sequence: ++sequence, at: Date.now(), frame, parent, ...safe};
      queue = queue.then(() => appendFile(path, JSON.stringify(row) + "\n"));
    },
    async flush() {await queue; return {events: sequence, dropped};},
  };
}

export function lifecycleRoute(raw) {
  if (!raw || raw === "about:blank") {return "blank";}
  let path;
  try {path = new URL(raw).pathname;} catch {return "other";}
  return path.startsWith("/play/") ? "play" : path.startsWith("/games/") ? "detail" :
    path.startsWith("/login") ? "auth" : "other";
}

export async function attachLifecycleTimeline(context, {path, coreModuleURL, nativeCalls = [], onEvent}) {
  const writer = lifecycleWriter(path), frames = new WeakMap();
  let next = 0;
  const frameID = frame => {
    if (!frame) {return 0;}
    if (!frames.has(frame)) {frames.set(frame, ++next);}
    return frames.get(frame);
  };
  await context.exposeBinding("__retromLifecycleEvent", ({frame}, event) => {
    writer.record(event, frameID(frame), frameID(frame.parentFrame()));
    const safe = lifecycleRecord(event);
    if (safe) {onEvent?.(safe);}
  });
  const pageEvents = page => {
    void context.newCDPSession(page).then(async session => {
      session.on("Page.frameRequestedNavigation", event => writer.record({kind: "navigation-requested",
        reason: event.reason, route: lifecycleRoute(event.url)}, frameID(page.mainFrame())));
      session.on("Network.requestWillBeSent", event => {
        if (event.type !== "Document") {return;}
        const stack = event.initiator?.stack?.callFrames ?? [],
          development = stack.some(frame => /hot-reloader|webpack-hmr|hot-dev-client|react-refresh/.test(frame.url));
        writer.record({kind: "navigation-document", route: lifecycleRoute(event.request.url),
          initiator: event.initiator?.type, origin: development ? "development" : "browser"}, frameID(page.mainFrame()));
      });
      await session.send("Page.enable"); await session.send("Network.enable");
    }).catch(() => writer.record({kind: "exception", origin: "probe", failed: true}));
    page.on("console", message => {
      const text = message.text();
      if (message.type() === "error" || /^\[Fast Refresh\]|\bHMR\b/.test(text)) {
        writer.record({kind: message.type() === "error" ? "exception" : "dev-refresh",
          fingerprint: createHash("sha256").update(text).digest("hex")}, frameID(page.mainFrame()));
      }
    });
    for (const [name, kind] of [["frameattached", "frame-attached"],
      ["framenavigated", "frame-navigated"], ["framedetached", "frame-detached"]]) {
      page.on(name, frame => writer.record({kind, route: lifecycleRoute(frame.url())},
        frameID(frame), frameID(frame.parentFrame())));
    }
  };
  context.on("page", pageEvents);
  for (const page of context.pages()) {pageEvents(page);}
  await context.addInitScript(browserLifecycleProbe, {coreModuleURL, nativeCalls});
  return writer;
}

// Serialized by addInitScript; this function deliberately has no Node closure.
export function browserLifecycleProbe({coreModuleURL, nativeCalls = []}) {
  if (globalThis.__retromLifecycleDocument) {return;}
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  const doc = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  Object.defineProperty(globalThis, "__retromLifecycleDocument", {value: doc});
  const emit = (kind, data = {}) => {
    try {
      void globalThis.__retromLifecycleEvent({kind, doc, browserAt: Date.now(), ...data}).catch(() => {});
    } catch { /* A destroyed document must not fail the player's operation. */ }
  };
  const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(text))), b => b.toString(16).padStart(2, "0")).join("");
  emit("document-init");
  for (const [name, kind] of [["DOMContentLoaded", "dom-ready"], ["load", "load"],
    ["pagehide", "pagehide"], ["beforeunload", "beforeunload"], ["unload", "unload"]]) {
    addEventListener(name, () => emit(kind));
  }
  const exception = (error, origin = "browser") => {
    // Hash in the browser. No message, stack, URL or game text crosses the binding.
    void hash(String(error?.message ?? "") + String(error?.stack ?? ""))
      .then(fingerprint => emit("exception", {fingerprint, failed: true, origin}));
  };
  addEventListener("error", event => exception(event.error));
  addEventListener("unhandledrejection", event => exception(event.reason));
  const inputTag = target => ["CANVAS", "BODY", "INPUT", "TEXTAREA", "BUTTON", "HTML", "IFRAME"]
    .includes(target?.tagName) ? target.tagName : "OTHER";
  addEventListener("keydown", event => {
    if (["Enter", "Escape"].includes(event.key)) {
      emit("input-delivered", {control: event.key, trusted: event.isTrusted, tag: inputTag(event.target)});
    }
  }, true);
  addEventListener("mousedown", event => {
    if (event.button === 0 || event.button === 2) {
      emit("input-delivered", {control: event.button === 0 ? "left-button" : "right-button",
        trusted: event.isTrusted, tag: inputTag(event.target)});
    }
  }, true);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function (input, options) {
    const pending = originalFetch.call(this, input, options);
    let url;
    try {url = new URL(typeof input === "string" ? input : input.url, location.href);} catch {return pending;}
    const operation = /^\/api\/v1\/runs(?:\/|$)/.test(url.pathname) ? "run" :
      /^\/api\/v1\/saves(?:\/|$)/.test(url.pathname) ? "save" : null;
    if (operation) {
      const method = options?.method ?? input?.method ?? "GET";
      void pending.then(async response => {
        const data = {operation, method, status: response.status};
        if (response.ok && method !== "GET" && response.status !== 204) {
          try {
            const body = await response.clone().json();
            if (operation === "run") {
              data.runId = body.id; data.coreFingerprint = body.extinfo?.coreFingerprint;
            } else {data.saveId = body.id; data.version = body.version;}
          } catch { /* A non-JSON response still has a useful status. */ }
        }
        emit("request", data);
      }, () => emit("request", {operation, method, status: 0, failed: true}));
    }
    return pending;
  };
  // Retrom's native adapter creates its Core in the host realm and places the
  // canvas in a same-origin blank frame. Frame documents need lifecycle events,
  // not another eager import of the full engine.
  if (window.top !== window || !/^https?:$/.test(location.protocol) ||
      !/^\/(?:games|play|admin\/reviews)(?:\/|$)/.test(location.pathname)) {return;}
  const cores = new WeakMap(), worlds = new WeakMap(), references = new WeakMap(), live = new Set();
  let nextCore = 0, nextWorld = 0;
  const coreID = engine => {
    if (!cores.has(engine)) {
      const reference = new WeakRef(engine);
      cores.set(engine, ++nextCore); references.set(engine, reference); live.add(reference);
    }
    return cores.get(engine);
  };
  const sample = async engine => {
    const world = engine.world;
    if (world && !worlds.has(world)) {worlds.set(world, ++nextWorld);}
    const stack = engine.status().stack ?? [],
      phase = stack.some(s => /inputtxt#/i.test(s)) ? "name-input" :
        stack.some(s => /saveload#/i.test(s)) ? "save-load" :
          stack.some(s => /meswnd#/i.test(s)) ? "dialogue" :
            stack.some(s => /title|ttlflow/i.test(s)) ? "title" : "other";
    const tasks = [...(world?.runtime?.scheduler.tasks.values() ?? [])],
      task = tasks.find(t => /sscript/i.test(t.name)),
      scene = [...(world?.runtime?.handles.records.values() ?? [])]
        .find(r => r.value?.reader)?.value,
      last = scene?.history?.path?.at(-1),
      text = [...(world?.objects.objects.values() ?? [])].map(r => r.implementation.text).filter(Boolean)
        .map(t => t.source || new TextDecoder(engine.narrowEncoding === "gbk" ? "gbk" : "shift_jis")
          .decode(Uint8Array.from((t.sourceEvents ?? []).flatMap(event =>
            event.kind === "append" ? [...event.bytes].filter(byte => byte !== 255) : []))))
        .filter(Boolean).join("\n"),
      save = engine.gameSaveStatus();
    const data = {core: coreID(engine), world: world ? worlds.get(world) : 0,
      gameFrame: world?.frame ?? 0, connected: !!engine.canvas?.isConnected, phase,
      pc: task?.machine.pc ?? 0, pendingNative: task?.machine.waiting?.native ?? 0,
      counter: last?.value ?? 0, sceneHash: await hash(last?.scene ?? ""),
      dialogueHash: await hash(text), textLength: text.length, progress: !!save.progress,
      failed: engine.mode === "error"};
    try {data.canvasDoc = engine.canvas.ownerDocument.defaultView.__retromLifecycleDocument;} catch { /* Detached or foreign document. */ }
    return data;
  };
  void import(coreModuleURL).then(({CatSystem2}) => {
    const proto = CatSystem2.prototype, initialize = proto.initialize, dispose = proto.dispose;
    proto.initialize = function (...args) {
      emit("core-init-begin", {core: coreID(this), hasGameSave: !!args[0]?.gameSave});
      const result = initialize.apply(this, args);
      void Promise.resolve(result).then(async () => {
        try {emit("core-init-end", await sample(this));} catch (error) {exception(error, "probe");}
      }, error => exception(error, "core"));
      return result;
    };
    proto.dispose = function (...args) {
      emit("core-dispose", {core: coreID(this)}); live.delete(references.get(this));
      return dispose.apply(this, args);
    };
    emit("core-instrumented");
    if (nativeCalls.length) {
      void import(new URL("./native/runtime.mjs", coreModuleURL)).then(({NativeRuntime}) => {
        const native = NativeRuntime.prototype.native;
        NativeRuntime.prototype.native = function (table, id, args, machine, ...rest) {
          if (table === "main" && nativeCalls.includes(id)) {
            emit("native-call", {pendingNative: id, pc: machine?.pc ?? 0});
          }
          return native.call(this, table, id, args, machine, ...rest);
        };
      }, error => exception(error, "probe"));
    }
  }, error => exception(error, "probe"));
  let sampling = false;
  const previous = new Map();
  setInterval(async () => {
    if (sampling) {return;}
    sampling = true;
    try {
      for (const weak of live) {
        const engine = weak.deref();
        if (!engine) {live.delete(weak); continue;}
        const data = await sample(engine), key = JSON.stringify({...data, gameFrame: 0});
        if (previous.get(data.core) !== key) {previous.set(data.core, key); emit("core-state", data);}
      }
    } catch (error) {exception(error, "probe");} finally {sampling = false;}
  }, 100);
}
