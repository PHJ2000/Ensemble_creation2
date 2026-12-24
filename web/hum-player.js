import { icon, press } from "./ui.js";
import { softLimit } from "./player.js";
import { clamp } from "./music-display.js";

// Only the most recent preview may update playback. Cancel both the
// debounce timer and the request. Check the signal after reading the body
// too, since a finished response can still resolve after an abort.
export class Preview {
  #timer;
  #controller;

  cancel() {
    clearTimeout(this.#timer);
    this.#controller?.abort();
    this.#controller = null;
  }

  schedule(render, apply, fail, delay = 135) {
    this.cancel();
    const controller = new AbortController();
    this.#controller = controller;
    const { signal } = controller;
    this.#timer = setTimeout(async () => {
      try {
        const bytes = await render(signal);
        if (!signal.aborted) apply(bytes);
      } catch (error) {
        if (!signal.aborted) fail(error);
      } finally {
        if (this.#controller === controller) this.#controller = null;
      }
    }, delay);
  }
}

function unpack(ctx, data, previous) {
  const view = new DataView(data);
  const count = view.getUint32(0, true);
  const info = JSON.parse(
    new TextDecoder().decode(new Uint8Array(data, 4, count)),
  );
  const frames = info.frames;
  const band = info.band === true;
  const partial = band && info.updated !== undefined;
  const changed = partial ? info.updated : info.buses;
  const valid =
    Array.isArray(info.buses) &&
    (band
      ? info.buses.length > 0 &&
        info.buses.length <= 12 &&
        info.buses.every((id, i) => id === (i ? "t" + i : "lead"))
      : info.buses.length <= 5 &&
        new Set(info.buses).size === info.buses.length &&
        info.buses.every((id) =>
          ["lead", "reply", "base", "drums", "metal"].includes(id),
        ));
  if (
    info.rate !== 44100 ||
    frames >
      44100 *
        (band
          ? 37
          : info.song === true && info.buses?.length === 1
            ? 182
            : 33) ||
    frames < 1 ||
    !valid ||
    !Number.isInteger(frames) ||
    !info.buses.includes("lead") ||
    !Array.isArray(changed) ||
    (partial &&
      (!Array.isArray(info.keys) ||
        info.keys.length !== info.buses.length ||
        !info.keys.every(
          (key) => typeof key === "string" && key.length === 64,
        ) ||
        changed.length > info.buses.length ||
        !changed.every(
          (bus, i) =>
            info.buses.indexOf(bus) >
            (i ? info.buses.indexOf(changed[i - 1]) : -1),
        ))) ||
    data.byteLength !== count + 4 + changed.length * 4 * frames
  )
    throw Error("연주 데이터를 다시 받아 주세요.");
  const output = {};
  let base = 4 + count;
  const little = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  for (const [index, bus] of info.buses.entries()) {
    if (!changed.includes(bus)) {
      const prior = previous?.get(info.keys[index]);
      if (!prior || prior.length !== frames || prior.sampleRate !== info.rate)
        throw Error("트랙 미리보기를 다시 불러 주세요.");
      output[bus] = prior;
      continue;
    }
    const track = ctx.createBuffer(2, frames, info.rate);
    for (let side = 0; side < 2; side++) {
      const raw = new Int16Array(data, base, frames);
      const channel = track.getChannelData(side);
      for (let i = 0; i < frames; i++)
        channel[i] =
          (little ? raw[i] : view.getInt16(base + 2 * i, true)) / 32767;
      base += 2 * frames;
    }
    output[bus] = track;
  }
  return { info, output };
}

