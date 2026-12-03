// Read-only observation for the supplied native core. No game or voice identity
// selects behavior, and neither PCM samples nor dialogue leave the browser.
export async function installSpeechObserver(page, coreAssetRoot) {
  await page.evaluate(async root => {
    if (globalThis.__retromSpeechObservation) {return;}
    const state = {descriptors: [], pcm: [], sources: [], resources: []}, pending = new Set(),
      byName = new Map(), sourceRecords = new WeakMap();
    Object.defineProperty(globalThis, "__retromSpeechObservation", {value: state});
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
      follow(Promise.resolve(result).then(pcm => {row.frames = pcm?.pcm16.length ?? 0;},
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
      register = AudioMixer.prototype.registerNativePCM, start = AudioMixer.prototype.startSource;
    let activeSpeech;
    AudioMixer.prototype.registerNativePCM = function (name, pcm) {
      const result = register.call(this, name, pcm), row = {id: state.pcm.length + 1,
        at: performance.now(), sampleRate: pcm.sampleRate, channels: pcm.channels,
        frames: pcm.pcm16.length, min: pcm.pcm16.reduce((a, b) => Math.min(a, b), 32767),
        max: pcm.pcm16.reduce((a, b) => Math.max(a, b), -32768),
        descriptor: state.descriptors.at(-1)?.id};
      state.pcm.push(row); byName.set(name, row);
      follow(hash(pcm.pcm16).then(value => {row.sha256 = value;}));
      return result;
    };
    AudioMixer.prototype.startSource = function (channel) {
      const previous = activeSpeech;
      activeSpeech = channel.file?.startsWith("\0native-speech:")
        ? {pcm: byName.get(channel.file)?.id, context: this.context, mode: channel.sourceMode} : null;
      try {return start.call(this, channel);} finally {activeSpeech = previous;}
    };
    const sourceStart = AudioBufferSourceNode.prototype.start,
      sourceStop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const result = sourceStart.apply(this, args);
      if (activeSpeech?.pcm) {
        const owner = activeSpeech, row = {id: state.sources.length + 1, pcm: owner.pcm,
          mode: owner.mode, start: owner.context.currentTime, wallStart: performance.now(),
          scheduled: args[0] ?? owner.context.currentTime, offset: args[1] ?? 0,
          frames: this.buffer.length, sampleRate: this.buffer.sampleRate,
          rate: this.playbackRate.value, loop: this.loop};
        state.sources.push(row); sourceRecords.set(this, {row, context: owner.context});
        this.addEventListener("ended", () => {
          row.ended = owner.context.currentTime; row.wallEnded = performance.now();
        }, {once: true});
      }
      return result;
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      const result = sourceStop.apply(this, args), known = sourceRecords.get(this);
      if (known && known.row.stopped === undefined) {
        known.row.stopped = known.context.currentTime; known.row.wallStopped = performance.now();
      }
      return result;
    };
  }, coreAssetRoot);
}

export async function speechObservation(page) {
  return page.evaluate(() => globalThis.__retromSpeechFlush());
}
