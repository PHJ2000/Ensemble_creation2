import { $, bindTitle, notices, press } from "./ui.js";
import { clamp, time } from "./music-display.js";
import { EditHistory } from "./edit-history.js";
import { parse, request } from "./hum-api.js";
import { Transport, Preview, ClipPlayer } from "./hum-player.js";
import {
  update,
  levels,
  promote,
  withTake,
  retainedInputs,
  fitInputs,
  changeInstrument,
  addLayer,
  pending,
} from "./band-state.js";
import {
  drawTracks,
  reflectTracks,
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
    this.buffers = new Map();
    this.player = new Transport(
      (s, on) => paintTime(this, s, on),
      () => this.fail(Error("재생 장치를 확인하세요.")),
    );
    this.clip = new ClipPlayer(this.player, $("bandListen"), "이 허밍 듣기");
    this.state = null;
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
    this.bind();
  }
  bind() {
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open) this.release();
    });
    window.addEventListener("pagehide", () => this.release());
    this.dialog.addEventListener("keydown", (e) => {
      if (
        e.isComposing ||
        !this.state ||
        this.busy ||
        e.target.closest("input,select,textarea")
      )
        return;
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
        e.preventDefault();
        this.undo(!e.shiftKey);
      } else if (e.code === "Space" && !e.target.closest("button,summary")) {
        e.preventDefault();
        this.play();
      }
    });
    $("bandReturn").onclick = () => {
      const row = $("bandTracks").children[this.index];
      row.querySelector(".bandId").focus({ preventScroll: true });
      row.scrollIntoView({ block: "center" });
    };
    $("bandClose").onclick = () => this.dialog.close();
    $("bandRecord").onclick = () => this.record(0);
    $("bandFile").onclick = () => this.pick("start");
    $("bandLoad").onclick = () => this.pick("load");
    $("bandExample").onclick = () => {
      this.player.open();
      this.run("예시에서 합주를 만들고 있어요", async (signal) =>
        this.start(await example(signal), signal),
      );
    };
    $("bandUndo").onclick = () => this.undo(true);
    $("bandRedo").onclick = () => this.undo(false);
    $("bandClear").onclick = () => {
      if (this.leave()) {
        this.reset(null);
        this.draw();
      }
    };
    $("bandSave").onclick = () => this.save("project");
    $("bandExport").onclick = () => this.save($("bandFormat").value);
    $("bandSaveStem").onclick = () => this.save("stem");
    $("bandSavePart").onclick = () => this.save("part");
    $("bandFormat").onchange = () => this.include();
    $("bandPlay").onclick = () => this.play();
    $("bandHome").onclick = () => this.player.seek(0);
    $("bandSeek").oninput = () => this.player.seek(+$("bandSeek").value / 1000);
    $("bandLoop").onclick = () => {
      const on = !this.player.loop;
      const playing = this.player.active;
      this.player.pause();
      this.player.loop = on ? [0, this.player.length] : null;
      press($("bandLoop"), on);
      if (playing) this.player.begin();
    };
    $("bandOriginal").onchange = () => this.mix();
    $("bandAdd").onclick = () =>
      choose(
        this.info,
        this.info.limit - this.state.band.layers.length,
        (patches) => this.add(patches),
      );
    $("bandLineup").onclick = () =>
      choose(
        this.info,
        this.info.limit - retainedInputs(this.state).length,
        (patches) => this.recommend(patches),
        true,
      );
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
      this.clip.toggle(this.state.inputs[this.index]?.samples);
    };
    $("bandReplace").onclick = () => this.record(this.index);
    $("bandGuide").onchange = () => {
      $("bandGuideHint").hidden = !$("bandGuide").checked;
    };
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
      if (this.edit(layer.score, this.state.inputs[this.index]))
        this.dialog.close();
    };
    $("bandRemove").onclick = () => this.remove();
    $("bandDuplicate").onclick = () => this.duplicate();
    $("bandMain").onclick = () => {
      const { band, inputs } = promote(this.state, this.index);
      this.apply(band, inputs, 0);
    };
    $("bandFiles").onchange = () => {
      const picker = $("bandFiles");
      const files = [...picker.files];
      picker.value = "";
      if (files.length) this.import(files, this.intent);
    };
    this.dialog.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      document.body.classList.remove("over");
      const files = [...e.dataTransfer.files];
      if (!this.busy && files.length)
        this.import(files, this.state ? "add" : "load");
    });
  }
  get dirty() {
    return pending(this.state, this.saved, this.title.read());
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
    this.dialog.showModal();
    $("bandFiles").value = "";
    this.dialog.scrollTop = 0;
    this.draw();
    if (loading) return;
    const existing = this.current();
    if (!this.state && existing) {
      this.run("주선율에 어울리는 편성을 찾고 있어요", (signal) =>
        this.start(existing, signal, false),
      );
    } else if (this.state) this.rebuild(false);
  }
  clearAudio(retain = false) {
    if (!retain) this.buffers.clear();
    this.clip.stop();
    this.preview.cancel();
    this.player.clear();
    this.waitPlay = false;
    this.ready = this.rendering = false;
    $("bandProgress").textContent = "";
    $("bandLoop").disabled =
      $("bandSeek").disabled =
      $("bandGuide").disabled =
        true;
    press($("bandLoop"), false);
  }
  release() {
    this.session?.abort();
    this.finishFader();
    this.clearAudio();
    this.block("");
    $("bandGuide").checked =
      $("bandOriginal").checked =
      $("bandInclude").checked =
        false;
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
    $("bandBusy").textContent = message;
  }
  async run(message, task) {
    const signal = this.session?.signal;
    if (!signal || signal.aborted || this.busy || !this.dialog.open) return;
    this.finishFader();
    this.clip.stop();
    this.waitPlay = false;
    this.player.pause();
    this.block(message);
    try {
      if (!this.info) {
        const info = await parse("band/info", null, signal);
        signal.throwIfAborted();
        this.info = info;
        $("bandPalette").options[1].disabled = !info.orchestra;
      }
      await task(signal);
    } catch (error) {
      if (!signal.aborted) {
        this.draw();
        this.fail(error);
        if (this.state && !this.ready && !this.rendering) this.rebuild(false);
      }
    } finally {
      if (!signal.aborted) this.block("");
    }
  }
  reset(state, saved = false) {
    this.clearAudio();
    this.history.clear();
    this.state = state;
    this.index = 0;
    this.saved = saved ? JSON.stringify(state.band) : "";
    this.rhythmChoice = null;
    $("bandChooseLead").checked = false;
    $("bandInclude").checked = $("bandOriginal").checked = false;
    $("bandNotice").hidden = true;
  }
  async accept(
    data,
    inputs,
    signal,
    { fresh = false, saved = false, index = 0 } = {},
  ) {
    signal.throwIfAborted();
    const { band, ...meta } = data;
    const state = { band, meta, inputs: fitInputs(inputs, band.layers.length) };
    if (fresh) this.reset(state, saved);
    else {
      this.history.remember(this.state);
      if (state.inputs[0] !== this.state.inputs[0])
        $("bandInclude").checked = $("bandOriginal").checked = false;
      this.state = state;
      this.index = index;
    }
    this.draw();
    this.rebuild(false);
  }
  start(take, signal, chooseLead = true) {
    return parse(
      "band/recommend",
      { score: take.score, chooseLead },
      signal,
      3,
    ).then((data) => this.accept(data, [take.input], signal, { fresh: true }));
  }
  load(project) {
    if (!this.leave()) return;
    return this.run("합주를 열고 있어요", async (signal) => {
      const { data, inputs } = await reopen(project, signal);
      await this.accept(data, inputs, signal, { fresh: true, saved: true });
    });
  }
  async commit(band, inputs, index, signal) {
    const data = await parse("band/check", { band }, signal, 3);
    await this.accept(data, inputs, signal, { index });
  }
  apply(band, inputs = this.state.inputs, index = this.index) {
    return this.run("트랙을 확인하고 있어요", (signal) =>
      this.commit(band, inputs, index, signal),
    );
  }
  local(band) {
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
    this.clip.stop();
    if (!this.drag) this.drag = this.state;
    this.state = {
      ...this.state,
      band: update(this.state.band, i, { [key]: value }),
    };
    this.index = i;
    this.mix();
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
    this.clip.stop();
    this.finishFader();
    const next = this.history.move(back, this.state);
    if (!next) return;
    const same = next.meta === this.state.meta;
    if (next.inputs[0] !== this.state.inputs[0])
      $("bandInclude").checked = $("bandOriginal").checked = false;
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
        3,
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
    const added = patches.map((key) => {
      const item = this.info.instruments[key];
      const beat = band.layers[0].score.rhythm;
      const follows =
        item.drum &&
        beat !== "none" &&
        (beat !== "free" || ["janggu", "jing", "snare", "swell"].includes(key));
      return addLayer(key, follows ? "beat" : "mirror");
    });
    if (!added.length) return;
    this.apply(
      { ...band, layers: [...band.layers, ...added] },
      this.state.inputs,
      band.layers.length,
    );
  }
  duplicate() {
    const { band, inputs } = this.state;
    const p = band.layers[this.index];
    const next = {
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
  replace(take, index, signal) {
    const inputs = [...this.state.inputs];
    const edited =
      take.input === inputs[index] && !!this.state.band.layers[index].score;
    inputs[index] = take.input;
    return this.commit(
      withTake(this.state.band, index, take.score, edited),
      inputs,
      index,
      signal,
    );
  }
  pick(intent) {
    this.clip.stop();
    this.waitPlay = false;
    this.player.pause();
    this.intent = intent;
    $("bandFiles").multiple = intent === "add";
    $("bandFiles").click();
  }
  import(files, intent) {
    const fresh = intent === "start" || intent === "load";
    if (fresh && !this.leave()) return;
    const initial = fresh ? 0 : this.state.band.layers.length;
    this.run("허밍 파일을 확인하고 있어요", async (signal) => {
      if (files.length + initial > this.info.limit && intent !== "replace")
        throw Error("한 합주에 최대 12개 트랙까지 추가할 수 있어요.");
      const takes = [];
      for (const file of files) {
        const take = await readTake(file, this.detectionSettings(), signal);
        signal.throwIfAborted();
        if (take.project) {
          if (!fresh || files.length !== 1)
            throw Error("합주 프로젝트는 위쪽 ‘열기’에서 한 개씩 열어 주세요.");
          const { data, inputs } = await reopen(take.project, signal);
          await this.accept(data, inputs, signal, { fresh: true, saved: true });
          return;
        }
        takes.push(take);
      }
      if (fresh && takes.length === 1) await this.start(takes[0], signal);
      else if (intent === "replace")
        await this.replace(takes[0], this.index, signal);
      else {
        let band = fresh
          ? {
              version: "sorieum-band-1",
              title: takes[0].score.title,
              layers: [
                addLayer(takes[0].score.instrument, "lead", takes[0].score),
              ],
            }
          : this.state.band;
        const inputs = fresh ? [takes[0].input] : [...this.state.inputs];
        for (const take of takes.slice(fresh ? 1 : 0)) {
          band = withTake(band, band.layers.length, take.score);
          inputs.push(take.input);
        }
        const answer = await parse("band/check", { band }, signal, 3);
        await this.accept(answer, inputs, signal, { fresh, index: initial });
      }
      if (takes.some((t) => t.clipped))
        this.notice.show(
          "소리가 큰 구간이 잘렸어요. 마이크와 조금 거리를 두세요.",
          true,
        );
    });
  }
  record(index) {
    this.clip.stop();
    const before = this.state;
    const source = before?.band.layers[index];
    const guide =
      this.ready && $("bandGuide").checked && before?.band.layers.length > 1;
    const name = source ? this.info.instruments[source.patch].name : "주선율";
    const signal = this.session.signal;
    this.player.pause();
    this.waitPlay = false;
    if (guide) this.player.open();
    $("liveInstrument").value = source?.score?.instrument || "gayageum";
    this.mic.open({
      title: name + " 허밍 녹음",
      tip: guide
        ? "다른 트랙이 재생 중이에요. 이어폰을 사용하세요."
        : name + " 트랙에서 연주할 가락을 불러 주세요.",
      onStart: () => {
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
          if (before) await this.replace(take, index, current);
          else await this.start(take, current);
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
    const voice =
      guide === -1 && !!this.state.inputs[0] && $("bandOriginal").checked;
    const { mix, pan } = levels(this.state.band.layers, guide, voice);
    this.player.mode = voice ? "blend" : "music";
    this.player.updatePan(pan);
    this.player.updateMix(mix);
  }
  rebuild(play) {
    const at = this.player.position();
    const loop = Boolean(this.player.loop);
    this.clearAudio(true);
    this.waitPlay = play;
    this.rendering = true;
    $("bandProgress").textContent = "준비 중";
    const { band, inputs } = this.state;
    const missing = band.layers.some(
      (p) => !this.info.instruments[p.patch].ready,
    );
    if (missing) {
      this.rendering = false;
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
            3,
          )
        ).arrayBuffer(),
      (data) => {
        if (!this.dialog.open) return;
        const info = this.player.load(
          data,
          inputs[0],
          levels(this.state.band.layers).mix,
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
        if (this.waitPlay && !this.busy && !this.mic.dialog.open)
          this.player.begin();
        this.waitPlay = false;
      },
      fail,
      play ? 0 : 160,
    );
  }
  play() {
    this.clip.stop();
    this.player.open();
    if (this.player.active) this.player.pause();
    else if (this.ready) this.player.begin();
    else if (this.rendering) {
      this.waitPlay = !this.waitPlay;
      $("bandProgress").textContent = this.waitPlay ? "재생 대기" : "준비 중";
    } else this.rebuild(true);
  }
  select(i) {
    this.clip.stop();
    if (this.index === i) return;
    this.index = i;
    reflectTracks(this);
    inspector(this);
  }
  include() {
    const supports = ["wav", "flac", "mp3", "pack"].includes(
      $("bandFormat").value,
    );
    const copy = $("bandPrivate");
    copy.disabled = !this.state?.inputs.some(Boolean);
    if (copy.disabled && $("bandFormat").value === "private")
      $("bandFormat").value = "pack";
    $("bandIncludeRow").hidden = !this.state?.inputs[0] || !supports;
    if ($("bandIncludeRow").hidden) $("bandInclude").checked = false;
  }
  status() {
    this.notice.refresh();
    $("band").classList.toggle("pending", this.dirty);
    $("bandState").textContent = this.state
      ? this.dirty
        ? "미저장"
        : "저장됨"
      : "";
    $("bandUndo").disabled = !this.history.canUndo;
    $("bandRedo").disabled = !this.history.canRedo;
  }
  draw() {
    $("bandBoard").hidden = $("bandSave").hidden = !this.state;
    $("bandWelcome").hidden = !!this.state;
    this.dialog.classList.toggle("full", !!this.state);
    if (this.state) {
      const { band, meta } = this.state;
      const lead = band.layers[0];
      this.title.sync(band.title);
      $("bandRhythm").value = this.rhythmChoice ?? lead.score.rhythm;
      $("bandChooseLead").disabled = lead.locked;
      if (lead.locked) $("bandChooseLead").checked = false;
      $("bandFocus").checked = band.foreground;
      $("bandCredits").textContent = meta.credit;
      $("bandSummary").textContent =
        this.info.instruments[lead.patch].name +
        " 중심 · " +
        lead.score.bpm +
        " BPM · " +
        meta.tracks.filter((p) => p.length).length +
        "개 트랙 연주. 별도 허밍과 고정 트랙은 유지해요.";
      drawTracks(this);
      reflectTracks(this);
      inspector(this);
      this.include();
      $("bandEnd").textContent = time((meta.duration + 1650) / 1000);
    }
    this.status();
  }
  save(kind) {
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