// A user's original recording, without time alignment or MIDI playback.
// Reuse one context and limiter with the main player. Only one may play.
export class ClipPlayer {
  constructor(player, button, label, change) {
    Object.assign(this, { player, button, label, change });
  }
  reflect(on) {
    this.change?.(on);
    if (!this.button) return;
    press(this.button, on);
    this.button.textContent = on ? "듣기 정지" : this.label;
    icon(this.button, on ? "stop" : "play");
  }
  stop() {
    const source = this.source;
    if (!source) return;
    this.source = null;
    source.onended = null;
    try {
      source.stop();
    } catch {}
    source.disconnect();
    this.reflect(false);
  }
  toggle(samples) {
    if (this.source) return this.stop();
    if (!samples?.length) return;
    this.player.pause();
    this.player.open();
    const ctx = this.player.ctx;
    const buffer = ctx.createBuffer(1, samples.length, Sori.rate);
    buffer.copyToChannel(samples, 0);
    this.start(buffer);
  }
  start(buffer, offset = 0, end = buffer.duration) {
    this.stop();
    this.player.pause();
    this.player.open();
    const source = (this.source = this.player.ctx.createBufferSource());
    source.buffer = buffer;
    source.connect(this.player.output);
    source.onended = () => {
      if (this.source === source) this.stop();
    };
    this.startedAt = this.player.ctx.currentTime - offset;
    source.start(0, offset, Math.min(end, buffer.duration) - offset);
    this.reflect(true);
  }
}

export class Transport {
  constructor(paint, stalled) {
    this.stalled = stalled;
    this.paint = paint;
    this.mode = "music";
    this.at = 0;
    this.length = 0;
    this.active = false;
    this.loop = null;
    this.sounds = [];
    this.comparison = null;
    this.pans = {};
    this.panners = {};
    this.rendered = null;
    this.volumes = {};
  }
  init() {
    if (!this.ctx) {
      const ctx = (this.ctx = new AudioContext());
      const limiter = (this.output = ctx.createWaveShaper());
      limiter.curve = softLimit();
      limiter.connect(ctx.destination);
    }
    return this.ctx;
  }
  open() {
    const ctx = this.init();
    if (ctx.state !== "running") ctx.resume().catch(() => {});
  }
  clear() {
    this.pause();
    this.loop = null;
    this.rendered = null;
    this.pans = {};
    this.at = this.length = 0;
    this.mode = "music";
    this.only = null;
  }
  load(bytes, source, mix, previous = null) {
    const ctx = this.init();
    const decoded = unpack(ctx, bytes, previous);
    if (source) {
      const buf = ctx.createBuffer(1, source.samples.length, Sori.rate);
      const dest = buf.getChannelData(0);
      let peak = 0.0001,
        power = 0;
      for (const v of source.samples) {
        peak = Math.max(peak, Math.abs(v));
        power += v * v;
      }
      const scale = Math.min(
        10,
        0.64 / peak,
        0.095 / Math.max(0.0001, Math.sqrt(power / dest.length)),
      );
      for (let i = 0; i < dest.length; i++) dest[i] = source.samples[i] * scale;
      // Pad the reference with silence so loop boundaries match all buses.
      const padded = ctx.createBuffer(
        1,
        Math.ceil(decoded.output.lead.duration * Sori.rate),
        Sori.rate,
      );
      padded.copyToChannel(dest, 0);
      decoded.output.hum = padded;
    }
    this.pause();
    this.rendered = decoded;
    this.length = decoded.output.lead.duration;
    this.mix = mix;
    this.only = null;
    if (!source) this.mode = "music";
    this.paint(this.at, false);
    return decoded.info;
  }
  updatePan(pans) {
    this.pans = pans;
    for (const [id, panner] of Object.entries(this.panners)) {
      const t = this.ctx.currentTime;
      panner.pan.cancelScheduledValues(t);
      panner.pan.setTargetAtTime((pans[id] || 0) / 100, t, 0.009);
    }
  }
  updateMix(mix) {
    this.mix = mix;
    for (const [id, gain] of Object.entries(this.volumes)) {
      const allowed = this.comparison
        ? this.comparison === id
        : id === "hum"
          ? this.mode !== "music"
          : this.mode !== "hum";
      const value = allowed ? mix[id] / 100 : 0;
      const t = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setTargetAtTime(value, t, 0.009);
    }
  }
  get range() {
    return this.only || this.loop || [0, this.length];
  }
  position() {
    if (!this.active) return this.at;
    const [a, b] = this.range;
    const at = this.offset + Math.max(0, this.ctx.currentTime - this.origin);
    if (this.loop && !this.only && at >= b) return a + ((at - b) % (b - a));
    return Math.min(at, b);
  }
  cancel() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.watch);
    for (const item of this.sounds) {
      item.onended = null;
      try {
        item.stop();
      } catch {}
      item.disconnect();
    }
    for (const gain of Object.values(this.volumes)) gain.disconnect();
    for (const panner of Object.values(this.panners)) panner.disconnect();
    this.panners = {};
    this.volumes = {};
    this.sounds = [];
    this.comparison = null;
  }
  pause() {
    this.at = this.position();
    this.active = false;
    this.cancel();
    this.only = null;
    this.paint(this.at, false);
  }
  seek(value) {
    const playing = this.active && !this.comparison;
    this.pause();
    this.at = clamp(value, 0, this.length);
    if (playing) this.begin();
    else this.paint(this.at, false);
  }
  compare(range) {
    this.pause();
    if (this.rendered?.output.hum) this.begin(range, "hum");
  }
  begin(only = null, comparison = null) {
    this.open();
    if (!this.rendered || this.active) return;
    this.comparison = comparison;
    this.only = only;
    const [a, b] = this.range;
    if (only || this.at < a || this.at >= b - 0.005) this.at = a;
    const ctx = this.ctx;
    this.offset = this.at;
    // Leave a short breath between the reference and its instrumental reply.
    this.origin = ctx.currentTime + (comparison === "lead" ? 0.22 : 0.026);
    this.active = true;
    for (const [bus, buffer] of Object.entries(this.rendered.output)) {
      if (comparison && bus !== comparison) continue;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = (this.volumes[bus] = ctx.createGain());
      gain.gain.value = 0;
      source.connect(gain);
      if (this.rendered.info.band && bus !== "hum") {
        const panner = (this.panners[bus] = ctx.createStereoPanner());
        panner.pan.value = (this.pans[bus] || 0) / 100;
        gain.connect(panner).connect(this.output);
      } else gain.connect(this.output);
      if (this.loop && !only) {
        source.loop = true;
        source.loopStart = a;
        source.loopEnd = b;
        source.start(this.origin, this.at);
      } else source.start(this.origin, this.at, Math.max(0.001, b - this.at));
      this.sounds.push(source);
      if (bus === (comparison || "lead")) {
        source.onended = () => {
          if (!this.active || !this.sounds.includes(source)) return;
          this.active = false;
          this.cancel();
          this.at = this.only ? this.only[0] : 0;
          this.only = null;
          if (comparison === "hum") this.begin(only, "lead");
          else this.paint(this.at, false);
        };
      }
    }
    this.updateMix(this.mix);
    this.watch = setTimeout(() => {
      if (this.active && ctx.currentTime <= this.origin) {
        this.pause();
        this.stalled();
      }
    }, 1500);
    const frame = () => {
      if (!this.active) return;
      this.paint(this.position(), true);
      this.raf = requestAnimationFrame(frame);
    };
    frame();
  }
}

