// The walkthrough uses the same buttons and buffers as the real workspace.
// There is no auto-play, microphone request or browser storage on entry.
import { $, button } from "./ui.js";
import { example } from "./band-io.js";
import { hasInput, putTake, newSession, readyToFill } from "./band-seats.js";
import { EditHistory } from "./edit-history.js";

const steps = [
  {
    title: "해금 한 줄만 들어 보세요",
    hint: "1번은 주선율, 2번은 자동 반주예요. 해금 줄의 ‘듣기’로 그 악기만 들어요.",
    target: "#bandTracks > li:nth-child(2) .listenOne",
    action: "해금만 듣기",
  },
  {
    title: "해금에 첫 구절만 넣어 보세요",
    hint: "2번에 ‘바람길’의 첫 구절을 따로 넣어요. 내 허밍도 같은 줄에 녹음하거나 파일로 넣을 수 있어요.",
    target: ".lessonSample",
    action: "첫 구절 넣기",
  },
  {
    title: "12트랙으로 늘려 보세요",
    hint: "해금의 출처가 ‘개별 허밍’으로 바뀌었어요. 악기를 더해도 이 허밍은 그대로 남아요.",
    target: '#bandSizes [data-size="12"]',
    action: "12트랙으로 늘리기",
  },
  {
    title: "다 같이 들어 보세요",
    hint: "처음엔 해금이 가야금과 함께 들려요. 6초쯤 지나면 해금이 쉬고 다른 악기가 이어받아요.",
    target: "#bandPlay",
    action: "합주 재생",
  },
  {
    title: "이제 내 허밍으로 해 보세요",
    hint: "‘악기만 가져오기’를 누르면 예시 소리가 빠지고, 같은 12개 악기에 직접 허밍할 수 있어요.",
    action: "내 합주로 돌아가기",
  },
];
// Cut the actual first breath from the loaded example. The solo editor,
// raw audition and project all refer to the very same source interval.
export function firstPhrase(state) {
  const score = state.band.layers[0].score;
  const notes = score.notes;
  const cut = notes.findIndex(
    (n, i) => i && n.start - notes[i - 1].start - notes[i - 1].duration >= 200,
  );
  const duration = cut < 1 ? score.duration : notes[cut].start - 80;
  const input = Sori.pack(
    state.inputs[0].samples.slice(0, Math.round((Sori.rate * duration) / 1000)),
  );
  return {
    input,
    score: {
      ...score,
      duration,
      notes: cut < 1 ? notes : notes.slice(0, cut),
      instrument: "haegeum",
      ensemble: "solo",
      rhythm: "none",
      title: score.title + " 첫 구절",
    },
  };
}
export class BandLesson {
  constructor(room) {
    this.room = room;
    this.step = -1;
    $("bandLearn").onclick = () => this.start();
    $("lessonDo").onclick = () => this.act();
    $("lessonLeave").onclick = () => this.exit();
    $("lessonKeep").onclick = () => this.detach();
    $("lessonAgain").onclick = () => this.start(true);
  }
  get active() {
    return this.step >= 0;
  }
  get pristine() {
    return this.active && this.checkpoint === this.room.state;
  }
  async start(restart = false) {
    const r = this.room;
    if (!restart && (!r.state || hasInput(r.state.band))) return;
    if (restart && !this.pristine) return;
    r.player.open();
    await r.run("마이크 없이 연습할 예시를 열고 있어요", async (signal) => {
      const take = await example(signal);
      const { band, inputs } = putTake(newSession(), 0, take);
      const data = await r.validate(band, readyToFill(band), signal);
      signal.throwIfAborted();
      if (!restart) this.previous = r.snapshotSetup();
      r.history = new EditHistory(20);
      await r.accept(data, inputs, signal, { fresh: true, lesson: true });
      this.advance(0);
    });
  }
  advance(index) {
    this.step = index;
    this.checkpoint = this.room.state;
    this.room.status();
    this.show();
    window.scrollTo(0, 0);
    // A status update announces each new step. The action stays in the same
    // place, including on touch screens where the highlighted row is lower.
  }
  act() {
    const r = this.room;
    if (!this.active || r.busy) return;
    if (this.step === 4) return this.exit();
    if (this.step === 1) {
      r.run("해금 줄에 예시 허밍을 넣고 있어요", async (signal) => {
        const take = firstPhrase(r.state);
        const { band, inputs } = putTake(r.state, 1, take);
        await r.commit(band, inputs, 1, signal, [], true);
        this.advance(2);
      });
    } else document.querySelector(steps[this.step].target)?.click();
  }
  heard(index) {
    if (this.step === 0 && index === 1) this.advance(1);
  }
  playing() {
    if (this.step === 3) this.advance(4);
  }
  resized() {
    if (this.step === 2 && this.room.state.band.layers.length === 12)
      this.advance(3);
  }
  show() {
    const box = $("bandLesson");
    document
      .querySelectorAll(".lessonMark")
      .forEach((e) => e.classList.remove("lessonMark"));
    // During an explicitly microphone-free lesson no control can request
    // permission. The second step also works directly in the target row.
    for (const b of document.querySelectorAll(
      "#bandTracks .rowmic,#bandReplace",
    )) {
      b.disabled = this.active;
    }
    const sample = $("bandTracks").querySelector(".lessonSample");
    if (this.step === 1 && !sample) {
      const target = $("bandTracks").children[1].querySelector(".takeActions");
      const put = button("첫 구절 넣기", () => this.act(), "lessonSample");
      put.setAttribute("aria-label", "02 해금에 첫 구절 넣기");
      target.prepend(put);
    } else if (this.step !== 1) sample?.remove();
    box.hidden = !this.active;
    $("bandBlend").hidden = $("bandOverview").hidden = this.active;
    $("bandConcert").hidden =
      this.active || !this.room.state?.band.layers[0]?.score;
    if (!this.active) return;
    const n = this.step;
    const { title, hint, action, target } = steps[n];
    box.dataset.step = n + 1;
    $("lessonCount").textContent = n === 4 ? "완료" : n + 1 + " / 4";
    $("lessonTitle").textContent = title;
    $("lessonHint").textContent = hint;
    $("lessonDo").textContent = action;
    $("lessonDo").disabled = (n === 0 || n === 3) && !this.room.ready;
    $("lessonUse").hidden = n !== 4;
    $("lessonKeep").hidden = n !== 4;
    $("lessonAgain").hidden = n !== 4;
    $("lessonLeave").hidden = n === 4;
    if (target) document.querySelector(target)?.classList.add("lessonMark");
  }
  // Ordinary edits (including a real recording) graduate the example into
  // a normal draft. Leaving a lesson never discards a user's new recording.
  detach() {
    if (!this.active) return;
    this.step = -1;
    this.previous = this.checkpoint = null;
    this.show();
    this.room.status();
  }
  exit() {
    const r = this.room;
    if (!this.pristine) {
      this.detach();
      return;
    }
    const previous = this.previous;
    this.detach();
    r.restoreSetup(previous);
    $("bandLearn").focus({ preventScroll: true });
  }
}
