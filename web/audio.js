"use strict";
(() => {
  const rate = 22050;
  function pack(samples) {
    const view = new DataView(new ArrayBuffer(44 + 2 * samples.length));
    const chars = (at, text) =>
      [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    const u16 = (at, n) => view.setUint16(at, n, true);
    const u32 = (at, n) => view.setUint32(at, n, true);
    chars(0, "RIFF");
    u32(4, view.byteLength - 8);
    chars(8, "WAVEfmt ");
    u32(16, 16);
    u16(20, 1);
    u16(22, 1);
    u32(24, rate);
    u32(28, 2 * rate);
    u16(32, 2);
    u16(34, 16);
    chars(36, "data");
    u32(40, 2 * samples.length);
    for (let j = 0; j < samples.length; j++)
      view.setInt16(
        44 + 2 * j,
        Math.round(Math.min(1, Math.max(-1, samples[j])) * 32767),
        true,
      );
    let data = "";
    const bytes = new Uint8Array(view.buffer);
    for (let i = 0; i < bytes.length; i += 16384)
      data += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return {
      audio: btoa(data),
      blob: new Blob([bytes], { type: "audio/wav" }),
      samples,
    };
  }
  async function decode(blob, recording = false) {
    if (!blob?.size || blob.size > 16 * 1024 * 1024) throw Error("size");
    const ctx = new OfflineAudioContext(1, 1, rate);
    let buffer;
    try {
      buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    } catch {
      throw Error("wav");
    }
    if (buffer.duration < 0.3 || (!recording && buffer.duration > 30))
      throw Error("length");
    const mono = new Float32Array(Math.min(30 * rate, buffer.length));
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const chan = buffer.getChannelData(c);
      for (let i = 0; i < mono.length; i++)
        mono[i] += chan[i] / buffer.numberOfChannels;
    }
    return pack(mono);
  }
  function unpack(base64) {
    if (typeof base64 !== "string" || base64.length > 2097152)
      throw Error("settings");
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return new Blob([bytes], { type: "audio/wav" });
  }
  function download(blob, name) {
    const link = document.createElement("a");
    link.download = name.replace(/[\\/:*?"<>|]/g, "_");
    link.href = URL.createObjectURL(blob);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  class Recorder {
    constructor(update, ready, fail) {
      this.update = update;
      this.ready = ready;
      this.fail = fail;
      this.epoch = 0;
    }
    release() {
      this.stream?.getTracks().forEach((t) => t.stop());
      this.stream = this.rec = null;
      clearInterval(this.elapsed);
      clearTimeout(this.limit);
    }
    cancel() {
      ++this.epoch;
      if (this.rec?.state === "recording") this.rec.stop();
      this.release();
      this.update("idle");
    }
    stop() {
      if (this.rec?.state === "recording") {
        this.rec.stop();
        this.release();
        this.update("decoding");
      } else this.cancel();
    }
    async start() {
      const id = ++this.epoch;
      this.update("permission");
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          // Voice filters can erase a sustained fundamental or a quiet attack.
          // These are preferences so devices without a control still work.
          audio: {
            echoCancellation: { ideal: false },
            noiseSuppression: { ideal: false },
            autoGainControl: { ideal: false },
          },
          video: false,
        });
        if (id !== this.epoch) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        this.stream = stream;
        const recorder = (this.rec = new MediaRecorder(stream));
        const chunks = [];
        recorder.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        recorder.onstop = () => {
          if (id !== this.epoch) return;
          this.release();
          this.update("idle");
          this.ready(new Blob(chunks, { type: recorder.mimeType }));
        };
        recorder.onerror = () => {
          if (id === this.epoch) {
            this.cancel();
            this.fail("micError");
          }
        };
        recorder.start();
        const begin = performance.now();
        this.update("recording", 0);
        this.elapsed = setInterval(
          () =>
            this.update(
              "recording",
              Math.floor((performance.now() - begin) / 1000),
            ),
          200,
        );
        this.limit = setTimeout(() => this.stop(), 30000);
      } catch {
        if (id === this.epoch) {
          this.cancel();
          this.fail("micError");
        }
      }
    }
  }
  Object.assign(globalThis, {
    Sori: { pack, decode, unpack, download, Recorder, rate },
  });
})();
