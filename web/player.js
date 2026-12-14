/** Web Audio transport. Synthesized stems share a sample clock and start together.
 * Guide notes are scheduled in a short lookahead window to keep edits responsive. */
const tones = {
  lead: [1, 0.2, 0.26, 0.03, 0.07],
  harmony: [1, 0.26, 0.03],
  strings: [1, 0.34, 0.28, 0.09, 0.1],
  bass: [1, 0.42, 0.2],
  winds: [1, 0.15, 0.05],
  brass: [1, 0.5, 0.25, 0.12],
  piano: [1, 0.55, 0.25, 0.14],
  harp: [1, 0.38, 0.16, 0.12, 0.05],
  gugak: [1, 0.33, 0.22, 0.12],
  drums: [1, 0.3, 0.2],
};
const levels = {
  lead: 0.128,
  harmony: 0.052,
  strings: 0.045,
  bass: 0.064,
  winds: 0.046,
  brass: 0.039,
  piano: 0.063,
  harp: 0.043,
  gugak: 0.067,
  drums: 0.07,
};
export function softLimit() {
  const table = new Float32Array(8193);
  for (let i = 0; i < table.length; i++) {
    const x = (i - 4096) / 2048;
    table[i] =
      Math.abs(x) <= 0.82
        ? x
        : Math.sign(x) * (0.82 + 0.16 * Math.tanh((Math.abs(x) - 0.82) / 0.16));
  }
  return table;
}
function frequency(n) {
  return 440 * 2 ** ((n - 69) / 12);
}

