// A node can stay connected to an orphan iframe's Document after that iframe
// leaves the host. Check the complete document chain before targeting input.
export function nativeCanvasAttached(canvas) {
  if (!canvas?.isConnected) {return false;}
  try {
    let owner = canvas.ownerDocument;
    for (let depth = 0; depth < 8; depth++) {
      if (owner === document) {return true;}
      const frame = owner.defaultView?.frameElement;
      if (!frame?.isConnected || owner.defaultView.closed) {return false;}
      owner = frame.ownerDocument;
    }
  } catch { /* Foreign or destroyed browsing context. */ }
  return false;
}

export async function captureNativeCore(context, page, coreModuleURL) {
  const cdp = await context.newCDPSession(page);
  let prototype, objects;
  try {
    prototype = (await cdp.send("Runtime.evaluate", {
      expression: `import(${JSON.stringify(coreModuleURL)}).then(m=>m.CatSystem2.prototype)`,
      awaitPromise: true,
    })).result.objectId;
    objects = (await cdp.send("Runtime.queryObjects", {prototypeObjectId: prototype})).objects.objectId;
    const result = await cdp.send("Runtime.callFunctionOn", {objectId: objects,
      functionDeclaration: `function(){const attached=${nativeCanvasAttached};` +
        "const found=this.filter(e=>attached(e.canvas)).at(-1);" +
        "globalThis.__retromAcceptanceCore=found?new WeakRef(found):undefined;" +
        "return {found:!!found};}", returnByValue: true});
    return result.result.value.found;
  } finally {
    if (objects) {await cdp.send("Runtime.releaseObject", {objectId: objects});}
    if (prototype) {await cdp.send("Runtime.releaseObject", {objectId: prototype});}
    await cdp.detach();
  }
}

export async function nativeMetrics(page) {
  return page.evaluate(async () => {
    const engine = globalThis.__retromAcceptanceCore?.deref();
    if (!engine?.world?.runtime) {return null;}
    const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
      new TextEncoder().encode(text))), b => b.toString(16).padStart(2, "0")).join("");
    const world = engine.world, stack = engine.status().stack,
      task = [...world.runtime.scheduler.tasks.values()].find(t => /sscript/i.test(t.name)),
      reader = [...world.runtime.handles.records.values()].find(r => r.value?.reader)?.value,
      last = reader?.history?.path?.at(-1),
      text = [...world.objects.objects.values()].map(r => r.implementation.text).filter(Boolean)
        .map(t => t.source || new TextDecoder(engine.narrowEncoding === "gbk" ? "gbk" : "shift_jis")
          .decode(Uint8Array.from((t.sourceEvents ?? []).flatMap(event =>
            event.kind === "append" ? [...event.bytes].filter(byte => byte !== 255) : []))))
        .filter(Boolean).join("\n"),
      settings = world.configuration.fields?.tts, frame = world.frame,
      pc = task?.machine.pc, pendingNative = task?.machine.waiting?.native;
    return {mode: engine.mode, profile: engine.nativeProfile, frame,
      title: stack.some(s => /title|ttlflow/i.test(s)),
      dialogue: stack.some(s => /meswnd#/i.test(s)),
      saveLoad: stack.some(s => /saveload#/i.test(s)),
      confirmation: stack.some(s => /^conf(?:irm)?#/i.test(s)),
      nameInput: stack.some(s => /inputtxt#/i.test(s)),
      textHash: await hash(text), textLength: text.length,
      sceneHash: await hash(last?.scene ?? ""), counter: last?.value ?? 0,
      pc, pendingNative,
      save: engine.gameSaveStatus(),
      nativeFileCount: engine.nativeStorage.store.records.size,
      tts: {enabled: !!world.sound?.speech?.enabled,
        selected: settings?.id, speed: settings?.speed, pitch: settings?.tone}};
  });
}

export async function nativeButtonPoint(page, key) {
  return page.evaluate(key => {
    const engine = globalThis.__retromAcceptanceCore?.deref();
    for (const player of engine?.pointerPlayers() ?? []) {
      const object = player.root?.byKey.get(key);
      if (!object?.enable || !player.root.placement(object).shown) {continue;}
      const input = engine.world.inputFor(player.root.runtimeID), region = input?.get(object.nativeInputTaskID);
      if (!region?.enabled) {continue;}
      const [left, top, right, bottom] = region.bounds, rect = engine.canvas.getBoundingClientRect();
      let dx = 0, dy = 0, owner = engine.canvas.ownerDocument;
      while (owner !== document) {
        const frame = owner.defaultView?.frameElement;
        if (!frame?.isConnected) {throw new Error("DETACHED_NATIVE_CANVAS");}
        const parent = frame.getBoundingClientRect(); dx += parent.x; dy += parent.y;
        owner = frame.ownerDocument;
      }
      for (const x of [.5, .25, .75, .1, .9]) {
        for (const y of [.5, .25, .75, .1, .9]) {
          const point = [left + (right - left) * x, top + (bottom - top) * y],
            hit = input.ordered().find(r => r.enabled && r.hoverEnabled &&
              (r.alpha ? input.alphaHit(r, ...point) : input.hit(r, false, point)));
          if (hit === region) {
            return {x: dx + rect.x + point[0] * rect.width / engine.game.width,
              y: dy + rect.y + point[1] * rect.height / engine.game.height};
          }
        }
      }
    }
    return null;
  }, key);
}

export async function clickNativeButton(page, key, {timeout = 90000} = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const point = await nativeButtonPoint(page, key);
    if (point) {
      await page.mouse.move(point.x, point.y); await page.waitForTimeout(100);
      await page.mouse.down(); await page.waitForTimeout(100); await page.mouse.up();
      await page.waitForTimeout(300); return;
    }
    await page.waitForTimeout(100);
  }
  throw new Error("NATIVE_BUTTON_NOT_READY");
}
