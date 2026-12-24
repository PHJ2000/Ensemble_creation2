import { Monitor } from "./hum-live.js";
import { $, icon } from "./ui.js";
import { time, noteName as name } from "./music-display.js";

function pitch(buffer, rate) {
  const skip = Math.max(1, Math.floor(rate / 6000));
  const unit = rate / skip;
  const size = Math.floor(buffer.length / skip);
  const y = new Float32Array(size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < skip; i++) y[j] += buffer[j * skip + i] / skip;
  }
  const low = Math.floor(unit / 1100);
  const high = Math.min(Math.floor(unit / 60), size >> 1);
  const response = [];
  let peak = 0;
  for (let t = 0; t <= high; t++) {
    let xx = 0,
      yy = 0,
      xy = 0;
    for (let i = 0; i < size - t; i++) {
      xx += y[i] ** 2;
      yy += y[i + t] ** 2;
      xy += y[i] * y[i + t];
    }
    response.push((2 * xy) / Math.max(0.00001, xx + yy));
    if (t >= low) peak = Math.max(peak, response[t]);
  }
  for (let t = low; t < high; t++) {
    const a = response[t - 1],
      b = response[t],
      c = response[t + 1];
    if (b < 0.76 || b < 0.92 * peak || b <= a || b < c) continue;
    const period = t + ((a - c) * 0.5) / Math.min(-1e-9, a + c - 2 * b);
    const midi = 69 + 12 * Math.log2(unit / period / 440);
    const key = Math.round(midi);
    if (key >= 36 && key <= 84)
      return {
        midi,
        text: name(key) + " · " + Math.round(unit / period) + " Hz",
      };
  }
  return null;
}

