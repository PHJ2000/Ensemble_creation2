// Sections are independent snapshots. A song never owns an input recording.
import {
  $,
  button,
  dropdown,
  icon,
  node,
  notices,
  row,
  saveFile,
} from "./ui.js";
import { EditHistory } from "./edit-history.js";
import {
  arrangeExample,
  loadExample,
  parse,
  readProject,
  request,
  tunes,
} from "./hum-api.js";
import { readFile, Transport } from "./hum-player.js";
import { drawMelody } from "./hum-roll.js";
import { time } from "./music-display.js";

export const SONG_VERSION = "sorieum-song-1";
const defaultTitle = "나의 곡";
const empty = () => ({
  version: SONG_VERSION,
  title: defaultTitle,
  sections: [],
});
const bytes = (value) => JSON.stringify(value);
const groups = { solo: "독주", pair: "두 악기", group: "소합주" };
const rhythms = {
  none: "장단 없음",
  free: "허밍 호흡",
  semachi: "세마치",
  gutgeori: "굿거리",
  jajinmori: "자진모리",
};

function action(title, key, click, disabled = false) {
  const b = button("", click, "quiet square");
  icon(b, key);
  b.title = title;
  b.setAttribute("aria-label", title);
  b.disabled = disabled;
  return b;
}

function choice(label, choices, current, update) {
  const el = dropdown(choices, current);
  el.setAttribute("aria-label", label);
  el.onchange = () => update(el.value);
  return el;
}

