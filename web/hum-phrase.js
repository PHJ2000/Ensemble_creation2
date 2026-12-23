// Fit a new melody into a phrase without overwriting the original recording.
// Only the extracted notes survive this dialog. Both auditions use the same
// sampler and mix as the full editor, separate from its current playhead.
import { $, press } from "./ui.js";
import { request } from "./hum-api.js";
import { noteName } from "./music-display.js";
import { readFile, Transport } from "./hum-player.js";
import { fitPhrase } from "./hum-edit.js";

function draw(canvas, notes, low, high, colour) {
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
    notes.map((n) => noteName(n.pitch)).join(" · "),
  );
}

export class PhraseEditor {
  constructor(mic, apply, describeError) {
    this.mic = mic;
    this.apply = apply;
    this.describeError = describeError;
    this.dialog = $("phraseDialog");
    this.player = new Transport(
      (_, playing) => {
        for (const button of ["hearOld", "hearNew"])
          press($(button), playing && this.playing === button);
      },
      () => this.status("소리 출력을 확인한 뒤 다시 들어 보세요.", true),
    );
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open) this.clear();
    });
    window.addEventListener("pagehide", () => this.clear());
    $("phraseFirst").onchange = () => {
      if (this.first > this.last) $("phraseLast").value = String(this.first);
      this.fit();
    };
    $("phraseLast").onchange = () => {
      if (this.last < this.first) $("phraseFirst").value = String(this.last);
      this.fit();
    };
    $("hearOld").onclick = () => this.play(false);
    $("hearNew").onclick = () => this.play(true);
    $("phraseFile").onclick = () => {
      this.stop();
      $("phraseInput").value = "";
      $("phraseInput").click();
    };
    $("phraseInput").onchange = () => {
      const file = $("phraseInput").files[0];
      $("phraseInput").value = "";
      if (file)
        this.analyse(async () => {
          const pcm = await readFile(file);
          if (pcm.length > Sori.rate * 30)
            throw Error("다시 부를 구절은 30초 이내의 파일을 선택하세요.");
          return Sori.pack(pcm);
        });
    };
    $("phraseMic").onclick = () => {
      this.stop();
      $("liveInstrument").value = this.score.instrument;
      const session = this.session;
      this.mic.open({
        title: "구절 녹음",
        done: (input) => {
          if (!this.active(session)) return;
          if (input.interrupted)
            this.reject("마이크 연결이 끊겼어요. 구절을 다시 불러 주세요.");
          else this.analyse(() => input);
        },
        fail: (error) => {
          if (this.active(session)) this.reject(this.describeError(error));
        },
      });
    };
    $("phraseApply").onclick = () => {
      if (!this.candidate || !this.dialog.open || this.loading) return;
      const result = this.candidate,
        first = this.first,
        score = this.score;
      this.dialog.close();
      this.clear();
      this.apply(result, first, score);
    };
  }
  get first() {
    return +$("phraseFirst").value;
  }
  get last() {
    return +$("phraseLast").value;
  }

  open(score, index, settings) {
    this.clear();
    this.score = score;
    this.settings = settings;
    this.session = new AbortController();
    for (const id of ["phraseFirst", "phraseLast"]) {
      $(id).replaceChildren(
        ...score.notes.map(
          (n, i) => new Option(i + 1 + " · " + noteName(n.pitch), i),
        ),
      );
    }
    $("phraseFirst").value = String(index);
    $("phraseLast").value = String(Math.min(index + 3, score.notes.length - 1));
    this.fit();
    this.dialog.showModal();
  }
  active(session) {
    return session === this.session && this.dialog.open;
  }
  clear() {
    this.stop();
    this.session?.abort();
    this.session = this.score = this.take = this.candidate = null;
    $("phraseInput").value = "";
    this.busy(false);
  }
  stop() {
    this.preview?.abort();
    this.preview = null;
    this.player.clear();
  }
  status(text, problem = false) {
    $("phraseStatus").textContent = text;
    $("phraseStatus").classList.toggle("problem", problem);
  }
  reject(message) {
    this.take = null;
    this.fit();
    this.status(message, true);
  }
  busy(on) {
    this.loading = on;
    for (const id of [
      "phraseMic",
      "phraseFirst",
      "phraseLast",
      "phraseFile",
      "hearOld",
      "hearNew",
    ])
      $(id).disabled = on;
    $("phraseApply").disabled = on || !this.candidate;
  }
  async analyse(getInput) {
    if (this.loading || !this.dialog.open) return;
    this.stop();
    const session = this.session;
    this.busy(true);
    this.status("새 허밍에서 가락을 찾고 있어요.");
    try {
      const input = await getInput();
      if (!this.active(session)) return;
      const response = await request(
        "listen",
        { audio: input.audio, ...this.settings },
        session.signal,
        3,
      );
      const result = await response.json();
      if (!this.active(session)) return;
      this.take = result.score.notes;
      this.clipped = result.clipped;
      this.fit();
    } catch (e) {
      if (this.active(session)) {
        this.reject(this.describeError(e));
      }
    } finally {
      if (this.active(session)) this.busy(false);
    }
  }
  fit() {
    this.stop();
    this.candidate = null;
    const old = this.score.notes.slice(this.first, this.last + 1);
    const length = old.at(-1).start + old.at(-1).duration - old[0].start;
    $("phraseOld").textContent =
      old.length + "음 · " + (length / 1000).toFixed(2) + "초";
    let next = [];
    if (this.take) {
      try {
        this.candidate = fitPhrase(
          this.score,
          this.first,
          this.last,
          this.take,
        );
        next = this.candidate.slice(this.first, this.first + this.take.length);
        $("phraseNew").textContent =
          next.length + "음 · " + (length / 1000).toFixed(2) + "초";
        this.status(
          this.clipped
            ? "녹음에 큰 소리가 있어요. 바꾸기 전에 확인해 주세요."
            : "두 연주를 들어 보세요. 새 녹음은 저장되지 않아요.",
          this.clipped,
        );
      } catch (e) {
        this.status(this.describeError(e), true);
      }
    } else this.status("이 구절만 불러 주세요. 처음과 끝의 무음은 제외해요.");
    const pitches = old.concat(next).map((n) => n.pitch);
    const lo = Math.min(...pitches) - 1,
      hi = Math.max(...pitches) + 1;
    draw($("oldLine"), old, lo, hi, "#237363");
    draw($("newLine"), next, lo, hi, "#b3482c");
    $("replacement").hidden = !this.candidate;
    $("phraseApply").disabled = !this.candidate;
  }
  async play(after) {
    if (this.loading || (after && !this.candidate)) return;
    const key = after ? "hearNew" : "hearOld";
    const wasPlaying =
      this.playing === key && (this.player.active || this.preview);
    this.stop();
    if (wasPlaying) {
      this.status("재생을 멈췄어요.");
      return;
    }
    this.playing = key;
    const trial = after ? { ...this.score, notes: this.candidate } : this.score;
    const first = this.first,
      last = after ? first + this.take.length - 1 : this.last;
    const controller = (this.preview = new AbortController());
    this.status("국악기 연주를 준비하고 있어요.");
    try {
      this.player.open();
      const res = await request("play", { score: trial }, controller.signal, 3);
      const bytes = await res.arrayBuffer();
      if (controller.signal.aborted || !this.dialog.open) return;
      const info = this.player.load(bytes, null, trial.mix);
      const start = Math.max(0, info.notes[first][0] - 60);
      const [at, length] = info.notes[last];
      this.player.begin([
        start / 1000,
        Math.min((at + length + 180) / 1000, this.player.length),
      ]);
      this.status("같은 버튼을 누르면 멈춰요. 원래 허밍은 바뀌지 않아요.");
    } catch (e) {
      if (!controller.signal.aborted) this.status(this.describeError(e), true);
    } finally {
      if (this.preview === controller) this.preview = null;
    }
  }
}
