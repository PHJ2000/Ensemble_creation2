// Read-only meters for the existing transport. Changing views, muting a
// layer or seeking never needs another preview request or playback graph.
import { $ } from "./ui.js";
import { clamp, time } from "./music-display.js";

const bins = 512;
const peaks = new WeakMap();

// Only the small, per-buffer overview is cached. The cache should never
// keep a replaced take or a closed project's AudioBuffer alive.
function envelope(buffer) {
  if (peaks.has(buffer)) return peaks.get(buffer);
  const samples = buffer.getChannelData(0);
  const values = new Float32Array(bins);
  let j = 0;
  for (let i = 0; i < bins; i++) {
    const end = Math.floor(((i + 1) * samples.length) / bins);
    let peak = 0;
    for (; j < end; j++) peak = Math.max(peak, Math.abs(samples[j]));
    values[i] = peak;
  }
  peaks.set(buffer, values);
  return values;
}

export class BandMonitor {
  constructor() {
    this.canvas = $("bandWave");
    this.values = new Float32Array(bins);
    this.fraction = 0;
    this.resize = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      this.canvas.width = Math.round(width * 2);
      this.canvas.height = Math.round(height * 2);
      this.paint();
    });
    this.resize.observe(this.canvas);
  }
  clear() {
    this.fraction = 0;
    this.values.fill(0);
    this.paint();
  }
  reflect({ rendered, mode, mix }) {
    if (!rendered) return;
    const { values } = this;
    values.fill(0);
    // Overlay the visible sources' peaks at their playback gains. Do not
    // sum samples: this is a navigation aid, not an output level meter.
    for (const [id, buffer] of Object.entries(rendered.output)) {
      if (!mix[id] || (mode === "hum" && id !== "hum")) continue;
      const data = envelope(buffer);
      const gain = mix[id] / 100;
      for (let i = 0; i < bins; i++)
        values[i] = Math.max(values[i], data[i] * gain);
    }
    this.paint();
  }
  paint() {
    const { width: w, height: h } = this.canvas;
    const ctx = this.canvas.getContext("2d");
    const count = Math.min(bins, Math.max(1, Math.floor(w / 7)));
    const dx = w / count;
    ctx.clearRect(0, 0, w, h);
    let at = 0;
    for (let i = 0; i < count; i++) {
      const end = Math.round(((i + 1) * bins) / count);
      let peak = 0;
      while (at < end) peak = Math.max(peak, this.values[at++]);
      const height = Math.max(2, h * Math.min(1, Math.sqrt(peak * 1.64)));
      ctx.fillStyle = i / count < this.fraction ? "#ffc58d" : "#9ad3c2";
      ctx.fillRect(i * dx, (h - height) / 2, dx * 0.64, height);
    }
  }
  position(room, sec, playing) {
    const fraction = room.player.length
      ? clamp(sec / room.player.length, 0, 1)
      : 0;
    if (Math.round(fraction * bins) !== Math.round(this.fraction * bins)) {
      this.fraction = fraction;
      this.paint();
    }
    const label = time(sec);
    if ($("bandSeek").getAttribute("aria-valuetext") !== label) {
      $("bandClock").textContent = label;
      $("bandSeek").setAttribute("aria-valuetext", label);
    }
    $("bandSeek").value = Math.round(sec * 1000);
    const rows = $("bandTracks");
    rows.style.setProperty("--at", 100 * fraction + "%");
    const music = playing && room.hear !== "hum";
    const ms = sec * 1000;
    // Follow the note intervals, including after a skip or a loop. Rows
    // disabled by the mixer and gaps between entries must stay dark.
    for (const row of rows.children) {
      const events = room.state?.meta.tracks[+row.dataset.index];
      const on =
        music &&
        !row.classList.contains("silent") &&
        events?.some(([start, length]) => ms >= start && ms < start + length);
      row.classList.toggle("sounding", Boolean(on));
    }
  }
}