export class SongEditor {
  constructor({
    mic,
    shortNames,
    current,
    edit,
    detectionSettings,
    describeError,
  }) {
    this.mic = mic;
    this.instruments = shortNames;
    this.current = current;
    this.edit = edit;
    this.detectionSettings = detectionSettings;
    this.describeError = describeError;
    this.dialog = $("songDialog");
    this.player = new Transport(
      (...args) => this.paint(...args),
      () =>
        this.notice.show(
          "재생 장치가 응답하지 않아요. 소리 출력을 확인하세요.",
          true,
        ),
    );
    this.credits = new WeakMap();
    this.history = new EditHistory(24);
    this.notice = notices($("songNotice"), "problem", 4200, 7500);
    this.state = empty();
    this.saved = bytes(this.state);
    $("songClose").onclick = () => this.dialog.close();
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open) this.release();
    });
    window.addEventListener("pagehide", () => this.release());
    $("songAdd").onclick = () => this.append([this.current()]);
    $("songExample").onclick = () => this.examples();
    $("songRecord").onclick = () => this.record();
    this.picker("songFile", "songFiles", (files) => this.import(files));
    this.picker("songLoad", "songInput", (files) =>
      this.load(readProject(files[0])),
    );
    $("songClear").onclick = () => {
      if (!this.leave()) return;
      this.reset(empty());
    };
    // Reflect typing immediately but keep each completed edit as one undo step.
    $("songTitle").oninput = () => this.status();
    $("songTitle").onchange = () => {
      const title = this.title;
      $("songTitle").value = title;
      if (title !== this.state.title) this.change({ ...this.state, title });
    };
    $("songUndo").onclick = () => this.moveHistory(true);
    $("songRedo").onclick = () => this.moveHistory(false);
    $("songPreview").onclick = () => this.listen(0);
    $("songSave").onclick = () => this.save("project");
    $("songExport").onclick = () => this.save($("songFormat").value);
    $("songToggle").onclick = () =>
      this.player.active ? this.player.pause() : this.player.begin();
    $("songCursor").oninput = () =>
      this.player.seek(+$("songCursor").value / 1000);
    $("songTitle").onkeydown = (e) => {
      if (!e.isComposing && e.key === "Enter") e.target.blur();
    };
    this.dialog.onkeydown = (e) => {
      if (e.isComposing || e.target.closest("dialog") !== this.dialog) return;
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === "s") {
        e.preventDefault();
        if (e.target instanceof HTMLInputElement) e.target.blur();
        $("songSave").click();
      }
    };
  }

  picker(id, input, open) {
    const file = $(input);
    $(id).onclick = () => {
      this.player.pause();
      file.click();
    };
    file.onchange = () => {
      const items = [...file.files];
      file.value = "";
      if (items.length) open(items);
    };
  }

  get title() {
    return $("songTitle").value.normalize("NFC").trim() || defaultTitle;
  }

  get dirty() {
    return (
      (this.state.sections.length > 0 && this.title !== this.state.title) ||
      this.saved !== bytes(this.state)
    );
  }
  leave() {
    return (
      !this.dirty ||
      confirm("저장하지 않은 곡이 있어요. 구절 목록을 교체할까요?")
    );
  }

  show() {
    if (this.dialog.open) return;
    this.session = new AbortController();
    this.draw();
    this.dialog.showModal();
  }

  clearAudio() {
    $("songAudio").hidden = true;
    this.player.clear();
  }

  release() {
    this.session?.abort();
    this.busy("");
    this.clearAudio();
  }

  busy(text) {
    $("songControls").disabled = Boolean(text);
    $("songBusy").textContent = text;
    $("songBusy").hidden = !text;
  }

  async run(message, fn) {
    const signal = this.session.signal;
    if (!this.dialog.open || $("songControls").disabled || signal.aborted)
      return;
    this.player.pause();
    this.busy(message);
    try {
      await fn(signal);
    } catch (error) {
      if (!signal.aborted) {
        this.draw();
        this.notice.show(this.describeError(error), true);
      }
    } finally {
      if (!signal.aborted) this.busy("");
    }
  }

  reset(state) {
    this.history.clear();
    this.saved = bytes(state);
    this.set(state);
    $("songNotice").hidden = true;
  }

  set(state) {
    // History snapshots share the same sections until an audible edit.
    const titleOnly = state.sections === this.state.sections;
    this.state = state;
    if (titleOnly) {
      $("songTitle").value = state.title;
      this.status();
    } else {
      this.clearAudio();
      this.draw();
    }
  }

  change(next) {
    if (bytes(next) === bytes(this.state)) return;
    if (this.state.sections.length) this.history.remember(this.state);
    this.set(next);
  }

  moveHistory(back) {
    const next = this.history.move(back, this.state);
    if (next) this.set(next);
  }

  load(data) {
    return this.run("곡 파일을 확인하고 있어요", async (signal) => {
      const raw = await data;
      signal.throwIfAborted();
      const info = await parse("song/check", raw, signal);
      if (!signal.aborted && this.leave()) {
        this.credits.set(info.song.sections, info.credit);
        this.reset(info.song);
      }
    });
  }

  append(items, signal) {
    const sections = this.state.sections.concat(
      items.map((score) => ({ score, gap: 0 })),
    );
    // File and microphone imports already own the current operation.
    return signal
      ? this.check(sections, signal)
      : this.updateSections(sections);
  }

  async check(sections, signal) {
    const info = await parse(
      "song/check",
      { ...this.state, sections },
      signal,
      3,
    );
    if (signal.aborted) return;
    this.credits.set(info.song.sections, info.credit);
    this.change(info.song);
  }

  examples() {
    return this.run("허밍에서 세 가락을 찾고 있어요", async (signal) => {
      const scores = [];
      for (const [key, [title]] of Object.entries(tunes)) {
        const input = await loadExample(key, signal);
        const { score } = await parse(
          "listen",
          { audio: input.audio, title },
          signal,
          3,
        );
        arrangeExample(score, key);
        scores.push(score);
      }
      await this.append(scores, signal);
    });
  }

  record() {
    const signal = this.session.signal;
    this.player.pause();
    $("liveInstrument").value =
      this.state.sections.at(-1)?.score.instrument ||
      this.current()?.instrument ||
      "gayageum";
    this.mic.open({
      title: "새 구절 녹음",
      done: (input) => {
        if (signal.aborted || !this.dialog.open) return;
        this.run("새 가락을 찾고 있어요", async (signal) => {
          if (input.interrupted)
            throw Error("마이크 연결이 끊겼어요. 다시 불러 주세요.");
          const title = "구절 " + (this.state.sections.length + 1);
          const { score, clipped } = await this.analyse(input, title, signal);
          await this.append([score], signal);
          if (clipped && !signal.aborted)
            this.notice.show(
              "소리 일부가 잘렸어요. 추가한 구절을 확인하세요.",
              true,
            );
        });
      },
      fail: (e) => {
        if (!signal.aborted) this.notice.show(this.describeError(e), true);
      },
    });
  }

  async analyse(input, title, signal) {
    const data = await parse(
      "listen",
      { audio: input.audio, title, ...this.detectionSettings() },
      signal,
      3,
    );
    if (input.instrument) data.score.instrument = input.instrument;
    return data;
  }

  import(files) {
    return this.run("모든 구절을 확인한 뒤 함께 추가합니다", async (signal) => {
      if (files.length + this.state.sections.length > 8)
        throw Error("한 곡에 최대 8구절까지 담을 수 있어요.");
      const scores = [];
      for (const file of files) {
        signal.throwIfAborted();
        if (file.name.toLowerCase().endsWith(".json")) {
          const data = await readProject(file);
          if (data?.version === SONG_VERSION)
            throw Error("전체 곡은 ‘곡 열기’로 불러오세요.");
          // Strip any optional embedded WAV before sending a single score for validation.
          if (data && typeof data === "object") delete data.audio;
          scores.push(await parse("check", { score: data }, signal));
        } else {
          const samples = await readFile(file);
          if (samples.length > Sori.rate * 30)
            throw Error(
              "30초 이내의 구절을 선택하거나 허밍 편집기에서 먼저 구간을 고르세요.",
            );
          const title = Array.from(file.name.replace(/\.[^.]+$/, ""))
            .slice(0, 60)
            .join("");
          scores.push(
            (await this.analyse(Sori.pack(samples), title, signal)).score,
          );
        }
      }
      await this.append(scores, signal);
    });
  }

  update(i, patch) {
    const sections = this.state.sections.slice();
    sections[i] = { ...sections[i], ...patch };
    this.updateSections(sections);
  }

  updateSections(sections) {
    return this.run("구절을 확인하고 있어요", (signal) =>
      this.check(sections, signal),
    );
  }

  move(i, target) {
    const sections = this.state.sections.slice();
    const [part] = sections.splice(i, 1);
    if (target !== null) sections.splice(target, 0, part);
    this.updateSections(sections);
  }

  paint(seconds, playing) {
    $("songCursor").value = Math.round(seconds * 1000);
    $("songClock").textContent = time(seconds);
    const toggle = $("songToggle");
    const title = playing ? "일시 정지" : "전체 곡 재생";
    if (toggle.title !== title) {
      toggle.title = title;
      toggle.setAttribute("aria-label", title);
      icon(toggle, playing ? "pause" : "play");
    }
    this.highlight(seconds);
  }

  highlight(seconds = this.player.position()) {
    const t = seconds * 1000;
    for (const el of $("songList").children) {
      const active =
        !$("songAudio").hidden && t >= +el.dataset.start && t < +el.dataset.end;
      el.classList.toggle("playing", active);
    }
  }

  listen(start) {
    this.player.open();
    this.run("구절을 이어서 연주하고 있어요", async (signal) => {
      if (!this.player.rendered) {
        const data = await (
          await request("song/play", this.state, signal, 3)
        ).arrayBuffer();
        signal.throwIfAborted();
        this.player.load(data, null, { lead: 100 });
        $("songCursor").max = Math.round(this.player.length * 1000);
        $("songEnd").textContent = time(this.player.length);
      }
      $("songAudio").hidden = false;
      this.player.seek(start / 1000);
      this.player.begin();
    });
  }

  save(kind) {
    const song = this.state;
    this.run("곡을 파일로 만들고 있어요", async (signal) => {
      const blob = await (await request("song/" + kind, song, signal)).blob();
      signal.throwIfAborted();
      const result = await saveFile(
        blob,
        song.title + (kind === "project" ? ".song.json" : "." + kind),
      );
      if (signal.aborted) return;
      if (kind === "project") {
        this.notice.project(
          result,
          () => this.state === song && this.title === song.title,
          () => {
            this.saved = bytes(song);
            this.status();
          },
        );
      } else this.notice.show(result.message);
    });
  }

  status() {
    const n = this.state.sections.length;
    const dirty = this.dirty;
    $("songState").textContent = dirty ? "미저장" : "저장됨";
    $("song").title = n
      ? this.state.title + " · " + n + "구절" + (dirty ? " · 미저장" : "")
      : "여러 구절로 한 곡 만들기";
    $("song").classList.toggle("pending", dirty);
    $("songUndo").disabled = !this.history.canUndo;
    $("songRedo").disabled = !this.history.canRedo;
    this.notice.refresh();
  }

  draw() {
    const { sections, title } = this.state;
    $("songTitle").value = title;
    this.status();
    $("songEmpty").hidden = sections.length > 0;
    $("songWork").hidden = !sections.length;
    $("songAdd").hidden = !this.current();
    $("songAdd").title = this.current()?.title || "";
    for (const key of ["songFile", "songAdd", "songRecord"])
      $(key).disabled = sections.length >= 8;
    $("songSave").disabled = !sections.length;
    const list = $("songList");
    list.replaceChildren();
    let start = 0;
    sections.forEach(({ score, gap }, i) => {
      const item = node("li");
      const last = i === sections.length - 1;
      const position = start;
      item.dataset.start = position;
      start += score.duration + (last ? 0 : gap);
      item.dataset.end = start;
      const num = i + 1;
      const seek = action(num + "번째 구절부터 듣기", "play", () =>
        this.listen(position),
      );
      const name = button(
        score.title,
        () => {
          if (this.edit(score)) this.dialog.close();
        },
        "link songPartTitle",
      );
      name.title = score.title + " · 허밍 편집기에서 열기";
      icon(name, "pen");
      const actions = row(
        action(num + "번째 구절 앞으로", "prev", () => this.move(i, i - 1), !i),
        action(num + "번째 구절 뒤로", "next", () => this.move(i, i + 1), last),
        action(
          num + "번째 구절 복제",
          "layers",
          () => {
            const next = sections.slice();
            next.splice(i + 1, 0, sections[i]);
            this.updateSections(next);
          },
          sections.length >= 8,
        ),
        action(
          num + "번째 구절 삭제",
          "trash",
          () => this.move(i, null),
          sections.length === 1,
        ),
      );
      actions.classList.add("songPartActions");
      const header = row(
        node("b", String(num).padStart(2, "0")),
        seek,
        name,
        node("small", time(position / 1000)),
        actions,
      );
      header.classList.add("songPartHead");
      const canvas = node("canvas");
      canvas.width = 1240;
      canvas.height = 70;
      const pitch = score.notes.map((n) => n.pitch);
      drawMelody(
        canvas,
        score.notes,
        Math.min(...pitch) - 2,
        Math.max(...pitch) + 2,
        i % 2 ? "#ad4929" : "#216c5b",
      );
      const field = (label, key, opts) =>
        choice(num + "번째 구절 " + label, opts, score[key], (v) =>
          this.update(i, { score: { ...score, [key]: v } }),
        );
      const controls = row(
        field("악기", "instrument", this.instruments),
        field("편성", "ensemble", groups),
        field("장단", "rhythm", rhythms),
      );
      controls.classList.add("songPartControls");
      if (!last) {
        const gaps = { 0: "바로 연결" };
        for (const v of [
          100,
          200,
          300,
          500,
          750,
          1000,
          1500,
          2000,
          3000,
          4000,
          gap,
        ])
          if (v) gaps[v] = v / 1000 + "초 쉼";
        controls.append(
          choice(num + "번째 구절 뒤 쉼", gaps, gap, (v) =>
            this.update(i, { gap: +v }),
          ),
        );
      }
      if (this.current()) {
        const replace = button(
          "현재 가락으로 교체",
          () => this.update(i, { score: structuredClone(this.current()) }),
          "link",
        );
        replace.title = this.current().title + " · " + num + "번째 구절에 적용";
        controls.append(replace);
      }
      item.append(header, canvas, controls);
      list.append(item);
    });
    $("songDuration").textContent =
      sections.length + "구절 · " + time(start / 1000);
    $("songCredits").textContent = this.credits.get(sections) || "";
    this.highlight();
  }
}