async function convert(blocks, rate, count) {
  const ctx = new OfflineAudioContext(
    1,
    Math.min(30 * Sori.rate, Math.round((count * Sori.rate) / rate)),
    Sori.rate,
  );
  const buffer = ctx.createBuffer(1, count, rate);
  let offset = 0;
  for (const block of blocks) {
    buffer.copyToChannel(block, 0, offset);
    offset += block.length;
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  return (await ctx.startRendering()).getChannelData(0);
}

export class Microphone {
  constructor(done, fail) {
    this.done = done;
    this.fail = fail;
    this.id = 0;
    this.blocks = [];
    this.chosen = "";
    this.dialog = $("record");
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open) this.close();
    });
    $("monitor").onchange = $("liveInstrument").onchange = () => this.follow();
    $("device").onchange = () => {
      this.chosen = $("device").value;
      this.setup();
    };
    $("recordFile").onclick = () => {
      if (this.recording || !this.options?.file) return;
      const openFile = this.options.file;
      this.close();
      this.dialog.close();
      openFile();
    };
    $("start").onclick = () => (this.recording ? this.finish() : this.begin());
    this.dialog.addEventListener("keydown", (e) => {
      if (
        e.code === "Space" &&
        !e.target.closest("select,input,button:not(#start)")
      ) {
        e.preventDefault();
        if (!e.repeat) $("start").click();
      }
    });
    window.addEventListener("pagehide", () => this.close());
  }
  async follow() {
    if (!this.monitor) return;
    const engine = this.monitor;
    const id = $("liveInstrument").value;
    const note = $("monitorInfo");
    if (!$("monitor").checked) {
      engine.cancel();
      note.textContent = "스피커에서는 소리가 다시 녹음될 수 있어요.";
      return;
    }
    note.textContent = "연주 악기를 준비하고 있어요.";
    try {
      if (await engine.prepare(id)) {
        note.textContent =
          "허밍을 따라 악기가 연주해요. 녹음이 끝나면 선율을 다시 정리해요.";
      }
    } catch (error) {
      if (error.name === "AbortError" || this.monitor !== engine) return;
      $("monitor").checked = false;
      note.textContent =
        "실시간 듣기를 준비하지 못했어요. 녹음 후에 연주할 수 있어요.";
    }
  }
  open(options = {}) {
    this.options = options;
    $("recordTitle").textContent = options.title || "허밍 녹음";
    $("recordTarget").hidden = !options.target;
    $("recordContext").textContent = options.target || "";
    $("recordAlongLabel").hidden = !options.canGuide;
    $("recordAlong").disabled = false;
    $("liveRow").hidden = !!options.target;
    $("monitor").closest("label").hidden = options.monitor === false;
    $("monitorInfo").hidden = options.monitor === false;
    $("monitor").checked = false;
    $("monitorInfo").textContent = "스피커에서는 소리가 다시 녹음될 수 있어요.";
    this.dialog.showModal();
    this.setup();
  }
  close() {
    this.id++;
    this.monitor?.cancel();
    this.monitor = null;
    clearTimeout(this.limit);
    clearInterval(this.watch);
    if (this.recording) this.options?.onStop?.();
    this.recording = false;
    this.blocks = [];
    if (this.node?.port) this.node.port.onmessage = null;
    if (this.node) this.node.onaudioprocess = null;
    this.node?.disconnect();
    this.input?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.ctx = this.stream = this.input = this.node = null;
  }
  async setup() {
    this.close();
    const id = this.id;
    $("recordFile").hidden = true;
    $("recordAlong").disabled = false;
    $("micDisplay").classList.remove("rec");
    $("start").classList.remove("stop");
    $("start").textContent = "녹음 시작";
    icon($("start"), "mic");
    $("start").disabled = true;
    $("device").disabled = true;
    $("monitor").disabled = true;
    $("micState").textContent = "마이크 확인 중";
    $("micTip").textContent =
      "마이크 사용을 허용해 주세요. 시작을 누르면 녹음해요.";
    $("timer").textContent = "0:00.0";
    $("liveNote").textContent = "—";
    this.recent = new Float32Array(0);
    this.graph = new Float32Array(108);
    this.renderGraph(0);
    try {
      const ctx = (this.ctx = new AudioContext());
      ctx.resume().catch(() => {});
      const options = {
        echoCancellation: { ideal: false },
        noiseSuppression: { ideal: false },
        autoGainControl: { ideal: false },
        channelCount: { ideal: 1 },
      };
      if (this.chosen) options.deviceId = { exact: this.chosen };
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: options,
          video: false,
        });
      } catch (err) {
        if (
          !this.chosen ||
          err.name !== "OverconstrainedError" ||
          id !== this.id
        )
          throw err;
        this.chosen = "";
        delete options.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: options,
          video: false,
        });
      }
      if (id !== this.id) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const track = stream.getAudioTracks()[0];
      track.onended = () => {
        if (id !== this.id) return;
        this.chosen = "";
        if (this.recording && this.count >= ctx.sampleRate * 0.3) {
          this.finish(true);
        } else
          this.failed(
            "마이크 연결이 끊겼어요. 장치를 확인하고 다시 시도하세요.",
          );
      };
      const devices = await navigator.mediaDevices
        .enumerateDevices()
        .catch(() => []);
      if (id !== this.id) return;
      const select = $("device");
      const inputs = devices.filter(
        (x) => x.kind === "audioinput" && x.deviceId,
      );
      select.replaceChildren(new Option("기본 마이크", ""));
      for (const item of inputs) {
        select.append(
          new Option(
            item.label || "마이크 " + select.options.length,
            item.deviceId,
          ),
        );
      }
      const active = track.getSettings?.().deviceId || this.chosen;
      if (inputs.some((t) => t.deviceId === active)) select.value = active;
      else if (track.label) select.options[0].textContent = track.label;
      select.disabled = !inputs.length;
      const source = (this.input = ctx.createMediaStreamSource(stream));
      let node;
      try {
        await ctx.audioWorklet.addModule("/web/hum-capture.js");
        if (id !== this.id) return;
        node = new AudioWorkletNode(ctx, "hum-capture", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          channelCount: 1,
          channelCountMode: "explicit",
        });
        node.port.onmessage = (e) => {
          if (id === this.id) this.handle(e.data);
        };
      } catch {
        if (id !== this.id) return;
        node = ctx.createScriptProcessor(1024, 1, 1);
        node.onaudioprocess = (e) => {
          if (id === this.id)
            this.handle(e.inputBuffer.getChannelData(0).slice());
        };
      }
      this.node = node;
      this.monitor = new Monitor(ctx);
      $("monitor").disabled = false;
      this.follow();
      const muted = ctx.createGain();
      muted.gain.value = 0;
      source.connect(node).connect(muted).connect(ctx.destination);
      this.recent = new Float32Array(Math.ceil(ctx.sampleRate * 0.065));
      this.last = 0;
      this.lastSound = performance.now();
      this.count = 0;
      $("micTip").textContent =
        "가볍게 ‘음’ 하고 소리를 내 보세요. 파형이 움직이면 녹음을 시작하세요.";
      $("micState").textContent = "입력 확인";
      $("start").disabled = false;
      this.watch = setInterval(() => {
        if (id !== this.id) {
          clearInterval(this.watch);
          return;
        }
        if (performance.now() - this.lastSound > 2200) {
          $("micTip").textContent =
            "입력 소리가 작아요. 음소거 여부를 확인하거나 다른 마이크를 골라 주세요.";
        }
      }, 550);
    } catch (err) {
      if (id === this.id)
        this.failed(
          err?.name === "NotAllowedError"
            ? "마이크 권한이 필요해요. 권한을 허용하거나 녹음 파일을 열어 주세요."
            : "마이크를 열 수 없어요. 입력 장치를 확인하거나 허밍 파일을 열어 주세요.",
        );
    }
  }
  failed(text) {
    this.close();
    this.chosen = "";
    $("recordFile").hidden = !this.options?.file;
    $("micDisplay").classList.remove("rec");
    $("start").classList.remove("stop");
    $("start").textContent = "녹음 시작";
    icon($("start"), "mic");
    $("micState").textContent = "입력을 확인해 주세요";
    $("micTip").textContent = text;
    $("start").disabled = true;
    $("monitor").disabled = true;
    $("device").disabled = $("device").options.length < 2;
  }
  begin() {
    if (!this.ctx || this.recording) return;
    this.ctx.resume().catch(() => {});
    clearTimeout(this.limit);
    this.count = 0;
    this.blocks = [];
    this.recording = true;
    $("recordAlong").disabled = true;
    this.options?.onStart?.();
    $("device").disabled = true;
    $("micDisplay").classList.add("rec");
    $("micTip").textContent =
      this.options?.tip || "반주 없이 불러 주세요. 마치면 국악기로 연주해요.";
    $("start").classList.add("stop");
    $("start").textContent = this.options?.finishLabel || "마치고 연주";
    icon($("start"), "stop");
    $("micState").textContent = "녹음 중";
    this.limit = setTimeout(() => this.finish(), 30500);
  }
  handle(block) {
    if (!this.ctx) return;
    const rate = this.ctx.sampleRate;
    if (this.recording) {
      const part = block.subarray(0, 30 * rate - this.count);
      this.blocks.push(part);
      this.count += part.length;
      if (this.count >= 30 * rate) {
        this.finish();
        return;
      }
    }
    const chunk = block.subarray(
      Math.max(0, block.length - this.recent.length),
    );
    this.recent.copyWithin(0, chunk.length);
    this.recent.set(chunk, this.recent.length - chunk.length);
    let peak = 0;
    for (const v of block) peak = Math.max(peak, Math.abs(v));
    const now = performance.now();
    if (peak > 0.009) {
      if (now - this.lastSound > 2200)
        $("micTip").textContent = this.recording
          ? "좋아요. 한 소절이 끝나면 아래 버튼을 누르세요."
          : "소리가 들어와요. 준비되면 녹음을 시작하세요.";
      this.lastSound = now;
    }
    this.renderGraph(peak);
    const detected =
      peak > 0.007 && (this.monitor?.bank || now - this.last > 96)
        ? pitch(this.recent, rate)
        : null;
    this.monitor?.follow(detected?.midi, peak);
    if (now - this.last > 96) {
      this.last = now;
      $("timer").textContent = time(this.count / rate);
      $("liveNote").textContent = detected?.text || "—";
    }
  }
  renderGraph(peak) {
    const history = this.graph;
    history.copyWithin(0, 1);
    history[history.length - 1] = Math.min(1, peak ** 0.65 * 1.35);
    const canvas = $("inputGraph"),
      ctx = canvas.getContext("2d");
    const w = canvas.width / history.length,
      h = canvas.height;
    ctx.clearRect(0, 0, canvas.width, h);
    history.forEach((v, i) => {
      ctx.fillStyle =
        v > 0.98 ? "#ffc19c" : this.recording ? "#75ead2" : "#a0c4b9";
      const span = Math.max(3, v * h);
      ctx.fillRect(i * w, (h - span) / 2, w * 0.58, span);
    });
  }
  async finish(interrupted = false) {
    if (!this.recording) return;
    const options = this.options;
    const { done = this.done, fail = this.fail } = options;
    const instrument = $("liveInstrument").value;
    const blocks = this.blocks,
      rate = this.ctx.sampleRate,
      count = this.count;
    this.close();
    this.dialog.close();
    if (count < rate * 0.3) {
      fail(Error("한 음을 0.3초 이상 불러 주세요."));
      return;
    }
    try {
      const pcm = await convert(blocks, rate, count);
      if (this.options !== options) return;
      done({
        ...Sori.pack(pcm),
        instrument,
        interrupted,
      });
    } catch {
      if (this.options !== options) return;
      fail(Error("녹음 처리를 마치지 못했어요. 다시 시도해 주세요."));
    }
  }
}