export class Player {
  constructor(paint, ended) {
    this.paint = paint;
    this.ended = ended;
    this.ctx = null;
    this.running = false;
    this.position = 0;
    this.voices = new Set();
    this.buses = {};
    this.wave = {};
    this.buffers = {};
    this.full = false;
    this.metro = false;
    this.loop = null;
  }
  init() {
    if (!this.ctx) {
      const ctx = (this.ctx = new AudioContext({ sampleRate: 44100 }));
      const head = (this.master = ctx.createGain());
      head.gain.value = 0.5;
      const limit = ctx.createWaveShaper();
      limit.curve = softLimit();
      head.connect(limit).connect(ctx.destination);
      for (const [id, table] of Object.entries(tones)) {
        const real = new Float32Array(table.length + 1);
        const imag = new Float32Array([0, ...table]);
        this.wave[id] = ctx.createPeriodicWave(real, imag);
        const input = ctx.createGain();
        input.channelCount = 2;
        input.channelCountMode = "explicit";
        const split = ctx.createChannelSplitter(2);
        const merge = ctx.createChannelMerger(2);
        const sides = [ctx.createGain(), ctx.createGain()];
        input.connect(split);
        sides.forEach((g, i) => {
          split.connect(g, i);
          g.connect(merge, 0, i);
        });
        merge.connect(head);
        this.buses[id] = { input, sides };
      }
      this.updateMix();
    }
    return this.ctx;
  }
  async open() {
    const ctx = this.init();
    if (ctx.state !== "running") await ctx.resume();
    return ctx;
  }
  sync(data) {
    this.data = data;
    this.step = 15 / data.song.tempo;
    this.scoreEnd = data.song.bars.length * data.song.meter * 4 * this.step;
    this.updateMix();
  }
  get duration() {
    return this.full && this.buffers.lead
      ? this.buffers.lead.duration
      : this.scoreEnd;
  }
  get range() {
    return this.loop
      ? [this.loop.a * this.step, this.loop.b * this.step]
      : [0, this.duration];
  }
  updateMix() {
    if (!this.ctx || !this.data) return;
    const mix = this.data.song.mix;
    const active = new Set(this.data.events.map((e) => e[0]));
    const solo = [...active].some((name) => mix[name].solo);
    for (const [id, { sides }] of Object.entries(this.buses)) {
      const l = mix[id];
      const gain = l.mute || (solo && !l.solo) ? 0 : l.level / 100;
      sides.forEach((g, i) => {
        const value = gain * Math.min(1, 1 + ((i ? 1 : -1) * l.pan) / 100);
        if (this.running)
          g.gain.setTargetAtTime(value, this.ctx.currentTime, 0.009);
        else g.gain.setValueAtTime(value, this.ctx.currentTime);
      });
    }
  }
  keep(node) {
    this.voices.add(node);
    node.onended = () => {
      node.disconnect();
      this.voices.delete(node);
    };
  }
  tone(at, seconds, bus, patch, pitch, velocity, output = null) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator(),
      gain = ctx.createGain();
    osc.connect(gain).connect(output || this.buses[bus].input);
    osc.setPeriodicWave(this.wave[bus]);
    const percussive = bus === "drums";
    const plucked =
      percussive ||
      ["harp", "piano", "spiccato", "glock"].includes(patch) ||
      patch.includes("pizz");
    const vol = (levels[bus] * velocity) / 96;
    const dur = Math.max(
      0.045,
      Math.min(seconds, percussive ? 0.13 : plucked ? 1.2 : 7),
    );
    const f = frequency(pitch);
    if (percussive) {
      osc.frequency.setValueAtTime(patch === "snare" ? 330 : 186, at);
      osc.frequency.exponentialRampToValueAtTime(
        patch === "snare" ? 145 : 58,
        at + dur,
      );
    } else osc.frequency.setValueAtTime(f, at);
    const attack = plucked ? 0.006 : Math.min(0.03, dur * 0.18);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(vol, at + attack);
    gain.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, vol * (plucked ? 0.08 : 0.68)),
      at + dur,
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.07);
    osc.start(at);
    osc.stop(at + dur + 0.08);
    this.keep(osc);
  }
  async hear(pitch) {
    await this.open();
    this.tone(
      this.ctx.currentTime,
      0.34,
      "lead",
      "piano",
      pitch,
      90,
      this.master,
    );
  }
  async decode(buffer) {
    return this.init().decodeAudioData(buffer);
  }
  cancelVoices() {
    for (const s of this.voices) {
      s.onended = null;
      try {
        s.stop();
      } catch {}
      s.disconnect();
    }
    this.voices.clear();
  }
  current() {
    if (!this.running) return this.position;
    const elapsed = Math.max(0, this.ctx.currentTime - this.origin);
    const [a, b] = this.range;
    let value = elapsed + this.offset;
    if (this.loop && value >= b) value = a + ((value - b) % (b - a));
    return Math.min(value, b);
  }
  pause() {
    this.position = this.current();
    this.running = false;
    this.cancelVoices();
    clearInterval(this.scheduler);
    cancelAnimationFrame(this.frame);
  }
  seek(value) {
    const running = this.running;
    this.pause();
    this.position = Math.max(0, Math.min(value, this.duration));
    this.paint(this.position, false);
    if (running) this.begin();
  }
  clear() {
    this.pause();
    this.buffers = {};
    this.full = false;
  }
  begin() {
    if (this.running) return;
    this.init();
    const [a, b] = this.range;
    if (this.position < a || this.position >= b - 0.015) this.position = a;
    this.offset = this.position;
    this.origin = this.ctx.currentTime + 0.028;
    this.running = true;
    if (this.full) {
      for (const [name, buffer] of Object.entries(this.buffers)) {
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.buses[name].input);
        if (this.loop) {
          source.loop = true;
          source.loopStart = a;
          source.loopEnd = b;
        }
        source.start(this.origin, this.offset);
        this.keep(source);
      }
    }
    this.next = 0;
    this.cycle = 0;
    this.beat = 0;
    this.plan = this.full
      ? []
      : this.data.events.map(([id, p, at, len, pitch, velocity]) => [
          at * this.step,
          len * this.step,
          id,
          p,
          pitch,
          velocity,
        ]);
    this.schedule();
    this.scheduler = setInterval(() => this.schedule(), 65);
    const draw = () => {
      if (!this.running) return;
      const t = this.current();
      this.paint(t, true);
      if (t >= this.range[1] && !this.loop) {
        this.pause();
        this.ended();
        return;
      }
      this.frame = requestAnimationFrame(draw);
    };
    draw();
  }
  schedule() {
    if (!this.running) return;
    const [a, b] = this.range;
    const now = this.ctx.currentTime;
    const edge = now + 0.34;
    const beat = 4 * this.step;
    // Schedule both sides of the loop boundary in the same AudioContext.
    while (true) {
      const from = this.cycle === 0 ? this.offset : a;
      const zero = this.origin - this.offset + this.cycle * (b - a);
      while (this.next < this.plan.length) {
        const [start, dur, bus, patch, pitch, velocity] = this.plan[this.next];
        if (start >= b || zero + start > edge) break;
        const at = Math.max(from, start, now - zero);
        const stop = Math.min(b, start + dur);
        if (stop - at > 0.02)
          this.tone(zero + at, stop - at, bus, patch, pitch, velocity);
        this.next++;
      }
      while (
        this.metro &&
        this.beat * beat < Math.min(b, this.scoreEnd) &&
        zero + this.beat * beat <= edge
      ) {
        const tick = this.beat * beat;
        if (tick >= from - 0.00001 && zero + tick >= now - 0.025) {
          this.tone(
            zero + tick,
            0.048,
            "piano",
            "piano",
            this.beat % this.data.song.meter === 0 ? 93 : 86,
            100,
            this.master,
          );
        }
        this.beat++;
      }
      if (!this.loop || zero + b > edge) break;
      this.cycle++;
      this.next = 0;
      this.beat = 0;
    }
  }
}
