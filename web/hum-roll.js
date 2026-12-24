import { $ } from "./ui.js";
import { noteName as name, clamp } from "./music-display.js";
import { crop, intervalFor } from "./hum-edit.js";

export class Ribbon {
  constructor(select, move, seek) {
    this.canvas = $("trace");
    this.sheet = this.canvas.parentNode.parentNode;
    this.select = select;
    this.move = move;
    this.seek = seek;
    this.zoom = 1;
    this.drag = null;
    this.coords = [];
    this.box = new ResizeObserver(() => {
      // Re-entering this tab changes the scroll area. Avoid writing canvas
      // dimensions inside the very same resize delivery (WebKit).
      cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = requestAnimationFrame(() => {
        if (this.score && this.sheet.clientWidth) this.draw();
      });
    });
    this.box.observe(this.sheet);
    this.canvas.addEventListener("pointerdown", (e) => this.down(e));
    this.canvas.addEventListener("pointermove", (e) => this.update(e));
    this.canvas.addEventListener("pointerup", (e) => this.up(e));
    this.canvas.addEventListener("pointercancel", () => {
      this.drag = null;
      this.draw();
    });
    this.canvas.addEventListener("lostpointercapture", () => {
      if (this.drag) {
        this.drag = null;
        this.draw();
      }
    });
    $("zoom").onclick = () => this.scale(this.zoom * 1.55);
    $("shrink").onclick = () => this.scale(this.zoom / 1.55);
    $("fit").onclick = () => this.scale(1);
  }
  scale(value) {
    this.zoom = clamp(value, 1, 8);
    this.draw();
    this.scroll(this.score.notes[this.index].start, true);
  }
  scroll(ms, center = false) {
    const x = this.x(ms);
    const at = this.sheet.scrollLeft,
      size = this.sheet.clientWidth;
    if (x < at || x > at + size - 2 || center)
      this.sheet.scrollLeft = Math.max(x - size * (center ? 0.46 : 0.2), 0);
  }
  playhead(seconds, follow = false) {
    if (!this.score) return;
    $("cursor").style.transform =
      "translateX(" + this.x(seconds * 1000).toFixed(2) + "px)";
    if (follow) this.scroll(seconds * 1000);
    this.seconds = seconds;
  }
  sync(score, index, source, meta, loop) {
    this.score = score;
    this.index = index;
    this.meta = meta;
    this.source = source;
    this.loop = loop;
    this.draw();
  }
  x(ms) {
    return this.origin + ms * this.step;
  }
  point(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left,
      y = e.clientY - r.top;
    const ix = this.coords.findIndex(
      (c) =>
        x >= c.x - 1 &&
        x <= c.x + c.w + 1 &&
        Math.abs(y - c.y) <= c.h * 0.6 + 2,
    );
    return { x, y, ix };
  }
  down(e) {
    if (!this.score || e.button !== 0) return;
    const { x, y, ix } = this.point(e);
    if (ix < 0) {
      this.seek(
        clamp((x - this.origin) / this.step, 0, this.score.duration + 1650),
      );
      return;
    }
    this.select(ix);
    const c = this.coords[ix];
    const length = x > c.x + c.w - Math.min(9, c.w * 0.29);
    this.drag = {
      x,
      y,
      ix,
      length,
      source: this.score.notes[ix],
      pointer: e.pointerId,
    };
    this.canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  update(e) {
    if (!this.score) return;
    const { x, y, ix } = this.point(e);
    if (!this.drag) {
      const c = this.coords[ix];
      this.canvas.style.cursor = c
        ? x > c.x + c.w - Math.min(9, c.w * 0.29)
          ? "ew-resize"
          : "grab"
        : "crosshair";
      return;
    }
    const drag = this.drag,
      n = drag.source;
    if (e.pointerId !== drag.pointer) return;
    const dx = Math.round((x - drag.x) / this.step / 10) * 10;
    const dy = Math.round((drag.y - y) / this.h);
    const [low, high] = intervalFor(this.score, drag.ix);
    if (drag.length) {
      const duration = clamp(n.duration + dx, 40, high - n.start);
      drag.preview = crop(n, n.start, duration);
    } else {
      drag.preview = {
        ...n,
        start: clamp(n.start + dx, low, high - n.duration),
        pitch: clamp(n.pitch + dy, 36, 84),
      };
    }
    this.draw();
  }
  up(e) {
    if (this.drag?.pointer !== e.pointerId) return;
    const preview = this.drag.preview;
    this.drag = null;
    if (preview) this.move(preview);
    else this.draw();
  }
  draw() {
    const score = this.score;
    if (!score || !this.sheet.clientWidth) return;
    const notes = score.notes;
    const min = Math.min(...notes.map((n) => n.pitch));
    const max = Math.max(...notes.map((n) => n.pitch));
    const c = this.canvas,
      ctx = c.getContext("2d");
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(this.sheet.clientWidth * this.zoom);
    const head = this.source ? 82 : 32;
    const rows = Math.max(11, max - min + 4);
    this.h = clamp(241 / rows, 8, 20);
    const bottom = head + rows * this.h,
      height = Math.ceil(bottom + 10);
    this.origin = 37;
    this.step = (width - this.origin - 8) / (score.duration + 1650);
    const high = max + Math.floor((rows - (max - min)) / 2);
    const y = (pitch) => head + (high - pitch + 0.5) * this.h;
    c.width = Math.round(width * ratio);
    c.height = Math.round(height * ratio);
    c.style.width = width + "px";
    c.style.height = height + "px";
    $("timeline").style.width = width + "px";
    ctx.scale(ratio, ratio);
    ctx.font = '11px "Noto Sans CJK KR",sans-serif';
    ctx.fillStyle = "#fbfcf9";
    ctx.fillRect(0, 0, width, height);
    ctx.textBaseline = "middle";
    for (let i = 0; i < rows; i++) {
      const pitch = high - i;
      const rowY = head + this.h * i;
      if ([1, 3, 6, 8, 10].includes((pitch + 12) % 12)) {
        ctx.fillStyle = "#f2f5ef";
        ctx.fillRect(0, rowY, width, this.h);
      }
      if ([0, 4, 7].includes((pitch + 12) % 12)) {
        ctx.fillStyle = "#75897c";
        if (this.h >= 10 || pitch % 12 === 0)
          ctx.fillText(name(pitch), 6, rowY + this.h * 0.5);
      }
    }
    if (this.source) {
      const src = this.source.samples;
      const left = this.origin;
      const span = Math.ceil(this.x(score.duration) - left);
      ctx.fillStyle = "#eaf3ed";
      ctx.fillRect(0, 26, width, head - 28);
      const mid = 26 + (head - 28) * 0.5;
      if (this.envelopeSource !== src || this.span !== span) {
        const envelope = [];
        let max = 0;
        for (let i = 0; i < span; i++) {
          let peak = 0;
          for (
            let j = Math.floor((i * src.length) / span);
            j < Math.floor(((i + 1) * src.length) / span);
            j++
          )
            peak = Math.max(peak, Math.abs(src[j]));
          max = Math.max(max, peak);
          envelope.push(peak);
        }
        this.envelope = envelope.map((p) => p / Math.max(0.0001, max));
        this.envelopeSource = src;
        this.span = span;
      }
      ctx.fillStyle = "#599489";
      for (let i = 0; i < span; i++) {
        const h = Math.max(1, this.envelope[i] * (head - 32));
        ctx.fillRect(i + left, mid - h / 2, 1, h);
      }
      ctx.font = '10px "Noto Sans CJK KR",sans-serif';
      ctx.fillStyle = "#3c756b";
      ctx.fillText("허밍", 6, mid);
    }
    ctx.font = '11px "Noto Sans CJK KR",sans-serif';
    const period =
      [100, 200, 500, 1000, 2000, 5000, 10000].find(
        (t) => t * this.step >= 52,
      ) || 10000;
    for (let ms = 0; ms <= score.duration + 1650; ms += period) {
      const x = Math.round(this.x(ms));
      ctx.fillStyle = "#dae3dc";
      ctx.fillRect(x, 23, 1, height - 23);
      ctx.fillStyle = "#536b5f";
      if (x + 28 < width)
        ctx.fillText(
          (ms / 1000).toFixed(period < 1000 ? 1 : 0) + "s",
          x + 5,
          13,
        );
    }
    if (this.meta) {
      ctx.fillStyle = "#cd814b";
      for (const ms of this.meta.accents)
        ctx.fillRect(this.x(ms) - 1, head - 4, 2, 6);
      if (score.snap) {
        for (const [start, duration, pitch] of this.meta.notes) {
          ctx.fillRect(
            this.x(start),
            y(pitch - this.meta.shift) - this.h * 0.47,
            Math.max(2, duration * this.step - 1),
            2,
          );
        }
      }
    }
    if (this.loop) {
      ctx.fillStyle = "#12302b1c";
      const a = this.x(this.loop[0] * 1000),
        b = this.x(this.loop[1] * 1000);
      ctx.fillRect(0, 0, a, height);
      ctx.fillRect(b, 0, width - b, height);
      ctx.fillStyle = "#4e8275";
      ctx.fillRect(a, 0, 2, height);
      ctx.fillRect(b, 0, 2, height);
    }
    const coords = [];
    for (let i = 0; i < notes.length; i++) {
      const active = i === this.index;
      const n = (active && this.drag?.preview) || notes[i];
      const x = this.x(n.start),
        cy = y(n.pitch);
      const w = Math.max(3, n.duration * this.step - 1.4);
      const h = Math.max(6, this.h * 0.82);
      coords.push({ x, y: cy, w, h });
      ctx.fillStyle = active
        ? "#bb4929"
        : n.certainty < 77
          ? "#90774c"
          : "#187367";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, cy - h / 2, w, h, Math.min(w / 2, 4));
      else ctx.rect(x, cy - h / 2, w, h);
      ctx.fill();
      if (w > 36 && h >= 11) {
        ctx.fillStyle = "#fff";
        ctx.font = '500 10px "Noto Sans CJK KR",sans-serif';
        ctx.fillText(name(n.pitch), x + 4, cy);
      }
      if (n.curve.length > 1 && w > 6 && n.style !== "plain") {
        ctx.beginPath();
        for (let j = 0; j < n.curve.length; j++) {
          const px = x + (w * j) / (n.curve.length - 1),
            py = cy - this.h * n.curve[j] * 0.01;
          if (!j) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = w > 36 && h >= 11 ? "#e4da915e" : "#f1df97";
        ctx.lineWidth = 1.24;
        ctx.stroke();
      }
      if (active && w > 13) {
        ctx.fillStyle = "#fff7";
        ctx.fillRect(x + w - 4, cy - h * 0.3, 1, h * 0.6);
      }
    }
    this.coords = coords;
    this.playhead(this.seconds || 0);
    $("zoom").disabled = this.zoom >= 8;
    $("shrink").disabled = this.zoom <= 1;
  }
  clear() {
    this.score =
      this.source =
      this.envelopeSource =
      this.meta =
      this.drag =
        null;
    this.envelope = null;
    this.seconds = 0;
    this.zoom = 1;
    this.canvas.width = 1;
  }
}

export function drawMelody(canvas, notes, low, high, colour) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  if (!notes.length) return;
  const start = notes[0].start;
  const span = notes.at(-1).start + notes.at(-1).duration - start;
  const x = (ms) => 12 + ((ms - start) * (width - 24)) / span;
  const y = (pitch) =>
    height - 18 - ((pitch - low) * (height - 36)) / (high - low);
  ctx.fillStyle = "#dde6df";
  for (let i = 1; i < 4; i++)
    ctx.fillRect(12 + ((width - 24) * i) / 4, 6, 2, height - 12);
  ctx.fillStyle = colour;
  for (const n of notes) {
    const left = x(n.start);
    ctx.fillRect(
      left,
      y(n.pitch) - 6,
      Math.max(2, x(n.start + n.duration) - left - 3),
      12,
    );
  }
  canvas.setAttribute(
    "aria-label",
    notes.map((n) => name(n.pitch)).join(" · "),
  );
}
