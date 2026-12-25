import { $, bindTitle, notices, press, icon } from "./ui.js";
import { clamp, time } from "./music-display.js";
import { mapFiles } from "./band-mapping.js";
import { BandMonitor } from "./band-monitor.js";
import { BandLesson } from "./band-lesson.js";
import { Concert } from "./band-concert.js";
import { EditHistory } from "./edit-history.js";
import { parse, request } from "./hum-api.js";
import { Transport, Preview, ClipPlayer } from "./hum-player.js";
import {
  update,
  levels,
  promote,
  retainedInputs,
  fitInputs,
  changeInstrument,
  pending,
} from "./band-state.js";
import {
  drawTracks,
  drawHeader,
  focusSettings,
  focusAfterEdit,
  updateMode,
  reflectAudition,
  showDetail,
  reflectTracks,
  reflectBalance,
  syncHint,
  inspector,
  paintTime,
  panLabel,
} from "./band-view.js";
import {
  readTake,
  choose,
  listen,
  example,
  download,
  reopen,
} from "./band-io.js";
import {
  newSession,
  blank,
  sized,
  hasInput,
  hasMelody,
  readyToFill,
  vacant,
  playable,
  putTake,
  clearTake,
  checkSingle,
  fillVacancies,
  replaceBacking,
  rowId,
} from "./band-seats.js";
export { BAND_VERSION } from "./band-state.js";

