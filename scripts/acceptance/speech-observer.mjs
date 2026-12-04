// Read-only observation for the supplied native core. No game or voice identity
// selects behavior, and neither PCM samples nor dialogue leave the browser.
export async function installSpeechObserver(page, coreAssetRoot) {
  await page.evaluate(async root => {
    if (globalThis.__retromSpeechObservation) {return;}
    const state = {descriptors: [], pcm: [], sources: [], resources: []}, pending = new Set(),
      byName = new Map(), pcmOwners = new WeakMap();
    Object.defineProperty(globalThis, "__retromSpeechObservation", {value: state});
    Object.defineProperty(globalThis, "__retromSpeechPCMNames", {value: byName});
    const hash = bytes => crypto.subtle.digest("SHA-256", bytes).then(buffer =>
      Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, "0")).join(""));
    const follow = promise => {
      pending.add(promise);
      void promise.catch(() => {}).finally(() => pending.delete(promise));
    };
    globalThis.__retromSpeechFlush = async () => {await Promise.allSettled([...pending]); return state;};
    const {NativeTextToSpeech} = await import(root + "src/native/text-to-speech.mjs"),
      synthesize = NativeTextToSpeech.prototype.synthesize;
    NativeTextToSpeech.prototype.synthesize = function (descriptor) {
      const row = {id: state.descriptors.length + 1, at: performance.now(), textLength: descriptor.text.length,
        speed: descriptor.speed, pitch: descriptor.pitch, volume: descriptor.volume};
      state.descriptors.push(row);
      follow(hash(new TextEncoder().encode(descriptor.text)).then(value => {row.textHash = value;}));
      const result = synthesize.call(this, descriptor);
      follow(Promise.resolve(result).then(pcm => {
        row.frames = pcm?.pcm16.length ?? 0;
        if (pcm?.pcm16) {pcmOwners.set(pcm.pcm16, row.id);}
      },
        () => {row.failed = true;}));
      return result;
    };
    const {GameFiles} = await import(root + "src/files.mjs");
    for (const method of ["read", "readLoose"]) {
      const original = GameFiles.prototype[method];
      if (typeof original !== "function") {continue;}
      GameFiles.prototype[method] = function (name, ...args) {
        const result = original.call(this, name, ...args),
          category = /\.htsvoice$/i.test(name) ? "model" :
            /(?:^|[\\/])dic[\\/]/i.test(name) ? "dictionary" : null;
        if (category) {
          const row = {category, at: performance.now()};
          state.resources.push(row);
          follow(Promise.resolve(result).then(bytes => {
            row.bytes = bytes?.length ?? 0;
            if (category === "model" && bytes) {
              return hash(bytes).then(value => {row.sha256 = value;});
            }
          }, () => {row.failed = true;}));
        }
        return result;
      };
    }
    const {AudioMixer} = await import(root + "src/audio.mjs"),
      register = AudioMixer.prototype.registerNativePCM;
    AudioMixer.prototype.registerNativePCM = function (name, pcm) {
      const result = register.call(this, name, pcm), row = {id: state.pcm.length + 1,
        at: performance.now(), sampleRate: pcm.sampleRate, channels: pcm.channels,
        frames: pcm.pcm16.length, min: pcm.pcm16.reduce((a, b) => Math.min(a, b), 32767),
        max: pcm.pcm16.reduce((a, b) => Math.max(a, b), -32768),
        descriptor: pcmOwners.get(pcm.pcm16)};
      state.pcm.push(row); byName.set(name, row);
      follow(hash(pcm.pcm16).then(value => {row.sha256 = value;}));
      return result;
    };
  }, coreAssetRoot);
  await installSpeechSourceObserver(page, coreAssetRoot);
}

// The audio context may belong to the canvas iframe's realm. Observe the actual
// Source instances it creates instead of the host window's WebAudio prototype.
export async function installSpeechSourceObserver(page, coreAssetRoot) {
  await page.evaluate(async root => {
    const state = globalThis.__retromSpeechObservation;
    if (!state || state.sourceProbeInstalled) {return;}
    state.sourceProbeInstalled = true; state.sourceProbeAt = performance.now();
    state.sourceProbeFailures = 0;
    const {AudioMixer} = await import(root + "src/audio.mjs");
    let names = globalThis.__retromSpeechPCMNames;
    if (!names) {
      // Permit attaching the source probe to an already observed running case.
      names = new Map();
      const register = AudioMixer.prototype.registerNativePCM;
      AudioMixer.prototype.registerNativePCM = function (name, pcm) {
        const result = register.call(this, name, pcm);
        names.set(name, state.pcm.at(-1)); return result;
      };
    }
    const start = AudioMixer.prototype.startSource;
    AudioMixer.prototype.startSource = function (channel) {
      const pcm = names.get(channel.file);
      if (!pcm || !channel.file?.startsWith("\0native-speech:")) {return start.call(this, channel);}
      const context = this.context, create = context.createBufferSource,
        own = Object.getOwnPropertyDescriptor(context, "createBufferSource");
      try {
        Object.defineProperty(context, "createBufferSource", {configurable: true, writable: true,
          value: function (...args) {
            const source = create.apply(this, args), originalStart = source.start,
              originalStop = source.stop;
            let row;
            source.start = function (...values) {
              const result = originalStart.apply(this, values);
              row = {id: state.sources.length + 1, pcm: pcm.id, mode: channel.sourceMode,
                start: context.currentTime, wallStart: performance.now(),
                scheduled: values[0] ?? context.currentTime, offset: values[1] ?? 0,
                frames: this.buffer.length, sampleRate: this.buffer.sampleRate,
                rate: this.playbackRate.value, loop: this.loop};
              state.sources.push(row);
              this.addEventListener("ended", () => {
                row.ended = context.currentTime; row.wallEnded = performance.now();
              }, {once: true});
              return result;
            };
            source.stop = function (...values) {
              const result = originalStop.apply(this, values);
              if (row && row.stopped === undefined) {
                row.stopped = context.currentTime; row.wallStopped = performance.now();
              }
              return result;
            };
            return source;
          }});
      } catch {
        state.sourceProbeFailures++;
        return start.call(this, channel);
      }
      try {return start.call(this, channel);} finally {
        if (own) {Object.defineProperty(context, "createBufferSource", own);}
        else {delete context.createBufferSource;}
      }
    };
  }, coreAssetRoot);
}

export async function speechObservation(page) {
  return page.evaluate(() => globalThis.__retromSpeechFlush());
}
