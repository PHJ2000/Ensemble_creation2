/** Opt-in, instrument-only headphone monitoring on the capture clock.
 * The microphone node never connects to these speakers. */
import { request } from "./hum-api.js";
import { clamp } from "./music-display.js";

export class Monitor {
  constructor(ctx) {
    this.ctx = ctx;
    this.key = null;
    this.contender = null;
    this.low = 0;
    this.hits = 0;
    this.clip = null;
    this.bank = null;
    this.token = 0;
    this.shift = null;
  }
  async prepare(id) {
    this.cancel();
    const token = this.token;
    this.abort = new AbortController();
    const response = await request(
      "monitor",
      { instrument: id },
      this.abort.signal,
    );
    const bytes = await response.arrayBuffer();
    if (token !== this.token || this.ctx.state === "closed") return false;
    const size = new DataView(bytes).getUint32(0, true);
    const { notes, rate } = JSON.parse(
      new TextDecoder().decode(new Uint8Array(bytes, 4, size)),
    );
    let cursor = 4 + size;
    this.bank = notes.map(([root, length, loop]) => {
      const buffer = this.ctx.createBuffer(1, length, rate);
      const pcm = new Int16Array(bytes, cursor, length);
      const dest = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) dest[i] = pcm[i] / 32768;
      cursor += length * 2;
      return { buffer, root, loop: loop / rate };
    });
    const values = this.bank.map((b) => b.root);
    this.min = Math.min(...values);
    this.max = Math.max(...values);
    return true;
  }
  cancel() {
    ++this.token;
    this.abort?.abort();
    this.release();
    this.bank = null;
    this.shift = null;
    this.contender = null;
    this.hits = 0;
  }
  release() {
    if (this.clip) {
      const { source, gain } = this.clip;
      const t = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setTargetAtTime(0, t, 0.018);
      source.stop(t + 0.09);
      this.clip = null;
    }
    this.key = null;
  }
  follow(midi, peak) {
    if (!this.bank) return;
    if (!Number.isFinite(midi) || peak < 0.007) {
      if (++this.low > 2) this.release();
      this.hits = 0;
      return;
    }
    this.low = 0;
    if (this.key !== null && Math.abs(midi - this.key) < 0.79) {
      this.hits = 0;
      if (this.clip)
        this.clip.source.detune.setTargetAtTime(
          (midi - this.key) * 48,
          this.ctx.currentTime,
          0.048,
        );
      return;
    }
    const key = Math.round(midi);
    if (this.contender !== key) {
      this.hits = 0;
      this.contender = key;
    }
    if (++this.hits < 2) return;
    this.hits = 0;
    this.release();
    // Lock register at the first stable note so adjacent pitches stay adjacent.
    if (this.shift === null) {
      const cost = (k) =>
        Math.max(0, this.min - key - k, key + k - this.max) * 3 +
        Math.abs(k) / 4;
      this.shift = [0, 12, -12, 24, -24, 36].sort(
        (a, b) => cost(a) - cost(b),
      )[0];
    }
    const target = key + this.shift;
    const patch = this.bank.reduce((best, s) =>
      Math.abs(s.root - target) < Math.abs(best.root - target) ? s : best,
    );
    const ctx = this.ctx;
    const source = ctx.createBufferSource(),
      gain = ctx.createGain();
    source.buffer = patch.buffer;
    source.playbackRate.value = 2 ** ((target - patch.root) / 12);
    if (patch.loop) {
      source.loop = true;
      source.loopStart = patch.loop;
      source.loopEnd = source.buffer.duration;
    }
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(
      clamp(0.34 + peak * 0.82, 0.34, 0.84),
      ctx.currentTime,
      0.006,
    );
    source.connect(gain).connect(ctx.destination);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    source.start();
    this.key = key;
    this.clip = { source, gain };
  }
}