export class BandRoom {
  constructor({ mic, current, edit, detectionSettings, describeError }) {
    Object.assign(this, {
      mic,
      current,
      edit,
      detectionSettings,
      describeError,
    });
    this.dialog = $("bandDialog");
    this.history = new EditHistory(20);
    this.notice = notices($("bandNotice"), "problem", 4000, 7200);
    this.preview = new Preview();
    this.monitor = new BandMonitor();
    this.buffers = new Map();
    this.player = new Transport(
      (s, on) => paintTime(this, s, on),
      () => this.fail(Error("재생 장치를 확인하세요.")),
    );
    this.clip = new ClipPlayer(
      this.player,
      $("bandListen"),
      "허밍 원음",
      (on) => reflectAudition(this, on ? "raw" : null),
    );
    this.single = new ClipPlayer(this.player, null, null, (on) =>
      reflectAudition(this, on ? "listen" : null),
    );
    this.state = null;
    this.details = false;
    this.index = 0;
    this.saved = "";
    this.title = bindTitle(
      $("bandTitle"),
      "나의 합주",
      () => this.status(),
      (title) => {
        if (this.state && this.state.band.title !== title)
          this.local({ ...this.state.band, title });
      },
    );
    this.lesson = new BandLesson(this);
    this.concert = new Concert(this);
    this.bindWindow();
    this.bindSetup();
    this.bindTransport();
    this.bindTracks();
    this.bindFiles();
  }
  bindWindow() {
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open && this.session && !this.session.signal.aborted)
        this.release();
    });
    window.addEventListener("pagehide", () => this.release());
    window.addEventListener("keydown", (e) => {
      if (
        !this.dialog.open ||
        document.querySelector("dialog[open]:not(#bandDialog)") ||
        e.isComposing ||
        this.busy ||
        !this.state
      )
        return;
      const seeking = e.target === $("bandSeek");
      if (
        e.code === "Escape" &&
        $("bandBoard").classList.contains("overview") &&
        (seeking || !e.target.closest("input,select"))
      ) {
        e.preventDefault();
        this.overview(false);
        $("bandOverview").focus({ preventScroll: true });
        return;
      }
      if (e.code === "Escape" && this.details && !e.target.closest("select")) {
        e.preventDefault();
        this.showSettings(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && ["KeyS", "KeyO"].includes(e.code)) {
        e.preventDefault();
        if (e.code === "KeyS") this.save("project");
        else this.pick("load");
        return;
      }
      if (
        e.target.closest("input,select,textarea") &&
        !(seeking && e.code === "Space")
      )
        return;
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
        e.preventDefault();
        this.undo(!e.shiftKey);
      } else if (e.code === "Space" && !e.target.closest("button,summary")) {
        e.preventDefault();
        if (!e.repeat && playable(this.state)) this.play();
      }
    });
    $("bandUse").onclick = $("lessonUse").onclick = () => this.useInstruments();
    $("bandRetry").onclick = () => this.prepare();
  }
  bindSetup() {
    $("bandBring").onclick = () => {
      const current = this.current();
      if (current && !hasInput(this.state.band)) {
        this.run("독주의 허밍을 1번에 놓고 있어요", (signal) =>
          this.replace(current, 0, signal),
        );
      }
    };
    $("bandReturn").onclick = () => this.showSettings(false);
    $("bandClose").onclick = () => this.close();
    const start = (action) =>
      this.rowAction(this.auto ? 0 : this.index, action);
    $("bandStartMic").onclick = () => start("record");
    $("bandStartFile").onclick = () => start("file");
    $("bandFile").onclick = () => this.pick("start");
    $("bandFive").onclick = () => this.demo(5);
    $("bandTwelve").onclick = () => this.demo(12);
    $("bandHow").onclick = () => $("help").click();
    for (const id of ["bandTools", "bandMixer"]) {
      const toggle = $(id);
      toggle.onclick = () =>
        toggle.setAttribute(
          "aria-expanded",
          String(toggle.getAttribute("aria-expanded") !== "true"),
        );
    }
    $("bandSizes").onclick = (event) => {
      const n = +event.target.closest("[data-size]")?.dataset.size;
      if (!n || !this.state || this.busy || n === this.state.band.layers.length)
        return;
      try {
        const next = sized(this.state.band, n);
        const added = readyToFill(next).filter(
          (i) => i >= this.state.band.layers.length,
        );
        this.place(
          next,
          this.state.inputs,
          Math.min(n - 1, this.index),
          this.auto ? added : [],
          this.lesson.step === 2 && n === 12,
        );
      } catch (error) {
        this.fail(error);
      }
    };
    $("bandAuto").onclick = () => this.mode(true);
    $("bandSeparate").onclick = () => this.mode(false);
    $("bandFill").onclick = () => {
      const { band, inputs } = this.state;
      this.place(band, inputs, this.index, readyToFill(band));
    };
    $("bandErase").onclick = () => this.resetSource(false);
    $("bandRelink").onclick = () => this.resetSource(true);
    $("bandGuideToggle").onclick = () => this.guide(!$("bandGuide").checked);
    $("bandLoad").onclick = () => this.pick("load");
    $("bandExample").onclick = () => this.demo(8);
    $("bandUndo").onclick = () => this.undo(true);
    $("bandRedo").onclick = () => this.undo(false);
    $("bandClear").onclick = () => {
      if (this.lesson.pristine) return this.lesson.exit();
      if (!this.leave()) return;
      if (this.exampleStart) this.restoreSetup(this.exampleStart);
      else {
        this.reset(newSession(), true);
        window.scrollTo(0, 0);
        this.draw();
      }
    };
    $("bandSave").onclick = () => this.save("project");
    $("bandExport").onclick = () => this.save($("bandFormat").value);
    $("bandSaveStem").onclick = () => this.save("stem");
    $("bandSavePart").onclick = () => this.save("part");
    $("bandFormat").onchange = () => this.include();
  }
  bindTransport() {
    $("bandOverview").onclick = () =>
      this.overview(!$("bandBoard").classList.contains("overview"));
    $("bandPlay").onclick = () => this.play();
    $("bandBlend").onclick = () => this.setBlend(!this.state.band.blend);
    $("bandBalance").onclick = () => this.setBlend(true, true);
    $("bandHome").onclick = () => this.player.seek(0);
    $("bandSeek").oninput = () => this.player.seek(+$("bandSeek").value / 1000);
    $("bandSeek").onkeydown = (event) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        !["ArrowLeft", "ArrowRight"].includes(event.key)
      )
        return;
      event.preventDefault();
      const step =
        (event.shiftKey ? 0.1 : 1) * (event.key === "ArrowLeft" ? -1 : 1);
      this.player.seek(this.player.position() + step);
    };
    $("bandLoop").onclick = () => {
      const on = !this.player.loop;
      const playing = this.player.active;
      this.player.pause();
      this.player.loop = on ? [0, this.player.length] : null;
      press($("bandLoop"), on);
      if (playing) this.player.begin();
    };
    for (const button of $("bandReference").querySelectorAll("[data-hear]")) {
      button.onclick = () => {
        this.single.stop();
        this.clip.stop();
        this.listenAs(button.dataset.hear);
        this.mix();
      };
    }
  }
  listenAs(mode) {
    this.hear = mode;
    for (const button of $("bandReference").querySelectorAll("[data-hear]"))
      press(button, button.dataset.hear === mode);
    paintTime(this, this.player.position(), this.player.active);
  }
  resetReference() {
    $("bandInclude").checked = false;
    this.listenAs("music");
  }
  setBlend(blend, reset = false) {
    const { band, inputs } = this.state;
    const example = this.exampleState === this.state && !this.dirty;
    const resume = this.player.active || this.waitPlay;
    const layers = reset
      ? band.layers.map((p) =>
          p.role === "empty"
            ? p
            : { ...p, auto_mix: !p.locked && p.gain !== 0 },
        )
      : band.layers;
    this.run("합주 소리를 맞추고 있어요", async (signal) => {
      const data = await this.validate({ ...band, blend, layers }, [], signal);
      await this.accept(data, inputs, signal, {
        index: this.index,
        compare: example,
        play: resume,
      });
      if (reset)
        this.notice.show(
          "음량과 좌우 위치를 맞췄어요. 고정한 줄과 음량이 0인 줄은 그대로예요.",
        );
    });
  }
  bindTracks() {
    $("bandAdd").onclick = () =>
      choose(
        this.info,
        this.info.limit - this.state.band.layers.length,
        (patches) => this.add(patches),
      );
    $("bandLineup").onclick = () => {
      const { band } = this.state;
      if (!hasInput(band)) {
        choose(
          this.info,
          this.info.limit,
          (patches) => {
            const layers = patches.map(blank);
            this.place({ ...band, layers }, [], 0, []);
          },
          "setup",
          band.layers.map((p) => p.patch),
        );
        return;
      }
      choose(
        this.info,
        this.info.limit - retainedInputs(this.state).length,
        (patches) => this.recommend(patches),
        "replace",
      );
    };
    $("bandImport").onclick = () => this.pick("add");
    $("bandMixReset").onclick = () => {
      const band = this.state.band;
      this.local({
        ...band,
        layers: band.layers.map((p) => ({ ...p, solo: false, mute: false })),
      });
    };
    $("bandRhythm").onchange = () => {
      this.rhythmChoice = $("bandRhythm").value;
    };
    $("bandRecommend").onclick = () => this.recommend();
    $("bandFocus").onchange = () =>
      this.apply({ ...this.state.band, foreground: $("bandFocus").checked });
    $("bandRole").onchange = () =>
      this.change({ role: $("bandRole").value, locked: true });
    $("bandLock").onchange = () =>
      this.local(
        update(this.state.band, this.index, { locked: $("bandLock").checked }),
      );
    $("bandPan").oninput = () =>
      this.fader(this.index, "pan", +$("bandPan").value);
    $("bandPan").onchange = () => this.finishFader();
    $("bandSwap").onclick = () => this.pick("replace");
    $("bandListen").onclick = () => {
      this.waitPlay = false;
      this.single.stop();
      this.clip.toggle(this.state.inputs[this.index]?.samples);
    };
    $("bandReplace").onclick = () => this.record(this.index);
    $("bandGuide").onchange = () => this.guide($("bandGuide").checked);
    $("recordAlong").onchange = () => this.guide($("recordAlong").checked);
    $("bandSync").onchange = () => this.change({ sync: $("bandSync").value });
    $("bandOffset").onchange = () =>
      this.change({
        offset: clamp(Math.round(+$("bandOffset").value), -5000, 5000),
      });
    $("bandCurrent").onclick = () => {
      const current = this.current();
      if (current)
        this.run("현재 가락을 반영하고 있어요", (signal) =>
          this.replace(current, this.index, signal),
        );
    };
    $("bandEdit").onclick = () => {
      const layer = this.state.band.layers[this.index];
      if (!layer.score) return;
      this.player.pause();
      const item = this.info.instruments[layer.patch];
      const part =
        item.group === "국악" && !item.drum
          ? { ...layer.score, instrument: layer.patch }
          : layer.score;
      if (this.edit(part, this.state.inputs[this.index])) this.close();
    };
    $("bandRemove").onclick = () => this.remove();
    $("bandDuplicate").onclick = () => this.duplicate();
    $("bandMain").onclick = () => {
      const { band, inputs } = promote(this.state, this.index);
      this.place(band, inputs, 0, this.auto ? readyToFill(band) : []);
    };
  }
  bindFiles() {
    $("bandFiles").onchange = () => {
      const picker = $("bandFiles");
      const files = [...picker.files];
      picker.value = "";
      const selected = this.picking;
      this.picking = null;
      if (files.length && this.state === selected?.state)
        this.import(files, selected.intent, selected.target);
    };
    $("bandFiles").oncancel = () => {
      this.picking = null;
    };

    const marker = () => this.dialog.querySelector(".dropHere");
    const clear = () => marker()?.classList.remove("dropHere");
    const target = (e) => e.target.closest("#bandTracks > li, #bandWelcome");
    this.dialog.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (this.busy || !e.dataTransfer.types.includes("Files")) return;
      if (marker() !== target(e)) clear();
      target(e)?.classList.add("dropHere");
      e.dataTransfer.dropEffect = "copy";
    });
    this.dialog.addEventListener("dragleave", (e) => {
      if (!e.relatedTarget || !marker()?.contains(e.relatedTarget)) clear();
    });
    this.dialog.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      clear();
      const files = [...e.dataTransfer.files];
      if (!this.state || this.busy || !files.length || !this.dialog.open)
        return;
      const row = target(e);
      if (
        row &&
        files.length === 1 &&
        !files[0].name.toLowerCase().endsWith(".band.json")
      ) {
        const i = +row.dataset.index;
        this.select(i);
        this.import(files, "replace", i);
      } else this.drop(files);
    });
  }
  drop(files) {
    if (!files.length || !this.state || this.busy) return;
    const isProject =
      files.length === 1 && files[0].name.toLowerCase().endsWith(".band.json");
    this.import(files, isProject ? "load" : "add");
  }
  guide(on) {
    $("bandGuide").checked = $("recordAlong").checked = on;
    $("bandGuideHint").hidden = !on;
    press($("bandGuideToggle"), on);
  }
  overview(on) {
    if ($("bandBoard").classList.contains("overview") === on) return;
    if (on) {
      this.details = false;
      showDetail(this);
    }
    $("bandBoard").classList.toggle("overview", on);
    const button = $("bandOverview");
    button.lastChild.textContent = on ? "편집 보기" : "한눈에 보기";
    button.title = on
      ? "허밍 입력과 음량 조절로 돌아가기 (Esc)"
      : "모든 악기의 연주 구간을 한눈에 보기";
    if (on && $("bandTracks").getBoundingClientRect().top < 0)
      $("bandTracks").scrollIntoView({ block: "start" });
  }
  showSettings(open, i = this.index) {
    if (open) this.overview(false);
    if (!this.state) return;
    this.select(i);
    this.details = open;
    showDetail(this);
    focusSettings(this, open);
  }
  get auto() {
    return this.state?.band.accompany !== false;
  }
  mode(auto) {
    if (this.auto === auto) return;
    // A mode change is an undoable mix edit. Suspended parts keep all their
    // settings and reappear unchanged when accompaniment is switched on.
    const band = { ...this.state.band, accompany: auto };
    this.place(
      band,
      this.state.inputs,
      this.index,
      auto ? readyToFill(band) : [],
    );
  }
  resetSource(relink) {
    const { band, inputs } = clearTake(this.state, this.index);
    this.place(band, inputs, this.index, relink ? [this.index] : []);
  }
  snapshotSetup() {
    const { state, saved, history, index, details, rhythmChoice } = this;
    return { state, saved, history, index, details, rhythmChoice };
  }
  restoreSetup(previous) {
    this.clearAudio();
    this.guide(false);
    Object.assign(this, previous);
    this.exampleStart = this.exampleState = null;
    $("bandNotice").hidden = true;
    this.resetReference();
    this.draw();
    window.scrollTo(0, 0);
  }
  useInstruments() {
    const previous = this.lesson.pristine
      ? this.lesson.previous
      : this.exampleState === this.state
        ? this.exampleStart
        : null;
    if (!previous) return;
    const layers = this.state.band.layers.map((p, i) => blank(p.patch, i));
    const next = { ...previous.state.band, layers };
    this.run("악기만 가져오고 있어요", async (signal) => {
      const data = await this.validate(next, [], signal);
      signal.throwIfAborted();
      this.lesson.detach();
      this.restoreSetup(previous);
      await this.accept(data, [], signal);
      this.details = false;
      showDetail(this);
      this.notice.show(
        "예시를 비웠어요. 원하는 악기 줄에서 녹음하거나 파일을 넣어 보세요.",
      );
    });
  }
  demo(count) {
    if (!this.state || hasInput(this.state.band)) return;
    this.player.open();
    this.run("바람길 예시를 열고 있어요", async (signal) => {
      // The five- and twelve-desk examples take the same path as dropping
      // the original WAV on row 1. Don't preselect the rhythm for them.
      const automatic = count !== 8;
      const take = await example(signal, "wind", !automatic);
      const { band, inputs } = putTake(newSession(count), 0, take);
      const data = automatic
        ? await this.validate(band, readyToFill(band), signal)
        : await parse(
            "band/recommend",
            { score: take.score, chooseLead: true, blend: true },
            signal,
          );
      signal.throwIfAborted();
      const previous = this.snapshotSetup();
      this.history = new EditHistory(20);
      await this.accept(data, inputs, signal, {
        fresh: true,
        saved: true,
        play: automatic,
      });
      this.exampleStart = previous;
      this.exampleState = this.state;
      this.status();
    });
  }
  close() {
    if (!this.dialog.open) return;
    this.release();
    this.dialog.close();
    $("soloRoom").hidden = false;
    $("band").removeAttribute("aria-current");
    $("bandClose").setAttribute("aria-current", "page");
    document.title =
      (this.current()?.score.title || "허밍 독주") + " · 소리이음";
    window.scrollTo(0, 0);
  }
  get dirty() {
    return (
      !this.lesson.pristine &&
      pending(this.state, this.saved, this.title.read())
    );
  }
  leave() {
    return (
      !this.dirty ||
      confirm("저장하지 않은 합주가 있어요. 기존 합주를 닫을까요?")
    );
  }
  show(loading = false) {
    if (this.dialog.open) return;
    this.session = new AbortController();
    $("soloRoom").hidden = true;
    $("bandClose").removeAttribute("aria-current");
    $("band").setAttribute("aria-current", "page");
    this.dialog.show();
    $("bandFiles").value = "";
    window.scrollTo(0, 0);
    const existing = this.current();
    const firstVisit = !this.state;
    if (!this.state) this.reset(newSession(), true);
    this.draw();
    if (loading) return;
    if (firstVisit && existing) {
      this.run("주선율에 어울리는 편성을 찾고 있어요", (signal) =>
        this.start(existing, signal, false),
      );
    } else if (!this.info) {
      this.prepare();
    } else if (playable(this.state)) this.rebuild(false);
  }
  prepare() {
    $("bandConnection").hidden = true;
    $("bandNotice").hidden = true;
    return this.run("악기 목록을 준비하고 있어요", () => this.draw());
  }
  clearAudio(retain = false) {
    if (!retain) this.buffers.clear();
    this.single.stop();
    this.clip.stop();
    this.preview.cancel();
    this.player.clear();
    this.monitor.clear();
    this.waitPlay = false;
    this.ready = this.rendering = false;
    if (this.lesson?.active) this.lesson.show();
    $("bandProgress").textContent = "";
    $("bandLoop").disabled =
      $("bandSeek").disabled =
      $("bandGuide").disabled =
        true;
    press($("bandLoop"), false);
  }
  release() {
    this.concert.close();
    this.picking = null;
    this.session?.abort();
    this.guide(false);
    this.finishFader();
    this.clearAudio();
    this.block("");
    $("bandGuide").checked = false;
    this.resetReference();
  }
  fail(error) {
    if (error.name !== "AbortError")
      this.notice.show(this.describeError(error), true);
  }
  block(message) {
    this.busy = !!message;
    $("bandControls").disabled =
      $("bandLoad").disabled =
      $("bandSave").disabled =
        this.busy;
    $("bandBusy").hidden = !message;
    this.dialog.setAttribute("aria-busy", String(this.busy));
    $("bandBusy").textContent = message;
  }
  async run(message, task) {
    const signal = this.session?.signal;
    if (!signal || signal.aborted || this.busy || !this.dialog.open) return;
    this.finishFader();
    this.single.stop();
    this.clip.stop();
    this.waitPlay = false;
    this.player.pause();
    const restoreFocus = focusAfterEdit(this);
    this.block(message);
    try {
      if (!this.info) {
        const info = await parse("band/info", null, signal);
        signal.throwIfAborted();
        this.info = info;
        $("bandConnection").hidden = true;
        $("bandPalette").options[1].disabled = !info.orchestra;
      }
      await task(signal);
    } catch (error) {
      if (!signal.aborted) {
        this.draw();
        if (!this.info) $("bandConnection").hidden = false;
        this.fail(error);
        if (
          this.state &&
          playable(this.state) &&
          !this.ready &&
          !this.rendering
        )
          this.rebuild(false);
      }
    } finally {
      if (!signal.aborted) {
        this.block("");
        restoreFocus();
      }
    }
  }
  reset(state, saved = false) {
    this.exampleStart = this.exampleState = null;
    this.clearAudio();
    this.history.clear();
    this.details = false;
    this.guide(false);
    this.state = state;
    this.index = 0;
    this.saved = saved ? JSON.stringify(state.band) : "";
    this.rhythmChoice = null;
    $("bandChooseLead").checked = false;
    this.resetReference();
    $("bandNotice").hidden = true;
  }
  async accept(
    data,
    inputs,
    signal,
    {
      fresh = false,
      saved = false,
      index = 0,
      lesson = false,
      compare = false,
      play = false,
    } = {},
  ) {
    signal.throwIfAborted();
    if (!lesson) this.lesson.detach();
    const { band, ...meta } = data;
    const state = { band, meta, inputs: fitInputs(inputs, band.layers.length) };
    if (fresh) {
      this.reset(state, saved);
      window.scrollTo(0, 0);
    } else {
      if (compare) {
        // Auditioning the built-in example is reversible without turning
        // it into an unsaved draft or throwing away the prior setup.
        this.exampleState = state;
        this.saved = JSON.stringify(band);
      } else this.history.remember(this.state);
      if (state.inputs[0] !== this.state.inputs[0]) this.resetReference();
      this.state = state;
      this.index = index;
    }
    this.draw();
    this.rebuild(play);
  }
  start(take, signal, chooseLead = true) {
    return parse(
      "band/recommend",
      { score: take.score, chooseLead, blend: true },
      signal,
    ).then((data) => this.accept(data, [take.input], signal, { fresh: true }));
  }
  load(project) {
    if (!this.leave()) return;
    return this.run("합주를 열고 있어요", async (signal) => {
      const { data, inputs } = await reopen(project, signal);
      await this.accept(data, inputs, signal, { fresh: true, saved: true });
    });
  }
  validate(band, fill, signal) {
    if (!fill.length)
      return parse("band/check", { band, balance: true }, signal);
    return parse("band/recommend", { band, fill }, signal);
  }
  async commit(band, inputs, index, signal, fill = [], lesson = false) {
    const data = await this.validate(band, fill, signal);
    await this.accept(data, inputs, signal, { index, lesson });
  }
  place(band, inputs, index, fill, lesson = false) {
    return this.run(
      fill.length
        ? "빈 줄에 반주를 채우고 있어요"
        : "악기 구성을 확인하고 있어요",
      (signal) =>
        this.commit(band, inputs, index, signal, fill, lesson).then(() => {
          if (lesson) this.lesson.resized();
        }),
    );
  }
  apply(band, inputs = this.state.inputs, index = this.index) {
    return this.run("트랙을 확인하고 있어요", (signal) =>
      this.commit(band, inputs, index, signal),
    );
  }
  local(band) {
    this.lesson.detach();
    this.single.stop();
    this.clip.stop();
    this.finishFader();
    this.history.remember(this.state);
    this.state = { ...this.state, band };
    this.mix();
    this.status();
    reflectTracks(this);
    inspector(this);
  }
  change(values) {
    return this.apply(update(this.state.band, this.index, values));
  }
  toggle(i, key) {
    this.select(i);
    const { band } = this.state;
    const value = !band.layers[i][key];
    const change = { [key]: value };
    if (value) change[key === "solo" ? "mute" : "solo"] = false;
    this.local(update(band, i, change));
  }
  fader(i, key, value) {
    this.lesson.detach();
    this.single.stop();
    this.clip.stop();
    if (!this.drag) this.drag = this.state;
    this.state = {
      ...this.state,
      band: update(this.state.band, i, { [key]: value, auto_mix: false }),
    };
    this.index = i;
    this.mix();
    reflectBalance(this.state.band);
    reflectTracks(this);
    $("bandSide").textContent = panLabel(this.state.band.layers[i].pan);
    this.status();
  }
  finishFader() {
    if (!this.drag) return;
    this.history.remember(this.drag);
    this.drag = null;
    this.status();
    inspector(this);
  }
  undo(back) {
    this.single.stop();
    this.clip.stop();
    this.finishFader();
    const next = this.history.move(back, this.state);
    if (!next) return;
    this.lesson.detach();
    const same = next.meta === this.state.meta;
    if (next.inputs[0] !== this.state.inputs[0]) this.resetReference();
    this.state = next;
    this.index = Math.min(this.index, next.band.layers.length - 1);
    this.draw();
    if (same) this.mix();
    else this.rebuild(false);
  }
  recommend(lineup) {
    const { band } = this.state;
    this.run("주선율을 기준으로 다시 편성하고 있어요", async (signal) => {
      const answer = await parse(
        "band/recommend",
        {
          band,
          palette: lineup ? "korean" : $("bandPalette").value,
          rhythm: $("bandRhythm").value,
          chooseLead: !lineup && $("bandChooseLead").checked,
          lineup,
        },
        signal,
      );
      signal.throwIfAborted();
      this.rhythmChoice = null;

      await this.accept(answer, retainedInputs(this.state), signal);
      this.notice.show("직접 넣은 허밍과 고정한 악기는 그대로 유지했어요.");
    });
  }
  instrument(i, key) {
    const { band } = this.state;
    this.apply(
      update(
        band,
        i,
        changeInstrument(band.layers[i], key, this.info.instruments[key].drum),
      ),
      this.state.inputs,
      i,
    );
  }
  add(patches) {
    const { band } = this.state;
    if (!patches.length) return;
    const start = band.layers.length;
    const added = patches.map((key, i) => blank(key, start + i));
    const next = { ...band, layers: band.layers.concat(added) };
    const indices = this.auto
      ? readyToFill(next).filter((i) => i >= start)
      : [];
    this.run("선택한 악기를 추가하고 있어요", async (signal) => {
      const data = await this.validate(next, indices, signal);
      // Explicit additions keep their instrument on the next recommendation.
      for (const index of indices) data.band.layers[index].locked = true;
      await this.accept(data, this.state.inputs, signal, { index: start });
    });
  }
  duplicate() {
    const { band, inputs } = this.state;
    const p = band.layers[this.index];
    const next =
      p.role === "empty"
        ? blank(p.patch, band.layers.length)
        : {
            ...p,
            role: this.index ? p.role : "take",
            solo: false,
            locked: true,
          };
    this.apply(
      { ...band, layers: [...band.layers, next] },
      [...inputs, inputs[this.index]],
      band.layers.length,
    );
  }
  remove() {
    if (!this.index) return;
    const { band, inputs } = this.state;
    const keep = (_, i) => i !== this.index;
    this.apply(
      { ...band, layers: band.layers.filter(keep) },
      inputs.filter(keep),
      this.index - 1,
    );
  }
  async replace(take, index, signal) {
    const first = !hasMelody(this.state.band) && index === 0;
    const patch = this.state.band.layers[index].patch;
    const instrument = this.info.instruments[patch];
    const { band, inputs } = putTake(this.state, index, take, this.info);
    const fill = first && this.auto ? readyToFill(band) : [];
    await this.commit(band, inputs, index, signal, fill);
    const label = rowId(index) + " " + instrument.name;
    this.notice.show(
      label +
        (index ? "에 별도 허밍을 넣었어요." : "에 주선율을 넣었어요.") +
        (fill.length ? " 빈 " + fill.length + "줄에 반주를 배정했어요." : "") +
        (index ? " " + syncHint(this.state, index) : ""),
    );
  }
  audition(index) {
    this.waitPlay = false;
    this.clip.stop();
    if (this.single.source) return this.single.stop();
    if (!this.ready || !this.player.rendered) return;
    const buffer = this.player.rendered.output[index ? "t" + index : "lead"];
    const events = this.state.meta.tracks[index];
    if (!buffer || !events.length) return;
    // Audition just this rendered instrument, without changing solo/mute,
    // undo, the saved mix or the playhead of the full ensemble.
    const start = Math.max(0, events[0][0] / 1000 - 0.08);
    // Leave the instrument tail intact, then release the button. A short
    // entry should not leave the listener waiting through the other parts.
    const end =
      Math.max(...events.map(([at, span]) => at + span)) / 1000 + 1.65;
    this.single.start(buffer, start, end);
    this.lesson.heard(index);
  }
  rowAction(index, action) {
    if (this.busy || !this.state) return;
    this.select(index);
    if (action === "record") this.record(index);
    else if (action === "file") this.pick("replace");
    else if (action === "listen") this.audition(index);
    else if (action === "raw") $("bandListen").click();
  }
  pick(intent) {
    this.single.stop();
    this.clip.stop();
    this.waitPlay = false;
    this.player.pause();
    this.picking = { intent, target: this.index, state: this.state };
    $("bandFiles").multiple = intent === "add" || intent === "start";
    $("bandFiles").click();
  }
  import(files, intent, target = this.index) {
    const fresh = intent === "start" || intent === "load";
    if (intent === "load" && !this.leave()) return;
    const initial = fresh
      ? 0
      : this.state.band.layers.length - vacant(this.state.band).length;
    this.run("허밍 파일을 확인하고 있어요", async (signal) => {
      if (intent === "replace")
        checkSingle(this.state.band, target, files.length);
      if (files.length + initial > this.info.limit && intent !== "replace")
        throw Error("한 합주에 최대 12개 트랙까지 추가할 수 있어요.");
      const takes = [];
      for (const file of files) {
        if (files.length > 1)
          this.block(
            `허밍을 분석하고 있어요 · ${takes.length + 1} / ${files.length}`,
          );
        const take = await readTake(
          file,
          this.detectionSettings(),
          signal,
        ).catch((error) => {
          if (files.length < 2 || signal.aborted) throw error;
          throw Error(
            takes.length +
              1 +
              "번째 파일 ‘" +
              file.name.slice(0, 64) +
              "’ · " +
              this.describeError(error),
          );
        });
        signal.throwIfAborted();
        if (take.project) {
          if (
            (!fresh && (intent === "replace" || hasInput(this.state.band))) ||
            files.length !== 1
          )
            throw Error(
              "합주 프로젝트는 위쪽 ‘작업 열기’에서 한 개씩 열어 주세요.",
            );
          if (intent !== "load" && !this.leave()) return;
          const { data, inputs } = await reopen(take.project, signal);
          await this.accept(data, inputs, signal, { fresh: true, saved: true });
          return;
        }
        takes.push(take);
      }
      if (intent === "load")
        await this.start(takes[0], signal, !!takes[0].suggestions);
      else if (
        intent === "replace" ||
        (intent === "start" && takes.length === 1)
      )
        await this.replace(takes[0], intent === "replace" ? target : 0, signal);
      else {
        const proposed =
          takes.length > 1 || replaceBacking(this.state.band)
            ? await mapFiles(this, takes, files, signal)
            : fillVacancies(this.state, takes, this.info);
        signal.throwIfAborted();
        if (!proposed) return;
        const { band, inputs, index } = proposed;
        const fill =
          band.accompany && !hasMelody(this.state.band)
            ? readyToFill(band)
            : [];
        this.block("선택한 악기에 허밍을 넣고 있어요");
        await this.commit(band, inputs, index, signal, fill);
        this.notice.show(takes.length + "개 허밍을 악기별로 넣었어요.");
      }
      if (takes.some((t) => t.clipped))
        this.notice.show(
          "소리가 큰 구간이 잘렸어요. 마이크와 조금 거리를 두세요.",
          true,
        );
    });
  }
  record(index) {
    if (this.lesson.active) return;
    this.single.stop();
    this.clip.stop();
    const before = this.state;
    const source = before.band.layers[index];
    const canGuide =
      this.ready &&
      before.meta.tracks.some((part, i) => i !== index && part.length);
    let guide = false;
    const name = this.info.instruments[source.patch].name;
    const signal = this.session.signal;
    this.player.pause();
    this.waitPlay = false;
    if (canGuide) this.player.open();
    const available = [...$("liveInstrument").options].some(
      (o) => o.value === source.patch,
    );
    $("liveInstrument").value = available ? source.patch : "gayageum";
    this.mic.open({
      title: rowId(index) + " " + name + " 허밍 녹음",
      target:
        (index
          ? "이 악기 한 줄에만 넣어요."
          : "다른 악기가 따라올 주선율이에요.") +
        (source.score ? " 새 녹음이 끝나면 이 줄의 허밍을 교체해요." : ""),
      canGuide,
      monitor: available,
      finishLabel: "이 줄에 넣기",
      tip: name + "에서 연주할 가락을 불러 주세요.",
      file: () => {
        if (!signal.aborted && this.state === before)
          this.rowAction(index, "file");
      },
      onStart: () => {
        guide = canGuide && $("recordAlong").checked;
        if (!guide || signal.aborted) return;
        this.player.loop = null;
        press($("bandLoop"), false);
        this.player.seek(0);
        this.mix(index);
        this.player.begin();
      },
      onStop: () => {
        if (guide) {
          this.player.pause();
          this.mix();
        }
      },
      fail: (e) => this.fail(e),
      done: (input) => {
        if (signal.aborted || this.state !== before) return;
        this.run("녹음한 트랙에서 선율을 찾고 있어요", async (current) => {
          const take = await listen(
            input,
            name + " 허밍",
            this.detectionSettings(),
            current,
          );
          await this.replace({ ...take, guided: guide }, index, current);
          if (input.interrupted)
            this.notice.show(
              "마이크가 끊기기 전까지의 허밍만 사용했어요.",
              true,
            );
          else if (take.clipped)
            this.notice.show("소리가 큰 구간이 잘렸어요.", true);
        });
      },
    });
  }
  mix(guide = -1) {
    if (!this.state) return;
    // All buses are already on the same clock. Switch at the current
    // playhead, without starting a second player or changing any export.
    const mode = guide === -1 && this.state.inputs[0] ? this.hear : "music";
    const { mix, pan } = levels(
      this.state.band.layers,
      guide,
      mode !== "music",
      this.auto,
    );
    if (mode === "hum") mix.hum = 100;
    this.player.mode = mode;
    this.player.updatePan(pan);
    this.player.updateMix(mix);
    this.monitor.reflect(this.player);
  }
  rebuild(play) {
    if (!playable(this.state)) {
      this.clearAudio();
      $("bandClock").textContent = time(0);
      return;
    }
    const at = this.player.position();
    const loop = Boolean(this.player.loop);
    this.clearAudio(true);
    this.rendering = true;
    this.waitPlay = play;
    reflectTracks(this);
    const { band, inputs } = this.state;
    const missing = band.layers.some(
      (p, i) =>
        this.state.meta.tracks[i].length &&
        !this.info.instruments[p.patch].ready,
    );
    if (missing) {
      this.rendering = false;
      this.waitPlay = false;
      $("bandProgress").textContent = "음원 필요";
      this.notice.show(
        "관현악 음원을 설치하거나 해당 악기를 국악기로 바꿔 주세요. MIDI와 프로젝트는 저장할 수 있어요.",
        true,
      );
      return;
    }
    const fail = (error) => {
      this.rendering = false;
      this.waitPlay = false;
      this.buffers.clear();
      $("bandProgress").textContent = "재시도";
      this.fail(error);
    };
    this.preview.schedule(
      async (signal) =>
        (
          await request(
            "band/play",
            { band, previous: [...this.buffers.keys()] },
            signal,
          )
        ).arrayBuffer(),
      (data) => {
        if (!this.dialog.open) return;
        const info = this.player.load(
          data,
          inputs[0],
          levels(this.state.band.layers, -1, false, this.auto).mix,
          this.buffers,
        );
        // Replace, never accumulate: at most the current twelve tracks.
        this.buffers.clear();
        info.keys?.forEach((key, i) =>
          this.buffers.set(key, this.player.rendered.output[info.buses[i]]),
        );
        if (at > 0 && at < this.player.length) this.player.seek(at);
        if (loop) {
          this.player.loop = [0, this.player.length];
          press($("bandLoop"), true);
        }
        this.ready = true;
        this.rendering = false;
        this.mix();
        $("bandEnd").textContent = time(this.player.length);
        $("bandSeek").max = Math.round(this.player.length * 1000);
        $("bandLoop").disabled =
          $("bandSeek").disabled =
          $("bandGuide").disabled =
            false;
        $("bandProgress").textContent = "";
        reflectTracks(this);
        if (this.lesson.active) this.lesson.show();
        const resume = this.waitPlay;
        this.waitPlay = false;
        if (
          resume &&
          !this.busy &&
          !this.mic.dialog.open &&
          !this.concert.dialog.open
        )
          this.player.begin();
      },
      fail,
      play ? 0 : 160,
    );
  }
  set waitPlay(on) {
    this.queued = on;
    if (this.rendering)
      $("bandProgress").textContent = on ? "재생 대기" : "준비 중";
    if (!this.playing) paintTime(this, this.player.at, false);
  }
  get waitPlay() {
    return this.queued;
  }
  play() {
    this.single.stop();
    this.clip.stop();
    this.player.open();
    if (this.player.active) this.player.pause();
    else if (this.ready) this.player.begin();
    else if (this.rendering) {
      this.waitPlay = !this.waitPlay;
    } else this.rebuild(true);
  }
  select(i) {
    if (this.index === i) return;
    this.single.stop();
    this.clip.stop();
    this.index = i;
    if (!hasInput(this.state.band)) updateMode(this);
    reflectTracks(this);
    inspector(this);
  }
  include() {
    const format = $("bandFormat");
    const copy = $("bandPrivate");
    copy.disabled = !this.state?.inputs.some(Boolean);
    if (copy.disabled && format.value === "private") format.value = "pack";
    const supports = ["wav", "flac", "mp3", "pack"].includes(format.value);
    $("bandIncludeRow").hidden = !this.state?.inputs[0] || !supports;
    if ($("bandIncludeRow").hidden) $("bandInclude").checked = false;
    const hint =
      {
        pack: "ZIP에는 합주와 악기별 WAV·MIDI가 들어가요. 음소거한 트랙도 따로 담아요.",
        mid: "모든 악기의 음표를 모아요. MIDI 재생기의 국악기 음색은 다를 수 있어요.",
        stem: "선택한 악기 하나만 오디오 파일로 내보내요.",
        part: "선택한 악기의 음표만 MIDI로 내보내요.",
        private: "각 트랙의 허밍 원음이 들어가요. 공유하면 목소리도 전달돼요.",
      }[format.value] || "음소거와 단독 설정을 반영해 합주 한 곡을 내보내요.";
    format.title =
      $("bandExport").title =
      $("bandFormatHelp").textContent =
        hint;
  }
  status() {
    this.notice.refresh();
    if (this.dialog.open)
      document.title =
        (this.state && hasInput(this.state.band)
          ? this.state.band.title + " · "
          : "") + "악기별 합주 · 소리이음";
    $("band").classList.toggle("pending", this.dirty);
    $("bandUse").hidden =
      !this.exampleStart || this.exampleState !== this.state;
    $("bandClear").lastChild.textContent = this.exampleStart
      ? "예시 닫기"
      : "새 합주";
    const symbol = this.exampleStart ? "close" : "plus";
    if ($("bandClear").dataset.icon !== symbol) {
      $("bandClear").dataset.icon = symbol;
      icon($("bandClear"), symbol);
    }
    $("bandClear").title = this.exampleStart
      ? "예시를 열기 전 편성으로 돌아가기"
      : "새 합주";
    $("bandState").textContent = this.lesson.active
      ? "따라 하기"
      : this.exampleState === this.state && !this.dirty
        ? "예시"
        : this.state && (hasInput(this.state.band) || this.dirty)
          ? this.dirty
            ? "미저장"
            : "저장됨"
          : "";
    $("bandUndo").disabled = !this.history.canUndo;
    $("bandRedo").disabled = !this.history.canRedo;
  }
  draw() {
    $("bandBring").hidden = !this.current();
    $("bandBoard").hidden = !this.info;
    if (!this.info || !this.state) {
      this.status();
      return;
    }
    const { band, meta } = this.state;
    const lead = band.layers[0];
    this.title.sync(band.title);
    const rhythm = $("bandRhythm");
    const preset = lead.score?.rhythm;
    const name = [...rhythm.options].find(
      (o) => o.value === preset,
    )?.textContent;
    rhythm.options[0].textContent =
      band.auto_rhythm && name && preset !== "none"
        ? "자동 · " + name
        : "장단 추천";
    rhythm.value =
      this.rhythmChoice ?? (band.auto_rhythm ? "auto" : (preset ?? "auto"));
    $("bandChooseLead").disabled = lead.locked;
    if (lead.locked) $("bandChooseLead").checked = false;
    $("bandFocus").checked = band.foreground;
    $("bandCredits").textContent = meta.credit;
    $("bandSummary").textContent = lead.score
      ? "녹음한 허밍과 고정한 악기는 남기고, 나머지 악기와 역할을 다시 골라요."
      : "";
    if (!hasInput(band) || this.lesson.active) this.overview(false);
    drawHeader(this);
    drawTracks(this);
    reflectTracks(this);
    inspector(this);
    updateMode(this);
    this.include();
    if (this.lesson.active) this.lesson.show();
    $("bandEnd").textContent = time((meta.duration + 1650) / 1000);
    this.status();
  }
  save(kind) {
    // Ctrl+S can arrive before the title field's change event.
    if (document.activeElement === $("bandTitle"))
      $("bandTitle").dispatchEvent(new Event("change"));
    const state = this.state;
    const project = kind === "project" || kind === "private";
    if (
      kind === "private" &&
      !confirm(
        "트랙별 허밍 원음이 포함된 개인용 합주 파일을 저장할까요? 이 파일을 공유하면 목소리도 함께 전달됩니다.",
      )
    )
      return;
    this.run(
      project ? "음표와 편성을 저장하고 있어요" : "파일을 만들고 있어요",
      async (signal) => {
        const result = await download(
          state,
          kind,
          this.index,
          $("bandInclude").checked,
          signal,
        );
        signal.throwIfAborted();
        if (project) {
          this.notice.project(
            result,
            () =>
              this.state === state && this.title.read() === state.band.title,
            () => {
              this.saved = JSON.stringify(state.band);
              this.status();
            },
          );
        } else this.notice.show(result.message);
      },
    );
  }
}