export function drawEnvelope(canvas, samples, a = 0, b = 1, context = null) {
  const ctx = context || canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  ctx.fillStyle = "#f0f3ec";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#d5e8df";
  ctx.fillRect(w * a, 0, w * (b - a), h);
  const block = Math.max(1, Math.floor(samples.length / w));
  for (let i = 0; i < w; i++) {
    let peak = 0;
    for (let j = i * block; j < (i + 1) * block; j++)
      peak = Math.max(peak, Math.abs(samples[j] || 0));
    ctx.fillStyle = i >= w * a && i <= w * b ? "#237363" : "#a7b7ae";
    const value = Math.max(1.5, Math.min(h, peak * h * 1.35));
    ctx.fillRect(i, h / 2 - value / 2, 1, value);
  }
}

// Decode locally, then only the chosen 30 seconds go to the loopback port.
export async function readFile(file) {
  if (!file?.size || file.size > 48 * 1024 * 1024)
    throw Error("파일은 최대 48MB까지 열 수 있어요.");
  let audio;
  try {
    const ctx = new OfflineAudioContext(1, 1, Sori.rate);
    audio = await ctx.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw Error(
      "이 기기에서 열 수 없는 소리 파일이에요. WAV나 MP3로 바꿔 주세요.",
    );
  }
  if (audio.duration < 0.3 || audio.duration > 600)
    throw Error("0.3초에서 10분 사이의 파일을 선택해 주세요.");
  const data = new Float32Array(audio.length);
  for (let j = 0; j < audio.numberOfChannels; j++) {
    const input = audio.getChannelData(j);
    for (let i = 0; i < data.length; i++)
      data[i] += input[i] / audio.numberOfChannels;
  }
  return data;
}
