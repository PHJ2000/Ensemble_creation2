/** A bounded, high-DPI viewport. Never allocate a canvas the size of a whole song. */
const $ = (id) => document.getElementById(id);
const lo = 24,
  hi = 104,
  N = hi - lo + 1;
export const shades = {
  lead: "#89e5d0",
  harmony: "#c3abff",
  strings: "#a698f4",
  bass: "#8479d9",
  winds: "#80c4fa",
  brass: "#f2ba78",
  piano: "#779ddc",
  harp: "#c698e2",
  drums: "#f69688",
  gugak: "#ecbf78",
};
export const sections = {
  intro: "전주",
  verse: "절",
  lift: "프리코러스",
  chorus: "후렴",
  break: "간주",
  bridge: "브리지",
  outro: "마무리",
};
const sectionsColor = {
  intro: "#344056",
  verse: "#3b3662",
  lift: "#41426a",
  chorus: "#235051",
  break: "#3c405d",
  bridge: "#5c4055",
  outro: "#344056",
};
export const keys = [
  "C",
  "C♯",
  "D",
  "E♭",
  "E",
  "F",
  "F♯",
  "G",
  "A♭",
  "A",
  "B♭",
  "B",
];
export const pitchName = (n) => keys[n % 12] + (Math.floor(n / 12) - 1);
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const fonts = 'system-ui,"Noto Sans CJK KR",sans-serif';
function prepare(canvas, w = canvas.clientWidth, h = canvas.clientHeight) {
  const ratio = Math.min(3, devicePixelRatio || 1);
  const a = Math.max(1, Math.round(w * ratio)),
    b = Math.max(1, Math.round(h * ratio));
  if (canvas.width !== a) canvas.width = a;
  if (canvas.height !== b) canvas.height = b;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.textBaseline = "middle";
  return ctx;
}
function rect(c, x, y, w, h, tone, r = 0) {
  c.fillStyle = tone;
  if (r > 0) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
  } else c.fillRect(x, y, w, h);
}
function label(
  c,
  text,
  x,
  y,
  col = "#b2bad4",
  size = 11,
  weight = 500,
  align = "left",
) {
  c.textAlign = align;
  c.fillStyle = col;
  c.font = `${weight} ${size}px ${fonts}`;
  c.fillText(text, x, y);
}
const left = (el, e) => e.clientX - el.getBoundingClientRect().x;
const top = (el, e) => e.clientY - el.getBoundingClientRect().y;
const black = (n) => [1, 3, 6, 8, 10].includes(n % 12);
const lanes = [
  ["주선율", ["lead", "harmony"]],
  ["현악", ["strings", "bass", "gugak"]],
  ["관악", ["winds", "brass"]],
  ["건반", ["piano", "harp"]],
  ["타악", ["drums"]],
];
const offsets = [60, 45, 52, 54, 36];

