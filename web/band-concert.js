import { $, saveFile } from "./ui.js";
import { request } from "./hum-api.js";
import { studioArchive, groups } from "./studio-archive.js";
import { prepareConcert, mixConcert } from "./concert-mix.js";

const playPrompt = "재생 버튼을 눌러 협연을 들어 보세요.";

// A finish-and-export dialog, separate from the editable 12-track mix.
// Only the current band (without the hummed audio) goes to the local server.
export class Concert {
  constructor(room) {
    this.room = room;
    this.dialog = $("concert");
    this.player = $("concertPlayer");
    $("bandConcert").onclick = () => this.open();
    $("concertClose").onclick = () => this.close();
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open) this.clear();
    });
    $("concertPick").onclick = () => $("concertFile").click();
    $("concertFile").onchange = () => {
      const file = $("concertFile").files[0];
      $("concertFile").value = "";
      if (file && this.dialog.open) this.prepare(file);
    };
    $("concertExample").onclick = () => this.prepare(null);
    $("concertLevel").oninput = () => this.label();
    $("concertLevel").onchange = () => this.adjust();
    $("concertReset").onclick = () => {
      $("concertLevel").value = 100;
      this.adjust();
    };
    $("concertSave").onclick = () => this.save();
    // Some native players toggle on keydown, others on keyup or neither.
    // Handle one press here before either reaches the built-in controls.
    const space = (event) => {
      if (
        event.code !== "Space" ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "keyup") return;
      if (event.repeat || !this.blob) return;
      if (this.next) this.next.resume = !this.next.resume;
      else if (this.player.paused) this.play();
      else this.player.pause();
    };
    this.player.addEventListener("keydown", space, true);
    this.player.addEventListener("keyup", space, true);
    this.player.onplaying = () => {
      if ($("concertStatus").textContent === playPrompt) this.status();
    };
  }

  status(message = "", bad = false) {
    const node = $("concertStatus");
    node.textContent = message;
    node.classList.toggle("warning", bad);
  }

  open() {
    const r = this.room;
    if (r.busy || !r.state?.band.layers[0]?.score) return;
    r.player.pause();
    r.single.stop();
    r.clip.stop();
    r.waitPlay = false;
    this.clear();
    this.canExample = Boolean(
      r.exampleStart &&
      r.info.studioExample &&
      r.exampleState?.inputs[0] === r.state.inputs[0],
    );
    $("concertExample").hidden = !this.canExample;
    this.dialog.querySelector("details").open = false;
    this.dialog.showModal();
    ($("concertExample").hidden
      ? $("concertPick")
      : $("concertExample")
    ).focus();
  }

  lock(active) {
    for (const id of [
      "concertPick",
      "concertExample",
      "concertLevel",
      "concertReset",
      "concertSave",
    ])
      $(id).disabled = active;
  }

  async prepare(file) {
    // A failed replacement leaves the last playable mix and its download intact.
    this.controller?.abort();
    this.player.pause();
    this.lock(true);
    const state = this.room.state;
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.status("스튜디오 반주와 주선율을 대조하고 있어요.");
    try {
      const input =
        file ||
        (await (await request("band/studio-example", null, signal)).blob());
      const archive = await studioArchive(input, state, signal);
      signal.throwIfAborted();
      this.status("현재 합주에서 들리는 악기를 준비하고 있어요.");
      const mix = await (
        await request("band/wav", { band: state.band }, signal)
      ).blob();
      const result = await prepareConcert(mix, archive, signal, (i, total) =>
        this.status("녹음된 반주를 불러오고 있어요. " + i + " / " + total),
      );
      signal.throwIfAborted();
      this.unload();
      this.tracks = result;
      $("concertExample").hidden = !file || !this.canExample;
      $("concertParts").textContent = archive.parts
        .map((p) => groups[p.name])
        .join(" · ");
      $("concertLevel").value = 100;
      this.status();
      this.adjust(!file);
      $("concertReady").hidden = false;
      this.player.focus({ preventScroll: true });
    } catch (e) {
      if (!signal.aborted) this.status(this.room.describeError(e), true);
    } finally {
      if (!signal.aborted) this.lock(false);
    }
  }

  label() {
    $("concertLevelValue").textContent = $("concertLevel").value + "%";
  }

  adjust(start = false) {
    if (!this.tracks) return;
    const audio = this.player;
    const resume = start || !!this.next?.resume || !audio.paused;
    const position =
      this.next?.position ??
      (this.blob && !audio.ended ? audio.currentTime : 0);
    this.label();
    this.status();
    const blob = mixConcert(this.tracks, +$("concertLevel").value);
    this.load(blob, { resume, position });
  }

  play() {
    const audio = this.player;
    const url = this.url;
    audio.play().catch((error) => {
      if (this.url === url && !audio.error && error.name !== "AbortError")
        this.status(playPrompt);
    });
  }

  load(blob, next, retry = true) {
    this.unload();
    const audio = this.player;
    this.blob = blob;
    this.next = next;
    const url = (this.url = URL.createObjectURL(blob));
    audio.onloadedmetadata = () => {
      if (this.url !== url) return;
      this.next = null;
      if (next.position > 0)
        audio.currentTime = Math.min(next.position, audio.duration);
      if (next.resume) this.play();
    };
    audio.onerror = () => {
      if (this.url !== url || !this.dialog.open) return;
      // WebKit sometimes fails to read a local media URL on the first
      // attempt. Reopen the same bytes once, without mixing or posting again.
      if (retry) {
        const state = this.next || {
          position: audio.currentTime,
          resume: !audio.paused,
        };
        this.load(blob, state, false);
        return;
      }
      this.next = null;
      this.status(
        "지금은 미리 들을 수 없어요. 협연 WAV를 저장해 확인해 주세요.",
        true,
      );
    };
    audio.src = url;
  }

  async save() {
    const data = this.blob;
    if (!data) return;
    this.lock(true);
    try {
      const answer = await saveFile(
        data,
        this.room.state.band.title + "-협연.wav",
      );
      if (data === this.blob) this.status(answer.message);
    } catch (error) {
      if (data === this.blob) this.status(this.room.describeError(error), true);
    } finally {
      if (data === this.blob) this.lock(false);
    }
  }

  unload() {
    this.blob = null;
    this.next = null;
    this.player.onloadedmetadata = null;
    this.player.onerror = null;
    // Clear the native player's state even on first open. WebKitGTK
    // needs this reset during the click, before async decoding starts.
    this.player.pause();
    this.player.removeAttribute("src");
    this.player.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }

  clear() {
    this.controller?.abort();
    this.controller = null;
    this.tracks = null;
    this.unload();
    this.lock(false);
    this.status();
    $("concertReady").hidden = true;
    $("concertFile").value = "";
  }

  close() {
    if (this.dialog.open) this.dialog.close();
    this.clear();
  }
}