export class Roll {
  constructor(callbacks) {
    this.cb = callbacks;
    this.wrap = $("roll");
    this.canvas = $("grid");
    this.cell = 17;
    this.row = 22;
    this.tool = "select";
    this.snap = 1;
    this.follow = true;
    this.ghost = true;
    this.cursor = 0;
    this.drag = null;
    this.selected = 0;
    this.loop = null;
    const observer = new ResizeObserver(() => this.layout());
    for (const el of [this.wrap, $("map"), $("ruler")]) observer.observe(el);
    this.wrap.addEventListener("scroll", () => this.invalidate());
    this.pointer();
  }
  get width() {
    return this.data.song.meter * 4;
  }
  get last() {
    return this.data.song.bars.length * this.width;
  }
  get x() {
    return this.wrap.scrollLeft;
  }
  get y() {
    return this.wrap.scrollTop;
  }
  get w() {
    return this.wrap.clientWidth;
  }
  get h() {
    return this.wrap.clientHeight;
  }
  get ticks() {
    return this.w / this.cell;
  }
  get mapMargin() {
    return $("map").clientWidth < 550 ? 44 : 62;
  }
  set(data, selected, reset = false) {
    this.data = data;
    this.selected = selected;
    if (reset) {
      this.cursor = 0;
      this.cell = clamp(
        Math.round(this.w / (this.width * (this.w < 600 ? 1.7 : 4))),
        11,
        25,
      );
    }
    this.layout();
    if (reset) this.center(true);
  }
  layout() {
    if (!this.data || this.w < 1) return;
    this.row = clamp(Math.round(this.h / 13), 18, 27);
    $("sheet").style.width =
      Math.max(this.w, this.last * this.cell + 18) + "px";
    $("sheet").style.height = N * this.row + "px";
    this.canvas.style.width = this.w + "px";
    this.canvas.style.height = this.h + "px";
    this.invalidate();
  }
  centerPitch(mid) {
    this.wrap.scrollTop = (hi - mid + 0.5) * this.row - this.h / 2;
    this.invalidate();
  }
  center(first = false) {
    const note = this.data.song.notes[this.selected];
    const x = note?.at || 0;
    this.wrap.scrollLeft = first
      ? Math.max(0, x * this.cell - 2)
      : x * this.cell - this.w * 0.33;
    const neighbors = this.data.song.notes.filter(
      (n) => n.at >= x && n.at < x + this.ticks,
    );
    const pitches = neighbors.map((n) => n.pitch);
    const mid =
      pitches.length && first
        ? (Math.min(...pitches) + Math.max(...pitches)) / 2
        : (note?.pitch ?? 64);
    this.wrap.scrollTop = (hi - mid + 0.5) * this.row - this.h / 2;
    this.invalidate();
  }
  reveal(index) {
    const n = this.data.song.notes[index];
    if (!n) return;
    const left = n.at * this.cell,
      top = (hi - n.pitch) * this.row;
    if (left < this.x || left + n.length * this.cell > this.x + this.w)
      this.wrap.scrollLeft = left - this.w * 0.3;
    if (top < this.y || top + this.row > this.y + this.h)
      this.wrap.scrollTop = top - this.h / 2;
  }
  zoom(d) {
    const t = (this.x + this.w * 0.4) / this.cell;
    this.cell = clamp(this.cell + d, 6, 52);
    this.layout();
    this.wrap.scrollLeft = t * this.cell - this.w * 0.4;
    this.invalidate();
  }
  invalidate() {
    if (!this.data || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.drawGrid();
      this.drawMap();
      this.drawRuler();
      this.moveCursor();
    });
  }
  moveCursor() {
    const offset = Math.round(this.cursor * this.cell - this.x);
    const line = $("cursor");
    line.hidden = offset < 0 || offset > this.w;
    line.style.left = this.wrap.offsetLeft + offset + "px";
    $("position").textContent =
      `${Math.min(this.data.song.bars.length, Math.floor(this.cursor / this.width) + 1)}마디 · ${Math.floor((this.cursor % this.width) / 4) + 1}박`;
  }
  playhead(t, follow = false) {
    this.cursor = clamp(t, 0, this.last);
    const screen = this.cursor * this.cell - this.x;
    if (follow && this.follow && (screen < 0 || screen > this.w * 0.92))
      this.wrap.scrollLeft = this.cursor * this.cell - this.w * 0.1;
    this.moveCursor();
    this.drawMap();
  }
  drawMap() {
    const el = $("map"),
      w = el.clientWidth,
      h = el.clientHeight;
    if (!this.data || !w) return;
    const c = prepare(el),
      margin = this.mapMargin,
      total = this.last,
      s = (w - margin - 2) / total;
    const bars = this.data.song.bars,
      lane = (h - 25) / lanes.length;
    let index = 0;
    while (index < bars.length) {
      let end = index + 1;
      const section = bars[index].section;
      while (end < bars.length && bars[end].section === section) end++;
      const startX = margin + index * this.width * s,
        len = (end - index) * this.width * s;
      rect(c, startX, 0, Math.max(1, len - 2), 21, sectionsColor[section], 4);
      const title = sections[section];
      if (len > 19)
        label(
          c,
          len < title.length * 12 + 6 ? title[0] : title,
          startX + len / 2 - 1,
          10.8,
          section === "chorus" ? "#a0f7e3" : "#e1def7",
          11,
          600,
          "center",
        );
      index = end;
    }
    for (const [k, [title, buses]] of lanes.entries()) {
      const top = 25 + k * lane;
      label(c, title, 1, top + lane / 2, "#b2b9cf", 11);
      rect(c, margin, top, w - margin - 2, lane - 1, "#10131c", 3);
      for (const [bus, , at, len, pitch] of this.data.events) {
        if (!buses.includes(bus)) continue;
        const ypos = clamp((pitch - offsets[k]) / (k === 0 ? 15 : 27), 0, 1);
        rect(
          c,
          margin + at * s,
          top + 2 + (lane - 6) * (1 - ypos),
          Math.max(1, len * s - 0.9),
          Math.min(2.6, lane / 5),
          shades[bus],
          1,
        );
      }
    }
    for (let i = 0; i < bars.length; i++) {
      rect(
        c,
        Math.floor(margin + i * this.width * s),
        24,
        1,
        h - 24,
        "#cad0ff19",
      );
    }
    const start = margin + (this.x / this.cell) * s;
    const width = Math.min(this.ticks, total - this.x / this.cell) * s;
    rect(c, start, 24, width, h - 25, "#dfd8ff0c");
    c.strokeStyle = "#d0cff370";
    c.strokeRect(Math.round(start) + 0.5, 24.5, Math.round(width) - 1, h - 25);
    if (this.loop) {
      const { a, b } = this.loop;
      rect(c, margin + a * s, 21, (b - a) * s, 2, "#bca6ff");
    }
    const x = Math.floor(margin + this.cursor * s);
    rect(c, x, 0, 1.4, h, "#f6f6ff");
    c.beginPath();
    c.moveTo(x - 4, 0);
    c.lineTo(x + 4, 0);
    c.lineTo(x, 6);
    c.fillStyle = "#f5f4ff";
    c.fill();
  }
  drawRuler() {
    const el = $("ruler"),
      c = prepare(el),
      w = el.clientWidth;
    const bw = this.cell * this.width;
    for (let i = Math.floor(this.x / bw); i < this.data.song.bars.length; i++) {
      const x = Math.floor(i * bw - this.x);
      if (x > w) break;
      const b = this.data.song.bars[i];
      const current = this.cb.currentBar() === i;
      rect(c, x, 0, 1, 44, "#404657");
      if (current) rect(c, x + 1, 0, bw - 2, 43, "#35314c");
      label(c, i + 1, x + 8, 11, current ? "#d3caff" : "#b1b8cb", 11, 650);
      label(c, b.chord, x + 8, 31, current ? "#e4ddff" : "#e6e8f5", 13, 670);
      for (let k = 1; k < this.data.song.meter; k++) {
        const dx = x + this.cell * k * 4;
        rect(c, dx, 12, 1, 6, "#484f65");
        if (this.cell > 13) label(c, "·", dx + 3, 31, "#777e96");
      }
      if (
        this.loop &&
        i * this.width >= this.loop.a &&
        i * this.width < this.loop.b
      )
        rect(c, x, 0, bw, 2, "#ad98ff");
    }
  }
  drawGrid() {
    const c = prepare(this.canvas, this.w, this.h);
    const kb = $("keys"),
      kw = kb.clientWidth,
      k = prepare(kb);
    const r = this.row,
      s = this.cell,
      sz = this.data.song;
    for (let n = hi; n >= lo; n--) {
      const y = Math.round((hi - n) * r - this.y);
      if (y + r < 0 || y > this.h) continue;
      const sel = sz.notes[this.selected]?.pitch === n;
      rect(
        c,
        0,
        y,
        this.w,
        r,
        sel ? "#212d38" : black(n) ? "#12151f" : "#1a1e2a",
      );
      rect(c, 0, y + r - 1, this.w, 1, n % 12 === 0 ? "#383e52" : "#252b3a");
      rect(
        k,
        0,
        y,
        kw - 1,
        r - 1,
        sel ? "#88e4d1" : black(n) ? "#202532" : "#c7cce0",
        2,
      );
      const tone = black(n) && !sel ? "#ced3e2" : "#32374b";
      if (!black(n) || sel)
        label(
          k,
          pitchName(n),
          kw - 7,
          y + r * 0.5,
          tone,
          11,
          n % 12 === 0 ? 700 : 550,
          "right",
        );
      else rect(k, 2, y + 2, kw * 0.54, r - 5, "#10131b", 2);
    }
    for (
      let t = Math.floor(this.x / s);
      t <= Math.min(this.last, (this.x + this.w) / s);
      t++
    ) {
      const x = Math.round(t * s - this.x);
      rect(
        c,
        x,
        0,
        1,
        this.h,
        t % this.width === 0 ? "#545970" : t % 4 === 0 ? "#363c52" : "#242836",
      );
    }
    const [minPitch, maxPitch] = this.data.range;
    const playableTop = (hi - maxPitch) * r - this.y,
      playableBottom = (hi - minPitch + 1) * r - this.y;
    if (playableTop > 0) rect(c, 0, 0, this.w, playableTop, "#0909129a");
    if (playableBottom < this.h)
      rect(c, 0, playableBottom, this.w, this.h - playableBottom, "#0909129a");
    if (this.ghost) {
      for (const [bus, patch, at, length, pitch] of this.data.events) {
        if (
          (this.data.part === "lead"
            ? bus === "lead"
            : bus !== "lead" && patch === this.data.part) ||
          bus === "drums" ||
          at + length < this.x / s ||
          at > (this.x + this.w) / s
        )
          continue;
        const y = (hi - pitch) * r - this.y;
        if (y + r < 0 || y > this.h) continue;
        const ghost = bus === "harmony";
        rect(
          c,
          at * s - this.x + 1,
          y + r * (ghost ? 0.26 : 0.4),
          length * s - 2,
          r * (ghost ? 0.48 : 0.2),
          shades[bus] + (ghost ? "6c" : "31"),
          2,
        );
      }
    }
    for (let i = 0; i < sz.notes.length; i++) {
      const n = this.drag?.index === i ? this.drag.note : sz.notes[i];
      const x = Math.round(n.at * s - this.x),
        y = Math.round((hi - n.pitch) * r - this.y),
        w = n.length * s - 2;
      if (x + w < 0 || x > this.w || y + r < 0 || y > this.h) continue;
      const sel = i === this.selected;
      const color = sel
        ? "#c4b7ff"
        : n.velocity > 95
          ? "#8debd7"
          : n.velocity > 65
            ? "#70cfbf"
            : "#55afaa";
      rect(c, x + 1, y + 1, w, r - 2, color, 4);
      if (sel) {
        c.strokeStyle = "#f5f2ff";
        c.lineWidth = 1.5;
        c.beginPath();
        c.roundRect(x + 1.5, y + 1.5, w - 1, r - 3, 4);
        c.stroke();
        c.lineWidth = 1;
      }
      if (w > 15) {
        if (sz.lead === "singer")
          label(
            c,
            n.lyric,
            x + Math.min(12, w / 2 + 1),
            y + r / 2,
            sel ? "#322954" : "#103c38",
            Math.min(14, r - 5),
            710,
            "center",
          );
        else if (w >= 25)
          label(
            c,
            pitchName(n.pitch),
            x + Math.min(w / 2 + 1, 19),
            y + r / 2,
            "#173736",
            11,
            700,
            "center",
          );
        if (w > 39) rect(c, x + w - 4, y + 5, 1.4, r - 10, "#1739385e");
      }
    }
  }
  hit(e) {
    const dx = left(this.canvas, e) + this.x,
      dy = top(this.canvas, e) + this.y;
    const step = dx / this.cell,
      pitch = clamp(hi - Math.floor(dy / this.row), lo, hi);
    const index = this.data.song.notes.findIndex(
      (n) => n.pitch === pitch && n.at <= step && n.at + n.length > step,
    );
    const at = clamp(
      Math.floor(step / this.snap) * this.snap,
      0,
      this.last - 1,
    );
    return { index, at, pitch, step };
  }
  pointer() {
    const el = this.canvas;
    const add = (e) => {
      const { index, at, pitch } = this.hit(e);
      if (index === -1) this.cb.add(at, pitch);
    };
    el.ondblclick = (e) => {
      if (this.tool === "select") add(e);
    };
    el.onpointerdown = (e) => {
      if (e.button !== 0 || !this.data) return;
      const { index, pitch, at, step } = this.hit(e);
      if (index < 0) {
        if (this.tool === "draw") add(e);
        else if (this.tool === "select") this.cb.seek(at);
        return;
      }
      if (this.tool === "erase") {
        this.cb.remove(index);
        return;
      }
      this.cb.select(index, true);
      const note = this.data.song.notes[index];
      if (e.pointerType === "touch" && this.tool === "select") return;
      this.drag = {
        index,
        base: note,
        note,
        pitch,
        step,
        id: e.pointerId,
        edge:
          (note.at + note.length - step) * this.cell <
          Math.min(9, note.length * this.cell * 0.35),
      };
      el.setPointerCapture(e.pointerId);
    };
    el.onpointermove = (e) => {
      if (!this.data) return;
      const { index, pitch, step } = this.hit(e),
        d = this.drag;
      if (!d) {
        if (this.tool !== "select") return;
        const n = this.data.song.notes[index];
        el.style.cursor = !n
          ? "default"
          : (n.at + n.length - step) * this.cell <
              Math.min(9, n.length * this.cell * 0.35)
            ? "ew-resize"
            : "grab";
        return;
      }
      const notes = this.data.song.notes;
      const prev = notes[d.index - 1],
        next = notes[d.index + 1];
      const manual = this.data.part !== "lead";
      const a = manual
          ? Math.floor(d.base.at / this.width) * this.width
          : prev
            ? prev.at + prev.length
            : 0,
        b = manual ? a + this.width : (next?.at ?? this.last);
      const move = Math.round((step - d.step) / this.snap) * this.snap;
      d.note = { ...d.base };
      if (d.edge)
        d.note.length = clamp(
          d.base.length + move,
          1,
          Math.min(this.width, b - d.base.at),
        );
      else {
        d.note.at = clamp(d.base.at + move, a, b - d.base.length);
        d.note.pitch = clamp(
          d.base.pitch + pitch - d.pitch,
          ...this.data.range,
        );
      }
      this.invalidate();
    };
    el.onpointerup = () => {
      const d = this.drag;
      this.drag = null;
      if (d && Object.keys(d.note).some((k) => d.note[k] !== d.base[k]))
        this.cb.edit(d.index, d.note);
      this.invalidate();
    };
    el.onpointercancel = el.onlostpointercapture = () => {
      this.drag = null;
      this.invalidate();
    };
    const map = $("map");
    const jump = (e) => {
      const x =
        (left(map, e) - this.mapMargin) /
        (map.clientWidth - this.mapMargin - 2);
      this.cb.seek(clamp(x * this.last, 0, this.last), true);
    };
    map.onpointerdown = (e) => {
      if (e.button === 0 && this.data) {
        map.setPointerCapture(e.pointerId);
        jump(e);
      }
    };
    map.onpointermove = (e) => {
      if (map.hasPointerCapture(e.pointerId)) jump(e);
    };
    $("ruler").onclick = (e) => {
      const at = (left($("ruler"), e) + this.x) / this.cell;
      if (at >= this.last) return;
      if (top($("ruler"), e) < 20) this.cb.seek(Math.floor(at));
      else this.cb.bar(Math.floor(at / this.width));
    };
    $("keys").onpointerdown = (e) =>
      this.cb.hear(
        clamp(hi - Math.floor((top($("keys"), e) + this.y) / this.row), lo, hi),
      );
    $("keys").onwheel = (e) => {
      e.preventDefault();
      this.wrap.scrollTop += e.deltaY;
    };
    this.wrap.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey) {
          e.preventDefault();
          this.zoom(e.deltaY < 0 ? 2 : -2);
        }
      },
      { passive: false },
    );
  }
}
