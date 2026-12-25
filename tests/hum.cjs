const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const pw = require("playwright");
const engine = process.env.TEST_ENGINE || "chromium";
const root = process.env.TEST_URL || "http://127.0.0.1:5010";
let browser;
before(async () => {
  browser = await pw[engine].launch(
    engine === "chromium"
      ? {
          channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
          args: ["--mute-audio", "--use-fake-device-for-media-stream"],
        }
      : {},
  );
});
after(async () => browser?.close());
async function pageFor(
  t,
  width = 1280,
  init,
  acceptDownloads = true,
  path = "/hum",
) {
  const p = await browser.newPage({
    acceptDownloads,
    viewport: { width, height: 890 },
    locale: "ko-KR",
  });
  const errors = [];
  p.setDefaultTimeout(9500);
  p.on("dialog", (d) => d.accept());
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (
      !r.url().startsWith("blob:") &&
      new URL(r.url()).origin !== new URL(root).origin
    )
      errors.push("network");
  });
  t.after(async () => {
    await p.close();
    assert.deepEqual(errors, []);
  });
  if (init) await p.addInitScript(init);
  await p.goto(root + path);
  await p.waitForSelector("[data-patch=haegeum]", { state: "attached" });
  return p;
}
const waitForTake = (p) =>
  p.waitForFunction(
    () =>
      !document.querySelector("#work").hidden &&
      !document.querySelector("#play").disabled &&
      document.querySelector("#octave").textContent !== "",
  );
async function example(p, key = "ripple") {
  await p.click("[data-tune=" + key + "]");
  await waitForTake(p);
  await p.waitForFunction(() =>
    document.querySelector("#play").title.includes("일시"),
  );
  await p.click("#play");
}
async function download(p, kind, include = false) {
  await p.click(kind === "project" ? "#save" : "#export");
  if (kind !== "project") await p.selectOption("#format", kind);
  if (include) await p.check("#voice");
  const pending = p.waitForEvent("download");
  await p.click("#download");
  return readFile(await (await pending).path());
}
async function project(p, include = false) {
  return JSON.parse(await download(p, "project", include));
}
test("a hummed example reaches the actual sampler, compares and loops", async (t) => {
  const p = await pageFor(t);
  const requests = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/play")) requests.push(r.postDataJSON());
  });
  await example(p, "wind");
  assert.equal(await p.textContent("#count"), "37음");
  assert.equal(await p.inputValue("#bpm"), "84");
  assert.equal(await p.locator("#mixer input").count(), 6);
  assert.ok(requests[0].score.notes.length);
  assert.ok(!JSON.stringify(requests).includes('"audio"'));
  await p.click("[data-listen=hum]");
  await p.waitForFunction(
    () => document.querySelector("#clock").textContent !== "0:00.0",
  );
  await p.click("[data-listen=both]");
  await p.click("#repeat");
  await p.click("#noteLoop");
  assert.ok(+(await p.inputValue("#loopB")) < 1.4);
  await p.click("#repeat");
  await p.click("[data-patch=daegeum]");
  await waitForTake(p);
  assert.match(await p.textContent("#octave"), /옥타브 위/);
  await p.selectOption("#register", "same");
  await waitForTake(p);
  assert.match(await p.textContent("#octave"), /같은/);
  await p.click("[data-group=solo]");
  await p.selectOption("#rhythm", "none");
  await waitForTake(p);
  assert.equal(await p.locator("#mixer input").count(), 2);
});
test("manual note, expression, split, merge, undo and file round-trip", async (t) => {
  const p = await pageFor(t);
  await example(p);
  await p.selectOption("#pitch", "52");
  await p.selectOption("#style", "slide");
  await p.click("#restart");
  await p.click("#split");
  assert.equal(await p.textContent("#count"), "16음");
  await p.click("#prev");
  await p.click("#join");
  assert.equal(await p.textContent("#count"), "15음");
  await p.click("#undo");
  assert.equal(await p.textContent("#count"), "16음");
  await p.click("#redo");
  await waitForTake(p);
  const data = await project(p, true);
  assert.equal(data.notes[0].pitch, 52);
  assert.equal(data.notes[0].style, "slide");
  assert.equal(data.notes.length, 15);
  assert.equal(
    Buffer.from(data.audio, "base64").toString("ascii", 0, 4),
    "RIFF",
  );
  await p.click("#back");
  await p.setInputFiles("#file", {
    name: "save.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await waitForTake(p);
  assert.equal(await p.inputValue("#pitch"), "52");
  assert.equal(await p.locator("[data-listen=hum]").isEnabled(), true);
  const clean = await project(p);
  assert.equal(clean.audio, undefined);
  delete data.audio;
  assert.deepEqual(clean, data);
  await p.setInputFiles("#file", {
    name: "only.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(clean)),
  });
  await p.waitForFunction(
    () => document.querySelector("[data-listen=hum]").disabled,
  );
  assert.equal(await p.locator("#retry").isVisible(), false);
});
test("reopening a project preserves the exact saved hum, including loud samples", async (t) => {
  const p = await pageFor(t);
  await example(p, "wind");
  const saved = await project(p, true);
  const wav = Buffer.from(saved.audio, "base64");
  // Include both limits, including -32768 from a signed PCM recorder.
  wav.writeInt16LE(-32768, 44);
  wav.writeInt16LE(32767, 46);
  saved.audio = wav.toString("base64");
  for (let pass = 0; pass < 2; pass++) {
    await p.click("#back");
    await p.setInputFiles("#file", {
      name: "바람길.hum.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(saved)),
    });
    await waitForTake(p);
    const again = await project(p, true);
    assert.ok(again.audio === saved.audio);
    assert.ok(wav.equals(await download(p, "original")));
    assert.deepEqual(again.notes, saved.notes);
  }
});
test("selecting a saved clip preserves every signed 16-bit sample", async (t) => {
  const p = await pageFor(t);
  const unchanged = await p.evaluate(async () => {
    const pcm = Float32Array.from(
      { length: 65536 },
      (_, i) => (i - 32768) / 32768,
    );
    const packed = Sori.pack(pcm);
    const restored = await Sori.restore(packed.audio);
    const clip = Sori.pack(restored.samples.slice(0, -1));
    const view = new DataView(await clip.blob.arrayBuffer(), 44);
    return (
      restored.samples.every((v, i) => v === pcm[i]) &&
      clip.samples.every((_, i) => view.getInt16(i * 2, true) === i - 32768)
    );
  });
  assert.equal(unchanged, true);
});
test("project audio keeps its size limits and converts other WAV rates", async (t) => {
  const p = await pageFor(t);
  const results = await p.evaluate(async () => {
    const rejected = [];
    const short = Sori.pack(new Float32Array(200)).audio;
    const long = Sori.pack(new Float32Array(30 * Sori.rate + 512)).audio;
    for (const audio of [null, "a".repeat(2097153), "???", short, long]) {
      try {
        await Sori.restore(audio);
      } catch (error) {
        rejected.push(error.message);
      }
    }
    const { blob } = Sori.pack(new Float32Array(11025).fill(0.5));
    const data = new DataView(await blob.arrayBuffer());
    data.setUint32(24, 11025, true);
    data.setUint32(28, 22050, true);
    const input = btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
    const restored = await Sori.restore(input);
    const header = new DataView(await restored.blob.arrayBuffer());
    return {
      rejected,
      rate: header.getUint32(24, true),
      length: restored.samples.length,
    };
  });
  assert.deepEqual(results.rejected, [
    "settings",
    "settings",
    "wav",
    "length",
    "length",
  ]);
  assert.equal(results.rate, 22050);
  assert.ok(Math.abs(results.length - 22050) <= 2);
});
test("stereo, MIDI, MP3 and FLAC, default files exclude the original", async (t) => {
  const p = await pageFor(t);
  await example(p);
  const requests = [];
  p.on("request", (r) => {
    if (r.url().includes("/api/hum/file/")) requests.push(r.postDataJSON());
  });
  for (const [type, header] of [
    ["wav", "RIFF"],
    ["mid", "MThd"],
    ["mp3", "ID3"],
    ["flac", "fLaC"],
    ["pack", "PK"],
  ]) {
    const bytes = await download(p, type);
    assert.equal(bytes.toString("ascii", 0, header.length), header);
    if (type === "wav") assert.equal(bytes.readUInt16LE(22), 2);
  }
  assert.ok(requests.every((x) => !x.audio));
  await download(p, "wav", true);
  assert.ok(requests.at(-1).withHum && requests.at(-1).audio);
});
test("MIDI ignores a hidden voice checkbox and a new export starts without a recording", async (t) => {
  const p = await pageFor(t);
  await example(p);
  await p.click("#export");
  await p.check("#voice");
  await p.selectOption("#format", "mid");
  assert.ok(await p.isHidden("#include"));
  const request = p.waitForRequest("**/api/hum/file/mid");
  const saved = p.waitForEvent("download");
  await p.click("#download");
  const payload = (await request).postDataJSON();
  await saved;
  assert.ok(!("audio" in payload) && !("withHum" in payload));
  await p.click("#save");
  assert.ok(await p.isVisible("#include"));
  assert.equal(await p.isChecked("#voice"), false);
  await p.keyboard.press("Escape");
  assert.ok(!(await project(p)).audio);
});
function virtualMic() {
  window.fake = { tracks: [], started: [] };
  Object.defineProperty(navigator, "mediaDevices", {
    value: {
      enumerateDevices: async () => [
        { kind: "audioinput", deviceId: "test", label: "Test microphone" },
      ],
      getUserMedia: async () => {
        const ctx = new AudioContext();
        await ctx.resume();
        const out = ctx.createMediaStreamDestination();
        const tone = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.22;
        tone.frequency.value = 220;
        tone.connect(gain).connect(out);
        tone.start();
        window.fake.tone = tone;
        window.fake.tracks.push(out.stream.getAudioTracks()[0]);
        return out.stream;
      },
    },
  });
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    if (this.buffer?.sampleRate === 32000)
      window.fake.started.push({
        rate: this.playbackRate.value,
        loop: this.loop,
      });
    return start.apply(this, args);
  };
}
test("record using a generated tone, monitor without feedback, release capture", async (t) => {
  const p = await pageFor(t, 1140, virtualMic);
  await p.click("#mic");
  await p.waitForSelector("#start:enabled");
  await p.selectOption("#liveInstrument", "haegeum");
  assert.equal(await p.isChecked("#monitor"), false);
  await p.check("#monitor");
  await p.waitForFunction(() => window.fake.started.length >= 1);
  await p.click("#start");
  await p.waitForTimeout(720);
  await p.evaluate(() => (window.fake.tone.frequency.value = 329.628));
  await p.waitForFunction(() => window.fake.started.length >= 2);
  await p.waitForTimeout(630);
  await p.click("#start");
  await waitForTake(p);
  const data = await project(p);
  assert.equal(data.instrument, "haegeum");
  assert.deepEqual(
    data.notes.map((n) => n.pitch),
    [57, 64],
  );
  assert.equal(
    await p.evaluate(() =>
      window.fake.tracks.every((t) => t.readyState === "ended"),
    ),
    true,
  );
  assert.equal(
    await p.evaluate(() => window.fake.started.every((t) => t.loop)),
    true,
  );
  await p.click("#again");
  await p.waitForSelector("#start:enabled");
  await p.keyboard.press("Escape");
  await p.waitForFunction(() =>
    window.fake.tracks.every((t) => t.readyState === "ended"),
  );
  assert.equal(await p.textContent("#count"), "2음");
  await p.click("#again");
  await p.waitForSelector("#start:enabled");
  await p.click("#start");
  await p.waitForTimeout(760);
  await p.evaluate(() =>
    window.fake.tracks.at(-1).dispatchEvent(new Event("ended")),
  );
  await p.waitForFunction(() =>
    document
      .getElementById("notice")
      .textContent.includes("마이크 연결이 끊겨서"),
  );
  await waitForTake(p);
  assert.deepEqual(
    (await project(p)).notes.map((n) => n.pitch),
    [57],
  );
});
test("denied microphone and invalid projects leave the current work intact", async (t) => {
  const p = await pageFor(t, 900, () => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      },
    });
  });
  await example(p);
  await p.click("#again");
  await p.waitForFunction(() =>
    document.querySelector("#micTip").textContent.includes("권한"),
  );
  await p.keyboard.press("Escape");
  await p.setInputFiles("#file", {
    name: "bad.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"version":"wrong"}'),
  });
  await p.waitForSelector("#notice.problem");
  assert.equal(await p.textContent("#count"), "15음");
});
test("choose an excerpt from a long recording, then send only edited notes to the studio", async (t) => {
  const p = await pageFor(t);
  const wav = await (
    await p.request.get(new URL("/api/hum/example/wind", root).href)
  ).body();
  const double = Buffer.concat([wav, wav.subarray(44)]);
  double.writeUInt32LE(double.length - 8, 4);
  double.writeUInt32LE(double.length - 44, 40);
  await p.setInputFiles("#file", {
    name: "long.wav",
    mimeType: "audio/wav",
    buffer: double,
  });
  await p.fill("#from", "0");
  await p.fill("#duration", "7");
  await p.click("#checkClip");
  await p.click("#import");
  await waitForTake(p);
  await p.selectOption("#pitch", "62");
  const popup = p.waitForEvent("popup");
  await p.click("#toStudio");
  const q = await popup;
  q.setDefaultTimeout(12000);
  await q.waitForFunction(
    () => document.querySelector("#stats")?.textContent?.length,
  );
  assert.equal(await q.inputValue("#pitch"), "62");
  for (const page of [p, q])
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("sori-take")),
      null,
    );
  await q.close();
});
for (const width of [320, 750, 1080]) {
  test("home and editable performance fit " + width + "px", async (t) => {
    const p = await pageFor(t, width);
    const fits = () =>
      p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    assert.ok(await fits());
    await example(p, "spring");
    await p.click("#zoom");
    assert.ok(await fits());
    await p.click("#fit");
    assert.ok(await fits());
  });
}
test("failed detection offers the original in memory without replacing a good song", async (t) => {
  const p = await pageFor(t);
  await example(p);
  const wav = await (
    await p.request.get(new URL("/api/hum/example/ripple", root).href)
  ).body();
  wav.fill(0, 44);
  await p.setInputFiles("#file", {
    name: "quiet.wav",
    mimeType: "audio/wav",
    buffer: wav,
  });
  await p.waitForSelector("#unheard[open]");
  assert.match(await p.textContent("#explain"), /작아요|거의 없어요/);
  const pending = p.waitForEvent("download");
  await p.click("#saveRaw");
  const bytes = await readFile(await (await pending).path());
  assert.equal(bytes.length, wav.length);
  await p.keyboard.press("Escape");
  assert.equal(await p.textContent("#count"), "15음");
});
test("trim unused ends without breaking comparison, undo or reanalysis", async (t) => {
  const p = await pageFor(t);
  await example(p, "wind");
  const original = await project(p, true);
  await p.click("#repeat");
  await p.click("#tighten");
  await waitForTake(p);
  assert.equal(await p.isVisible("#loops"), false);
  const shorter = await project(p, true);
  assert.equal(shorter.notes[0].start, 140);
  assert.ok(shorter.duration < original.duration);
  assert.ok(shorter.audio.length < original.audio.length);
  assert.equal(
    shorter.notes[1].start - shorter.notes[0].start,
    original.notes[1].start - original.notes[0].start,
  );
  await p.click("#undo");
  await waitForTake(p);
  assert.deepEqual(await project(p, true), original);
  await p.click("#redo");
  await waitForTake(p);
  await p.click("#precision summary");
  await p.click("#retry");
  await p.waitForFunction(() =>
    document.querySelector("#notice").textContent.includes("다시 찾았어요"),
  );
  await waitForTake(p);
  assert.equal(await p.textContent("#count"), "37음");
});
test("selecting an instrument after listening to the hum plays it, even when the first preview is busy", async (t) => {
  const p = await pageFor(t);
  await example(p);
  await p.click("[data-listen=hum]");
  let tries = 0;
  await p.route("**/api/hum/play", (route) =>
    ++tries <= 4
      ? route.fulfill({ status: 429, json: { error: "occupied" } })
      : route.continue(),
  );
  await p.click("[data-patch=danso]");
  await waitForTake(p);
  assert.equal(tries, 5);
  assert.equal(
    await p.getAttribute("[data-listen=music]", "aria-pressed"),
    "true",
  );
  assert.equal(
    await p.getAttribute("[data-patch=danso]", "aria-pressed"),
    "true",
  );
});
test("tempo following is optional, stored and only offered for measured jangdan", async (t) => {
  const p = await pageFor(t);
  await example(p);
  assert.equal(await p.isVisible("#follow"), false);
  await p.selectOption("#rhythm", "jajinmori");
  await p.check("#follow");
  await waitForTake(p);
  const s = await project(p);
  assert.equal(s.follow, true);
  assert.equal(s.rhythm, "jajinmori");
  await p.selectOption("#rhythm", "free");
  assert.equal(await p.isVisible("#follow"), false);
});

test("a native save dialog cancellation keeps edited notes marked unsaved", async (t) => {
  const p = await pageFor(t, 1280, () => {
    window.sorieumSaveFeedback = true;
    let attempt = 0;
    HTMLAnchorElement.prototype.click = function () {
      const detail = {
        url: this.href,
        result: attempt++ ? "saved" : "cancelled",
      };
      window.dispatchEvent(
        new CustomEvent("sorieum-save", {
          detail: { url: "other", result: "saved" },
        }),
      );
      window.dispatchEvent(new CustomEvent("sorieum-save", { detail }));
    };
  });
  await example(p);
  await p.click("[data-patch=daegeum]");
  assert.ok(await p.isVisible("#dirty"));
  for (const ok of [false, true]) {
    await p.click("#save");
    await p.click("#download");
    await p.waitForFunction(
      (w) => document.getElementById("notice").textContent.includes(w),
      ok ? "저장했어요" : "취소했어요",
    );
    assert.equal(await p.isVisible("#dirty"), !ok);
    assert.equal(await p.textContent("#count"), "15음");
  }
});

test("the original hum exercises offer optional lyrics that fit and protect edits", async (t) => {
  const p = await pageFor(t, 1000);
  for (const [key, lyrics, n] of [
    ["wind", "바람아", 37],
    ["ripple", "하얀 달이", 15],
    ["spring", "꽃피는 봄이", 31],
  ]) {
    await example(p, key);
    const popup = p.waitForEvent("popup");
    await p.click("#toStudio");
    const q = await popup;
    q.setDefaultTimeout(12000);
    await q.waitForSelector("#exampleLyrics:visible");
    assert.equal(await q.inputValue("#lyrics"), "");
    await q.fill("#lyrics", "별");
    assert.equal(await q.isVisible("#exampleLyrics"), false);
    await q.click("#clearLyrics");
    await q.click("#exampleLyrics");
    assert.ok((await q.inputValue("#lyrics")).startsWith(lyrics));
    await q.click("#apply");
    const response = q.waitForResponse((r) => r.url().endsWith("/edit/sing"));
    await q
      .getByText(/함께 부르기$/)
      .last()
      .click();
    const data = await (await response).json();
    assert.equal(data.song?.lead, "singer", data.error);
    assert.equal(data.song.notes.length, n);
    await q.close();
    await p.click("#back");
  }
});

test("a blocked project download keeps the hum unsaved", async (t) => {
  const p = await pageFor(t, 1280, undefined, false);
  await example(p);
  await p.click("[data-patch=daegeum]");
  await p.waitForSelector("#dirty:visible");
  await p.click("#save");
  const waiting = p.waitForEvent("download");
  await p.click("#download");
  assert.ok(await (await waiting).failure());
  await p.waitForSelector("#busy", { state: "hidden" });
  assert.ok(await p.isVisible("#dirty"));
  await p.click("#notice .dismiss-save");
  assert.ok(await p.isVisible("#dirty"));
});

test("only the downloaded hum can be acknowledged, never a later edit", async (t) => {
  const p = await pageFor(t, 390);
  await example(p);
  await p.click("[data-patch=daegeum]");
  await project(p);
  assert.ok(await p.isVisible("#dirty"));
  const previous = await p.waitForSelector("#notice .confirm-save");
  await p.click("[data-patch=gayageum]");
  await previous.evaluate((button) => button.click());
  assert.ok(await p.isVisible("#dirty"));
  await project(p);
  await p.click("#notice .confirm-save");
  assert.equal(await p.isVisible("#dirty"), false);
  await p.click("[data-patch=daegeum]");
  assert.ok(await p.isVisible("#dirty"));
});

async function phraseAudio(p, silent = false) {
  const wav = await (
    await p.request.get(new URL("/api/hum/example/ripple", root).href)
  ).body();
  if (silent) wav.fill(0, 44);
  await p.setInputFiles("#phraseInput", {
    name: "다시 부른 소절.wav",
    mimeType: "audio/wav",
    buffer: wav,
  });
}
test("replace a phrase, compare both takes and undo without changing the source or mix", async (t) => {
  const p = await pageFor(t, 380);
  await example(p, "spring");
  const original = await project(p, true);
  assert.ok(original.audio);
  await p.click("#phrase");
  await p.selectOption("#phraseFirst", "4");
  await p.selectOption("#phraseLast", "11");
  await phraseAudio(p);
  await p.waitForSelector("#phraseApply:enabled");
  assert.equal(
    await p
      .locator("#phraseDialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    true,
  );
  for (const id of ["hearOld", "hearNew"]) {
    await p.click("#" + id);
    await p.waitForSelector("#" + id + "[aria-pressed=true]");
    await p.click("#" + id);
    assert.equal(await p.getAttribute("#" + id, "aria-pressed"), "false");
  }
  await p.click("#phraseApply");
  await waitForTake(p);
  const result = await project(p, true);
  assert.equal(result.notes.length, original.notes.length - 8 + 15);
  assert.deepEqual(result.notes.slice(0, 4), original.notes.slice(0, 4));
  assert.deepEqual(result.notes.slice(19), original.notes.slice(12));
  assert.equal(result.notes[4].start, original.notes[4].start);
  const end = (n) => n.start + n.duration;
  assert.equal(end(result.notes[18]), end(original.notes[11]));
  assert.deepEqual({ ...result, notes: original.notes }, original);
  await p.click("#undo");
  assert.deepEqual(await project(p, true), original);
  await p.click("#redo");
  const withoutVoice = await project(p);
  assert.deepEqual(withoutVoice.notes, result.notes);
  assert.ok(!withoutVoice.audio);
  await p.setInputFiles("#file", {
    name: "새 구절.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(withoutVoice)),
  });
  await p.waitForSelector("#busy", { state: "hidden" });
  await waitForTake(p);
  assert.deepEqual(await project(p), withoutVoice);
});
test("a new phrase can be sung into an existing melody and cancelled safely", async (t) => {
  const p = await pageFor(t, 1120, virtualMic);
  await example(p);
  const before = await project(p, true);
  await p.click("#phrase");
  await p.click("#phraseMic");
  await p.waitForSelector("#start:enabled");
  await p.click("#start");
  await p.waitForTimeout(780);
  await p.click("#start");
  await p.waitForSelector("#phraseApply:enabled");
  assert.equal(await p.getAttribute("#newLine", "aria-label"), "라3");
  assert.ok(
    await p.evaluate(() =>
      window.fake.tracks.every((track) => track.readyState === "ended"),
    ),
  );
  await p.keyboard.press("Escape");
  await p.waitForSelector("#phraseDialog", { state: "hidden" });
  assert.deepEqual(await project(p, true), before);
  await p.click("#phrase");
  assert.ok(await p.isDisabled("#phraseApply"));
  await p.click("#phraseMic");
  await p.waitForSelector("#start:enabled");
  await p.click("#start");
  await p.waitForTimeout(650);
  await p.evaluate(() =>
    window.fake.tracks.at(-1).dispatchEvent(new Event("ended")),
  );
  await p.waitForSelector("#phraseStatus.problem");
  assert.ok(await p.isDisabled("#phraseApply"));
  await p.click("#phraseDialog [data-close]");
  assert.deepEqual(await project(p, true), before);
});
test("silent and cancelled phrase analysis cannot overwrite a later edit", async (t) => {
  const p = await pageFor(t);
  await example(p);
  const before = await project(p);
  await p.click("#phrase");
  await phraseAudio(p, true);
  await p.waitForSelector("#phraseStatus.problem");
  assert.ok(await p.isDisabled("#phraseApply"));
  let release;
  const gate = new Promise((r) => (release = r));
  await p.route("**/api/hum/listen", async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  const requested = p.waitForRequest("**/api/hum/listen");
  await phraseAudio(p);
  await requested;
  await p.click("#phraseDialog [data-close]");
  await p.selectOption("#pitch", "68");
  release();
  await waitForTake(p);
  const after = await project(p);
  assert.deepEqual(after.notes, [
    { ...before.notes[0], pitch: 68 },
    ...before.notes.slice(1),
  ]);
  await p.click("#phrase");
  assert.ok(await p.isDisabled("#phraseApply"));
});
test("jump to uncertain pitches in order without changing the project", async (t) => {
  const p = await pageFor(t, 360);
  await example(p);
  const data = await project(p);
  data.notes.forEach((n, i) => (n.certainty = [2, 6].includes(i) ? 50 : 96));
  await p.setInputFiles("#file", {
    name: "불확실.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await p.waitForSelector("#uncertain");
  await waitForTake(p);
  for (const i of [3, 7, 3]) {
    await p.click("#uncertain");
    assert.equal(await p.textContent("#which"), i + " / 15");
  }
  assert.deepEqual(await project(p), data);
});

test("room filtering is opt-in, applies to retakes and does not alter reference audio", async (t) => {
  const p = await pageFor(t);
  const calls = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/listen")) calls.push(r.postDataJSON().room ?? false);
  });
  await example(p, "wind");
  const initial = await project(p, true);
  await p.click("#precision summary");
  assert.equal(await p.isChecked("#room"), false);
  await p.check("#room");
  await p.click("#retry");
  await p.waitForFunction(() =>
    document.querySelector("#notice").textContent.includes("다시 찾았어요"),
  );
  await waitForTake(p);
  const updated = await project(p, true);
  assert.equal(updated.audio, initial.audio);
  assert.equal(updated.room, undefined);
  await p.click("#phrase");
  await phraseAudio(p);
  await p.waitForSelector("#phraseApply:enabled");
  await p.keyboard.press("Escape");
  assert.deepEqual(calls, [false, true, true]);
  updated.title = "설정 초기화 확인";
  await p.setInputFiles("#file", {
    name: "다시.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(updated)),
  });
  await p.waitForSelector("#busy", { state: "hidden" });
  await waitForTake(p);
  assert.equal(await p.inputValue("#title"), updated.title);
  assert.equal(await p.isChecked("#room"), false);
});

async function songDownload(p, type = "project") {
  if (type !== "project") await p.selectOption("#songFormat", type);
  const pending = p.waitForEvent("download");
  await p.click(type === "project" ? "#songSave" : "#songExport");
  return readFile(await (await pending).path());
}
function songPart(p, n) {
  return p.locator("#songList li").nth(n - 1);
}
async function songReady(p, n) {
  await p.waitForFunction(
    (n) =>
      document.querySelectorAll("#songList li").length === n &&
      !document.querySelector("#songControls").disabled,
    n,
  );
}
function documentFile(name, item) {
  return {
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(item)),
  };
}
test("song assembles three hummed examples, plays a later section and round-trips audio, tempo and gaps", async (t) => {
  const p = await pageFor(t);
  p.setDefaultTimeout(22000);
  await p.click("#song");
  await p.click("#songExample");
  await songReady(p, 3);
  assert.equal(await p.textContent("#songState"), "미저장");
  assert.ok((await p.textContent("#songCredits")).includes("국립국악원"));
  assert.equal(
    await songPart(p, 1).locator("button.songPartTitle").textContent(),
    "바람길",
  );
  await p.fill("#songTitle", "산책");
  await p.keyboard.press("Enter");
  await p.locator('[aria-label="1번째 구절 뒤 쉼"]').selectOption("500");
  await songReady(p, 3);
  await p.locator('[aria-label="2번째 구절 악기"]').selectOption("ajaeng");
  await songReady(p, 3);
  await p.click('[aria-label="2번째 구절부터 듣기"]');
  await p.waitForFunction(
    () => +document.querySelector("#songCursor").value > 24000,
  );
  await p.click("#songToggle");
  assert.ok(
    await p.evaluate(() => +document.querySelector("#songCursor").max > 45000),
  );
  const project = JSON.parse(await songDownload(p));
  assert.equal(project.version, "sorieum-song-1");
  assert.equal(project.title, "산책");
  assert.equal(project.sections.length, 3);
  assert.equal(project.sections[0].gap, 500);
  assert.equal(project.sections[1].score.instrument, "ajaeng");
  assert.equal(project.sections[0].score.rhythm, "gutgeori");
  assert.ok(!JSON.stringify(project).includes('"audio"'));
  assert.equal(await p.textContent("#songState"), "미저장");
  await p.click("#songNotice .confirm-save");
  assert.equal(await p.textContent("#songState"), "저장됨");
  const wav = await songDownload(p, "wav");
  assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(
    (await songDownload(p, "mid")).subarray(0, 4).toString(),
    "MThd",
  );
  await p.click("#songClose");
  await p.reload();
  await p.setInputFiles("#file", documentFile("산책.song.json", project));
  await songReady(p, 3);
  assert.equal(await p.inputValue("#songTitle"), "산책");
  assert.ok((await songDownload(p, "wav")).equals(wav));
});
test("song edits are reversible, independent of the current take, and invalidate a stale save receipt", async (t) => {
  const p = await pageFor(t);
  await example(p);
  const first = await project(p, true);
  await p.click("#song");
  await p.click("#songAdd");
  await songReady(p, 1);
  const shot = JSON.parse(await songDownload(p));
  assert.equal(shot.sections[0].score.audio, undefined);
  assert.ok(first.audio);
  const old = await p.locator("#songNotice .confirm-save").elementHandle();
  await p.click('[aria-label="1번째 구절 복제"]');
  await songReady(p, 2);
  await old.evaluate((button) => button.click());
  assert.equal(await p.textContent("#songState"), "미저장");
  await p.locator('[aria-label="1번째 구절 악기"]').selectOption("danso");
  await songReady(p, 2);
  await p.click('[aria-label="1번째 구절 뒤로"]');
  await songReady(p, 2);
  const patches = () =>
    p
      .locator('select[aria-label$="구절 악기"]')
      .evaluateAll((items) => items.map((el) => el.value));
  assert.deepEqual(await patches(), ["haegeum", "danso"]);
  await p.click("#songUndo");
  assert.deepEqual(await patches(), ["danso", "haegeum"]);
  await p.click("#songRedo");
  assert.deepEqual(await patches(), ["haegeum", "danso"]);
  await p.click('[aria-label="1번째 구절 삭제"]');
  await songReady(p, 1);
  await p.click("#songClose");
  assert.deepEqual(await project(p, true), first);
  await p.click("#song");
  assert.deepEqual(await patches(), ["danso"]);
  await songPart(p, 1).locator(".songPartTitle").click();
  await waitForTake(p);
  await p.click('[data-patch="piri"]');
  await p.click("#song");
  await p.getByText("현재 가락으로 교체", { exact: true }).click();
  await songReady(p, 1);
  assert.deepEqual(await patches(), ["piri"]);
});
test("song appends a fresh virtual mic take, releases capture and fits narrow screens", async (t) => {
  const p = await pageFor(t, 360, virtualMic);
  await p.click("#song");
  await p.click("#songRecord");
  await p.waitForSelector("#start:enabled");
  await p.selectOption("#liveInstrument", "danso");
  await p.click("#start");
  await p.waitForTimeout(830);
  await p.click("#start");
  await songReady(p, 1);
  assert.ok(
    await p.evaluate(() =>
      window.fake.tracks.every((t) => t.readyState === "ended"),
    ),
  );
  const project = JSON.parse(await songDownload(p));
  assert.equal(project.sections[0].score.instrument, "danso");
  assert.equal(project.sections[0].score.notes[0].pitch, 57);
  assert.equal(project.sections[0].score.audio, undefined);
  for (const width of [320, 390, 730, 1080]) {
    await p.setViewportSize({ width, height: 840 });
    assert.ok(
      await p.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll("#songDialog,#songList,#songList li"),
        ].every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
      String(width),
    );
  }
});
test("song import is all-or-nothing, drops embedded recordings and rejects bad or cancelled replacements", async (t) => {
  const p = await pageFor(t);
  await example(p, "ripple");
  const clip = await project(p, true);
  const requests = [];
  p.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/api/hum/"))
      requests.push(r.postData());
  });
  await p.click("#song");
  const ok = documentFile("가락.hum.json", clip);
  await p.setInputFiles("#songFiles", [ok, ok]);
  await songReady(p, 2);
  assert.ok(!requests.some((value) => value.includes('"audio"')));
  const before = JSON.parse(await songDownload(p));
  const bad = documentFile("손상.hum.json", { ...clip, notes: [] });
  await p.setInputFiles("#songFiles", [ok, bad]);
  await p.waitForSelector("#songNotice.problem");
  assert.equal(await p.locator("#songList li").count(), 2);
  await p.setInputFiles(
    "#songInput",
    documentFile("손상.song.json", { ...before, sections: [{ score: clip }] }),
  );
  await p.waitForFunction(() =>
    document.querySelector("#songNotice").textContent.includes("원음"),
  );
  assert.deepEqual(JSON.parse(await songDownload(p)), before);
  const delayed = {};
  const started = new Promise((r) => (delayed.ready = r));
  const finish = new Promise((r) => (delayed.finish = r));
  await p.route("**/api/hum/song/check", async (route) => {
    delayed.ready();
    await finish;
    await route.continue().catch(() => {});
  });
  await p.click('[aria-label="1번째 구절 복제"]');
  await started;
  await p.click("#songClose");
  await p.click("#song");
  delayed.finish();
  await songReady(p, 2);
  assert.deepEqual(JSON.parse(await songDownload(p)), before);
});

test("song keeps a rendered take and position across title edits, undo and redo", async (t) => {
  const p = await pageFor(t);
  await example(p);
  await p.click("#song");
  await p.click("#songAdd");
  await songReady(p, 1);
  const renders = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/song/play")) renders.push(r.url());
  });
  await p.click("#songPreview");
  const cursor = () => p.inputValue("#songCursor");
  await p.waitForFunction(
    () => +document.querySelector("#songCursor").value > 200,
  );
  await p.fill("#songTitle", "  늦은 산책  ");
  await p.keyboard.press("Enter");
  assert.equal(await p.isVisible("#songAudio"), true);
  assert.equal(await p.getAttribute("#songToggle", "title"), "일시 정지");
  await p.click("#songToggle");
  const paused = await cursor();
  assert.ok(+paused > 0);
  await p.click("#songUndo");
  assert.equal(await p.inputValue("#songTitle"), "나의 곡");
  await p.click("#songRedo");
  assert.equal(await p.inputValue("#songTitle"), "늦은 산책");
  assert.equal(await cursor(), paused);
  assert.equal(JSON.parse(await songDownload(p)).title, "늦은 산책");
  await p.click("#songPreview");
  await p.waitForSelector('#songToggle[title="일시 정지"]');
  assert.equal(renders.length, 1);
  await p.locator('[aria-label="1번째 구절 악기"]').selectOption("ajaeng");
  await songReady(p, 1);
  assert.equal(await p.isVisible("#songAudio"), false);
  await p.click("#songPreview");
  await p.waitForSelector('#songToggle[title="일시 정지"]');
  assert.equal(renders.length, 2);
});
test("song warns before leaving during a title edit and normalizes it once", async (t) => {
  const p = await pageFor(t);
  await p.click("#song");
  const song = {
    version: "sorieum-song-1",
    title: "나의 곡",
    sections: [
      {
        score: {
          version: "sorieum-hum-1",
          duration: 1200,
          bpm: 88,
          notes: [{ start: 50, duration: 500, pitch: 60 }],
        },
      },
    ],
  };
  await p.setInputFiles("#songInput", documentFile("나의 곡.song.json", song));
  await songReady(p, 1);
  const warn = () =>
    p.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
  assert.equal(await warn(), false);
  await p.fill("#songTitle", "봄 산책".normalize("NFD"));
  assert.equal(await p.textContent("#songState"), "미저장");
  assert.equal(await warn(), true);
  await p.keyboard.press("Enter");
  assert.equal(await p.inputValue("#songTitle"), "봄 산책");
  await p.click("#songUndo");
  assert.equal(await p.textContent("#songState"), "저장됨");
  assert.equal(await warn(), false);
  await p.fill("#songTitle", "  ");
  await p.keyboard.press("Enter");
  assert.equal(await p.inputValue("#songTitle"), "나의 곡");
  assert.equal(await p.isDisabled("#songUndo"), true);
  await p.fill("#songTitle", "겨울");
  await p.keyboard.press("Escape");
  await p.click("#song");
  assert.equal(await p.inputValue("#songTitle"), "겨울");
  assert.equal(await warn(), true);
});

test("a take title protects unsaved typing without waiting for blur or replaying the music", async (t) => {
  const p = await pageFor(t);
  const clip = {
    version: "sorieum-hum-1",
    title: "솔바람",
    duration: 1200,
    bpm: 88,
    notes: [{ start: 50, duration: 500, pitch: 60 }],
  };
  const renders = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/hum/play")) renders.push(r.url());
  });
  await p.setInputFiles("#file", documentFile("솔바람.hum.json", clip));
  await waitForTake(p);
  const warns = () =>
    p.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
  assert.equal(await warns(), false);
  await p.fill("#title", " 바람결 ".normalize("NFD"));
  assert.equal(await warns(), true);
  assert.ok(await p.isVisible("#dirty"));
  await p.fill("#title", "솔바람 ");
  assert.equal(await warns(), false);
  await p.fill("#title", " 바람결 ".normalize("NFD"));
  await p.keyboard.press("Enter");
  assert.equal(await p.inputValue("#title"), "바람결");
  await p.click("#undo");
  assert.equal(await p.inputValue("#title"), clip.title);
  await waitForTake(p);
  assert.equal(await warns(), false);
  await p.click("#redo");
  await waitForTake(p);
  assert.equal(await p.inputValue("#title"), "바람결");
  assert.equal(renders.length, 1);
  assert.equal((await project(p)).title, "바람결");
  const receipt = await p.waitForSelector("#notice .confirm-save");
  await p.fill("#title", "다시 바꾼 제목");
  await receipt.evaluate((b) => b.click());
  assert.ok(await p.isVisible("#dirty"));
  await p.keyboard.press("Control+s");
  const wait = p.waitForEvent("download");
  await p.click("#download");
  const result = JSON.parse(await readFile(await (await wait).path()));
  assert.equal(result.title, "다시 바꾼 제목");
  await p.click("#notice .confirm-save");
  assert.equal(await warns(), false);
});

test("play the same loop once as voice then solo lead without changing the mix or making another request", async (t) => {
  const p = await pageFor(t, 1100, () => {
    const real = AudioBufferSourceNode.prototype.start;
    window.passes = [];
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.passes.push({
        rate: this.buffer.sampleRate,
        channels: this.buffer.numberOfChannels,
        range: args.slice(1),
        loop: this.loop,
      });
      return real.apply(this, args);
    };
  });
  await example(p, "wind");
  await p.click("[data-listen=both]");
  await p.click("#play");
  await p.click("#repeat");
  await p.click("#noteLoop");
  await p.evaluate(() => {
    window.passes.length = 0;
  });
  const requests = [];
  p.on("request", (r) => requests.push(r.url()));
  const state = () =>
    p.evaluate(() => [
      ...Array.from(
        document.querySelectorAll("#mixer input, #loopA, #loopB"),
        (field) => field.value,
      ),
      document.querySelector("#repeat").getAttribute("aria-pressed"),
      document.querySelector("[data-listen=both]").getAttribute("aria-pressed"),
      document.querySelector("#undo").disabled,
      document.querySelector("#dirty").hidden,
    ]);
  const before = await state();
  await p.click("#compare");
  await p.waitForSelector('#compare[data-stage="hum"]');
  await p.waitForSelector('#compare[data-stage="lead"]');
  await p.waitForSelector('#compare[aria-pressed="false"]');
  const runs = await p.evaluate(() => window.passes);
  assert.equal(runs.length, 2);
  assert.deepEqual(
    runs.map((x) => [x.rate, x.channels, x.loop]),
    [
      [22050, 1, false],
      [44100, 2, false],
    ],
  );
  assert.deepEqual(runs[0].range, runs[1].range);
  assert.ok(runs[0].range[1] < 1.4);
  assert.deepEqual(await state(), before);
  assert.deepEqual(requests, []);
});
test("a new selection or edit stops a voice comparison and a stale reply never starts", async (t) => {
  const p = await pageFor(t, 390);
  await example(p, "wind");
  await p.click("#compare");
  await p.waitForSelector('#compare[data-stage="hum"]');
  await p.click("#next");
  assert.equal(await p.getAttribute("#compare", "aria-pressed"), "false");
  assert.match(await p.title(), /소리이음/);
  await p.click("#compare");
  await p.waitForSelector('#compare[data-stage="hum"]');
  await p.selectOption("#pitch", "58");
  await waitForTake(p);
  assert.equal(await p.getAttribute("#compare", "aria-pressed"), "false");
  assert.equal(await p.getAttribute("#play", "title"), "재생 (Space)");
  await p.click("#undo");
  await waitForTake(p);
  await p.click("#compare");
  await p.click("#compare");
  assert.equal(await p.getAttribute("#compare", "aria-pressed"), "false");
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
});
test("comparison respects mute and stays unavailable in a score without a recording", async (t) => {
  const p = await pageFor(t);
  await example(p);
  await p.locator("#mix-hum").fill("0");
  await p.click("#compare");
  assert.match(await p.textContent("#notice"), /음량/);
  assert.equal(await p.getAttribute("#compare", "aria-pressed"), "false");
  const data = await project(p, false);
  assert.ok(!data.audio);
  await p.click("#back");
  await p.setInputFiles("#file", {
    name: "play.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await waitForTake(p);
  assert.equal(await p.locator("#compare").isVisible(), false);
});

async function bandReady(p, n, sound = false) {
  await p.waitForFunction(
    ([count, ready]) => {
      const rows = document.querySelectorAll("#bandTracks li").length;
      return (
        (count ? rows === count : rows > 0) &&
        !document.querySelector("#bandControls").disabled &&
        (!ready || !document.querySelector("#bandSeek").disabled)
      );
    },
    [n, sound],
    { timeout: 25000 },
  );
}
async function bandExample(t, init, width = 1280) {
  const p = await pageFor(t, width, init);
  p.setDefaultTimeout(20000);
  await p.click("#bandStart");
  await p.click("#bandExample");
  await bandReady(p, 8);
  return p;
}
async function bandDownload(p, kind = "project", include = false) {
  if (kind !== "project") await p.selectOption("#bandFormat", kind);
  if (include) await p.check("#bandInclude");
  const ready = p.waitForEvent("download");
  await p.click(kind === "project" ? "#bandSave" : "#bandExport");
  return readFile(await (await ready).path());
}
async function bandFile(p, button, files) {
  const ready = p.waitForEvent("filechooser");
  await p.click(button);
  await (await ready).setFiles(files);
}
async function bandInput(p, key) {
  const response = await p.request.get(root + "/api/hum/example/" + key);
  assert.equal(response.status(), 200, key + " recording");
  return {
    name: key + ".wav",
    mimeType: "audio/wav",
    buffer: await response.body(),
  };
}
test("band: one clock, twelve chosen tracks, solo, pan and undo without rerenders", async (t) => {
  const p = await bandExample(t);
  const renders = [];
  p.on("request", (r) => {
    if (r.url().endsWith("band/play")) renders.push(1);
  });
  await p.click("#bandAdd");
  for (const key of ["piri", "gayageum25", "haegeum", "yanggeum"])
    await p.check('#bandChoices [value="' + key + '"]');
  assert.ok(await p.isDisabled('#bandChoices [value="geomungo"]'));
  await p.click("#bandPickAdd");
  await bandReady(p, 12, true);
  assert.ok(await p.isDisabled("#bandAdd"));
  for (const [width, height] of [
    [945, 800],
    [1024, 768],
    [1340, 860],
  ]) {
    await p.setViewportSize({ width, height });
    const fit = await p.evaluate(() => {
      const list = document.querySelector("#bandTracks");
      const last = list.lastElementChild.getBoundingClientRect();
      const board = document.querySelector("#bandDialog");
      return {
        width:
          list.scrollWidth <= list.clientWidth + 1 &&
          board.scrollWidth <= board.clientWidth + 1,
        height:
          list.scrollHeight <= list.clientHeight + 1 &&
          last.bottom <= board.getBoundingClientRect().bottom,
      };
    });
    assert.deepEqual(fit, { width: true, height: true }, String(width));
  }
  const count = renders.length;
  await p.click("#bandPlay");
  await p.waitForFunction(
    () => +document.querySelector("#bandSeek").value > 100,
  );
  await p.locator('#bandTracks [data-key="solo"]').nth(10).click();
  await p.locator('#bandTracks [data-key="mute"]').nth(11).click();
  await p.locator("#bandTracks .bandId").nth(11).click();
  await p.locator("#bandPan").press("End");
  const lastFader = p.locator("#bandTracks .bandStrip input").last();
  const previousLevel = await lastFader.inputValue();
  assert.ok(+previousLevel > 0);
  await lastFader.press("Home");
  await p.click("#bandUndo");
  assert.equal(await lastFader.inputValue(), previousLevel);
  await p.click("#bandRedo");
  assert.equal(
    await p.locator("#bandTracks .bandStrip input").last().inputValue(),
    "0",
  );
  assert.equal(renders.length, count);
  const result = JSON.parse(await bandDownload(p));
  assert.equal(result.layers.length, 12);
  assert.equal(result.layers[10].solo, true);
  assert.equal(result.layers[11].pan, 100);
  assert.equal(result.layers[11].mute, true);
  assert.ok(!JSON.stringify(result).includes('"audio"'));
  await p.click("#bandMixReset");
  assert.equal(
    await p.locator('#bandTracks .bandSwitch[aria-pressed="true"]').count(),
    0,
  );
  await p.click("#bandRemove");
  await bandReady(p, 11);
  await p.click("#bandUndo");
  await bandReady(p, 12);
});
test("band: files replace only the chosen layer, survive a new recommendation and reopen", async (t) => {
  const p = await bandExample(t);
  const original = JSON.parse(await bandDownload(p));
  const ripple = await bandInput(p, "ripple"),
    spring = await bandInput(p, "spring");
  await p.locator("#bandTracks .bandId").nth(1).click();
  await bandFile(p, "#bandSwap", ripple);
  await p.waitForFunction(
    () => document.getElementById("bandSource").textContent === "ripple",
  );
  await p.selectOption("#bandSync", "first");
  await bandReady(p, 8);
  await p.fill("#bandOffset", "80");
  await p.press("#bandOffset", "Tab");
  await bandReady(p, 8);
  await p
    .locator("#bandTracks .bandName select")
    .nth(1)
    .selectOption("haegeum");
  await bandReady(p, 8);
  const changed = JSON.parse(await bandDownload(p));
  assert.equal(changed.layers[1].score.title, "ripple");
  assert.equal(changed.layers[1].sync, "first");
  assert.equal(changed.layers[1].offset, 80);
  assert.equal(changed.layers[1].patch, "haegeum");
  assert.deepEqual(changed.layers[0], original.layers[0]);
  assert.deepEqual(changed.layers.slice(2), original.layers.slice(2));
  await bandFile(p, "#bandImport", [ripple, spring]);
  await p.click("#mapApply");
  await bandReady(p, 10);
  await p.click("#bandRecommend");
  await bandReady(p, 11);
  const project = JSON.parse(await bandDownload(p));
  assert.deepEqual(project.layers[1], changed.layers[1]);
  assert.equal(project.layers[3].score.title, "spring");
  await p.click("#bandClose");
  await bandFile(p, "#open", documentFile("takes.band.json", project));
  // The previous draft also had eleven tracks. Wait for the new file to
  // finish validation rather than accepting the hidden, previous list.
  await p.waitForFunction(
    () =>
      document.getElementById("bandDialog").open &&
      document.getElementById("bandState").textContent === "저장됨",
  );
  await bandReady(p, 11);
  assert.equal(await p.textContent("#bandState"), "저장됨");
  assert.ok(await p.isHidden("#bandReference"));
  await p.locator("#bandTracks .bandId").nth(3).click();
  await p.click("#bandMain");
  await bandReady(p, 11);
  const moved = JSON.parse(await bandDownload(p));
  assert.equal(moved.layers[0].score.title, "spring");
  assert.equal(moved.layers[3].score.title, "바람길");
});
test("band: real play transport and guide with one virtual microphone at a time", async (t) => {
  const p = await bandExample(t, virtualMic);
  await bandReady(p, 8, true);
  await p.locator("#bandTracks .bandId").nth(2).click();
  await p.check("#bandGuide");
  assert.equal(await p.textContent("#bandRecordAction"), "이 악기 녹음");
  await p.click("#bandReplace");
  await p.waitForSelector("#start:enabled");
  await p.click("#start");
  await p.waitForFunction(
    () => +document.querySelector("#bandSeek").value > 480,
  );
  await p.waitForTimeout(380);
  await p.click("#start");
  await p.waitForFunction(
    () => document.querySelector("#bandRole").value === "take",
  );
  await bandReady(p, 8);
  const b = JSON.parse(await bandDownload(p));
  assert.equal(b.layers[2].score.notes[0].pitch, 57);
  assert.equal(b.layers[2].patch, "geomungo");
  assert.equal(b.layers[2].role, "take");
  assert.equal(await p.textContent("#bandRecordAction"), "다시 녹음");
  assert.ok(
    await p.evaluate(() =>
      window.fake.tracks.every((t) => t.readyState === "ended"),
    ),
  );
  assert.equal(await p.getAttribute("#bandPlay", "title"), "재생");
});
test("band: fresh recording first, responsive mixer and one-click jump to the selected track", async (t) => {
  const p = await pageFor(t, 375, virtualMic);
  await p.click("#band");
  await p.click("#bandRecord");
  await p.waitForSelector("#start:enabled");
  await p.click("#start");
  await p.waitForTimeout(950);
  await p.click("#start");
  await bandReady(p, 0, true);
  await p.locator("#bandTracks .bandId").nth(1).click();
  assert.match(await p.textContent("#bandSelected"), /^02 /);
  await p.click("#bandReturn");
  for (const width of [320, 375, 420, 721, 945, 1024, 1300]) {
    await p.setViewportSize({ width, height: 800 });
    assert.deepEqual(
      await p.evaluate(() =>
        ["#bandDialog", "#bandBoard", "#bandTracks", "#bandDetail"].filter(
          (sel) => {
            const el = document.querySelector(sel);
            return el.scrollWidth > el.clientWidth + 2;
          },
        ),
      ),
      [],
      String(width),
    );
  }
  await p.click("#bandAdd");
  await p.setViewportSize({ width: 320, height: 650 });
  assert.ok(
    await p
      .locator("#bandPicker")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 2),
  );
});
test("band: optional reference, raw voice exclusion, project confirmation, MIDI and multitrack package", async (t) => {
  const p = await pageFor(t, 1280, virtualMic);
  p.setDefaultTimeout(20000);
  await p.click("#band");
  await p.click("#bandRecord");
  await p.waitForSelector("#start:enabled");
  await p.click("#start");
  await p.waitForTimeout(920);
  await p.click("#start");
  await bandReady(p, 0, true);
  const data = JSON.parse(await bandDownload(p));
  assert.ok(!JSON.stringify(data).includes('"audio"'));
  await p.click("#bandNotice .confirm-save");
  assert.equal(await p.textContent("#bandState"), "저장됨");
  const alone = await bandDownload(p, "wav"),
    withVoice = await bandDownload(p, "wav", true);
  assert.equal(alone.subarray(0, 4).toString(), "RIFF");
  assert.notDeepEqual(alone, withVoice);
  const mid = await bandDownload(p, "mid");
  assert.equal(mid.subarray(0, 4).toString(), "MThd");
  assert.equal(mid.readUInt16BE(10), data.layers.length + 1);
  const stem = await bandDownload(p, "stem");
  assert.equal(stem.subarray(0, 4).toString(), "RIFF");
  const pack = await bandDownload(p, "pack");
  assert.equal(pack.subarray(0, 2).toString(), "PK");
  assert.ok(pack.includes(Buffer.from("project.band.json")));
  assert.ok(!pack.includes(Buffer.from("lead.wav")));
});

test("band: a private copy restores only each track's own microphone audio locally", async (t) => {
  const p = await bandExample(t);
  await bandFile(p, "#bandImport", [
    await bandInput(p, "spring"),
    await bandInput(p, "ripple"),
  ]);
  await p.click("#mapApply");
  await bandReady(p, 10, true);
  const id = p.locator("#bandTracks .bandId");
  await id.nth(8).click();
  await p.click("#bandListen");
  assert.equal(await p.getAttribute("#bandListen", "aria-pressed"), "true");
  await id.nth(9).click();
  assert.equal(await p.getAttribute("#bandListen", "aria-pressed"), "false");
  await p.click("#bandListen");
  await p.click("#bandPlay");
  assert.equal(await p.getAttribute("#bandListen", "aria-pressed"), "false");
  await p.waitForFunction(() => +document.querySelector("#bandSeek").value > 0);
  await p.click("#bandPlay");
  const outgoing = [];
  p.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/api/hum/band/")) {
      const body = r.postDataBuffer();
      outgoing.push([body?.length || 0, !!body?.includes('"recordings"')]);
    }
  });
  const file = await bandDownload(p, "private");
  assert.ok(file.length > 2 * 1024 * 1024);
  const copy = JSON.parse(file);
  assert.equal(copy.recordings.length, 10);
  assert.equal(copy.recordings.filter(Boolean).length, 3);
  assert.notEqual(copy.recordings[8], copy.recordings[9]);
  const clean = JSON.parse(await bandDownload(p));
  assert.equal(clean.recordings, undefined);
  assert.deepEqual(copy.layers, clean.layers);
  await p.click("#bandClose");
  await bandFile(p, "#open", documentFile("local.band.json", copy));
  await p.waitForFunction(
    () =>
      document.querySelector("#bandDialog").open &&
      document.querySelector("#bandState").textContent === "저장됨",
  );
  await bandReady(p, 10, true);
  assert.ok(await p.isVisible("#bandReference"));
  await id.nth(8).click();
  assert.ok(await p.isVisible("#bandListen"));
  const saved = JSON.parse(await bandDownload(p, "private"));
  assert.deepEqual(saved, copy);
  assert.ok(outgoing.length);
  assert.ok(
    outgoing.every(
      ([length, includes]) => !includes && length < 2 * 1024 * 1024,
    ),
  );
  const invalid = { ...copy, recordings: copy.recordings.slice() };
  invalid.recordings[3] = invalid.recordings[0];
  await bandFile(p, "#bandLoad", documentFile("invalid.band.json", invalid));
  await p.waitForFunction(() =>
    document.querySelector("#bandNotice").textContent.includes("연결된 트랙"),
  );
  const kept = JSON.parse(await bandDownload(p, "private"));
  assert.deepEqual(kept, copy);
});
test("band: note editor keeps the chosen take, raw audio, phase and pan", async (t) => {
  const p = await bandExample(t);
  await bandFile(p, "#bandImport", [await bandInput(p, "spring")]);
  await bandReady(p, 9);
  await p.locator("#bandTracks .bandId").nth(8).click();
  await p.selectOption("#bandSync", "first");
  await bandReady(p, 9);
  await p.fill("#bandOffset", "250");
  await p.press("#bandOffset", "Tab");
  await bandReady(p, 9);
  await p.locator("#bandPan").press("End");
  const a = JSON.parse(await bandDownload(p, "private"));
  await p.click("#bandEdit");
  await waitForTake(p);
  assert.equal(await p.inputValue("#title"), "spring");
  await p.fill("#title", "수정한 트랙");
  await p.press("#title", "Tab");
  await p.click("#band");
  await bandReady(p, 9);
  await p.click("#bandCurrent");
  await p.waitForFunction(
    () => document.querySelector("#bandSource").textContent === "수정한 트랙",
  );
  const b = JSON.parse(await bandDownload(p, "private"));
  const changed = structuredClone(a);
  changed.layers[8].score.title = "수정한 트랙";
  assert.deepEqual(b, changed);
});

test("band: pick the lineup, preserve a locked take and assign distinct existing parts", async (t) => {
  const p = await bandExample(t);
  const selected = [
    "haegeum",
    "geomungo",
    "gayageum25",
    "danso",
    "janggu",
    "jing",
    "piri",
    "ajaeng",
  ];
  await p.locator("#bandTracks .bandId").nth(1).click();
  await p.check("#bandLock");
  await bandFile(p, "#bandImport", [await bandInput(p, "spring")]);
  await bandReady(p, 9);
  const first = JSON.parse(await bandDownload(p));
  await p.click("#bandLineup");
  for (const key of selected)
    await p.check('#bandChoices [value="' + key + '"]');
  await p.click("#bandPickAdd");
  await bandReady(p, 11, true);
  const next = JSON.parse(await bandDownload(p));
  assert.deepEqual(next.layers.slice(0, 3), [
    first.layers[0],
    first.layers[1],
    first.layers[8],
  ]);
  assert.deepEqual(
    next.layers.slice(3).map((x) => x.patch),
    selected,
  );
  const roles = new Set(next.layers.slice(3).map((x) => x.role));
  assert.ok(
    ["beat", "held", "short", "base", "share"].every((role) => roles.has(role)),
  );
  await p.locator("#bandTracks .bandId").nth(9).click();
  const midi = await bandDownload(p, "part");
  assert.equal(midi.toString("ascii", 0, 4), "MThd");
  assert.equal(midi.readUInt16BE(10), 2);
  assert.ok(midi.includes(Buffer.from("10 향피리")));
});
test("band: changing one patch reuses all other buffers and keeps playback position", async (t) => {
  const p = await bandExample(t);
  await bandReady(p, 8, true);
  const response = () =>
    p.waitForResponse((r) => r.url().endsWith("/band/play") && r.ok());
  const keys = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/band/play")) keys.push(r.postDataJSON().previous);
  });
  await p.locator("#bandSeek").press("End");
  await p.locator("#bandSeek").press("ArrowLeft");
  const mark = +(await p.inputValue("#bandSeek"));
  await p.click("#bandLoop");
  const r = response();
  await p.locator("#bandTracks .bandName select").nth(1).selectOption("piri");
  const data = await (await r).body();
  const info = JSON.parse(
    data.subarray(4, 4 + data.readUInt32LE(0)).toString(),
  );
  assert.equal(keys[0].length, 8);
  assert.deepEqual(info.updated, ["t1"]);
  await bandReady(p, 8, true);
  assert.equal(+(await p.inputValue("#bandSeek")), mark);
  assert.equal(await p.getAttribute("#bandLoop", "aria-pressed"), "true");
  await p.uncheck("#bandFocus");
  await bandReady(p, 8, true);
  const result = JSON.parse(await bandDownload(p));
  assert.equal(result.foreground, false);
  await p.click("#bandUndo");
  await bandReady(p, 8, true);
  assert.ok(await p.isChecked("#bandFocus"));
  await p.click("#bandClose");
  await p.click("#band");
  await bandReady(p, 8, true);
  assert.deepEqual(keys.at(-1), []);
});

test("band: start from six separate recordings, promote one, keep original takes after assignment", async (t) => {
  const p = await pageFor(t);
  p.setDefaultTimeout(25000);
  await p.click("#band");
  const takes = [];
  // Split the three bundled mono PCM examples into six unique audio inputs.
  for (const key of ["wind", "ripple", "spring"]) {
    const { buffer } = await bandInput(p, key);
    assert.equal(buffer.toString("ascii", 36, 40), "data");
    const mid = 44 + Math.floor((buffer.length - 44) / 4) * 2;
    for (const [a, b] of [
      [44, mid],
      [mid, buffer.length],
    ]) {
      const wav = Buffer.concat([
        buffer.subarray(0, 44),
        buffer.subarray(a, b),
      ]);
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.writeUInt32LE(wav.length - 44, 40);
      takes.push({
        name: "허밍-" + takes.length + ".wav",
        mimeType: "audio/wav",
        buffer: wav,
      });
    }
  }
  await bandFile(p, "#bandFile", takes);
  await p.click("#mapApply");
  await bandReady(p, 6, true);
  const project = JSON.parse(await bandDownload(p));
  const layers = project.layers;
  assert.equal(new Set(layers.map((l) => l.patch)).size, 6);
  assert.ok(
    (await p.locator("#bandTracks .bandBadge").nth(2).textContent()).includes(
      "허밍-2",
    ),
  );
  assert.equal(
    new Set(layers.map((l) => JSON.stringify(l.score.notes))).size,
    6,
  );
  for (const [i, layer] of layers.entries()) {
    assert.equal(layer.score.title, "허밍-" + i);
    assert.equal(layer.role, i ? "take" : "lead");
    assert.equal(layer.score.instrument, layer.patch);
  }
  assert.ok(!JSON.stringify(project).includes('"audio"'));
  const midi = await bandDownload(p, "mid");
  assert.equal(midi.readUInt16BE(10), 7);
  await p.locator("#bandTracks .bandId").nth(4).click();
  await p.click("#bandMain");
  await p.waitForFunction(
    () => document.getElementById("bandSource").textContent === "허밍-4",
  );
  await bandReady(p, 6, true);
  const switched = JSON.parse(await bandDownload(p));
  assert.deepEqual(switched.layers[0].score.notes, layers[4].score.notes);
  assert.deepEqual(switched.layers[4].score.notes, layers[0].score.notes);
  assert.equal(await p.isEnabled("#bandChooseLead"), true);
  // Six recordings plus three linked tones, and only include percussion
  // after explicitly selecting a jangdan.
  await p.selectOption("#bandRhythm", "none");
  await p.click("#bandRecommend");
  await bandReady(p, 9, true);
  await p.selectOption("#bandRhythm", "gutgeori");
  await p.click("#bandRecommend");
  await bandReady(p, 12, true);
  const again = JSON.parse(await bandDownload(p));
  assert.deepEqual(again.layers.slice(1, 6), switched.layers.slice(1));
  assert.deepEqual(again.layers[0].score.notes, layers[4].score.notes);
});
test("band: protect manually chosen instruments and reject a broken batch atomically", async (t) => {
  const p = await bandExample(t);
  const initial = JSON.parse(await bandDownload(p));
  const clip = await bandInput(p, "ripple");
  await bandFile(p, "#bandImport", [
    clip,
    documentFile("existing.band.json", initial),
  ]);
  await p.waitForFunction(() =>
    document.getElementById("bandNotice").textContent.includes("한 개씩"),
  );
  assert.deepEqual(JSON.parse(await bandDownload(p)), initial);
  const chosen = {
    ...initial.layers[0].score,
    title: "내가 고른 악기",
    instrument: "haegeum",
  };
  await bandFile(p, "#bandImport", [
    clip,
    documentFile("chosen.hum.json", chosen),
  ]);
  await p.click("#mapApply");
  await bandReady(p, 10, true);
  const after = JSON.parse(await bandDownload(p));
  assert.deepEqual(after.layers.slice(0, 8), initial.layers);
  assert.equal(after.layers[9].patch, "haegeum");
  assert.ok(
    ![...initial.layers.map((l) => l.patch), "haegeum"].includes(
      after.layers[8].patch,
    ),
  );
  await bandFile(p, "#bandImport", [clip, clip, clip]);
  await p.waitForFunction(() =>
    document.getElementById("bandNotice").textContent.includes("12개"),
  );
  assert.deepEqual(JSON.parse(await bandDownload(p)), after);
});

// Start the same way as the Ubuntu launcher. The previous tests cover
// opening an ensemble from the single-instrument editor at /hum.
async function tracksPage(t, width = 1340, init) {
  const p = await pageFor(
    t,
    width,
    init ||
      (() => {
        window.micRequests = 0;
        Object.defineProperty(navigator, "mediaDevices", {
          value: {
            getUserMedia: async () => {
              window.micRequests++;
              throw new DOMException("denied", "NotAllowedError");
            },
          },
        });
      }),
    true,
    "/",
  );
  p.setDefaultTimeout(20000);
  await bandReady(p, 5);
  return p;
}
const track = (i) => "#bandTracks > li:nth-child(" + i + ") ";
const placeFile = (p, i, file) =>
  bandFile(p, track(i) + "[data-action=file]", file);
const stepShown = (p, n) =>
  p.waitForSelector('#bandLesson[data-step="' + n + '"]:visible');
async function buttonsFit(p, width, height, all = false) {
  await p.setViewportSize({ width, height });
  const result = await p.evaluate(() => {
    const rows = [...document.querySelectorAll("#bandTracks>li")];
    const visible = rows
      .flatMap((row) => [
        ...row.querySelectorAll(
          ".takeActions button,.trackSettings,.bandStrip button,.bandName select",
        ),
      ])
      .map((b) => b.getBoundingClientRect())
      .filter((r) => r.width > 0);
    return {
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      offscreen: visible.filter((r) => r.right > innerWidth + 1 || r.left < -1)
        .length,
      overlap: visible.some((a, i) =>
        visible
          .slice(i + 1)
          .some(
            (b) =>
              a.right > b.left + 1 &&
              b.right > a.left + 1 &&
              a.top < b.bottom - 1 &&
              b.top < a.bottom - 1,
          ),
      ),
      bottom: rows.at(-1).getBoundingClientRect().bottom,
    };
  });
  assert.equal(result.overflow, false, String(width));
  assert.equal(result.offscreen, 0, String(width));
  assert.equal(result.overlap, false, String(width));
  if (all)
    assert.ok(
      result.bottom <= height + 1,
      JSON.stringify({ width, height, ...result }),
    );
}
test("workspace: visible five instruments, one-click sizes, solo tab, no automatic mic or sound", async (t) => {
  const p = await tracksPage(t);
  assert.equal(await p.getAttribute("#band", "aria-current"), "page");
  assert.ok(await p.isVisible("#bandLearn"));
  assert.ok(await p.isVisible("#bandTwelve"));
  assert.equal(await p.locator("#bandTracks .rowmic:visible").count(), 5);
  assert.equal(await p.locator("#bandTracks .rowfolder:visible").count(), 5);
  assert.equal(await p.inputValue(track(2) + "select"), "haegeum");
  for (const n of [8, 3, 5, 12]) {
    await p.getByRole("button", { name: n + "트랙", exact: true }).click();
    await bandReady(p, n);
    assert.equal(
      await p.getAttribute('[data-size="' + n + '"]', "aria-pressed"),
      "true",
    );
  }
  const chosen = await p
    .locator("#bandTracks .bandName select")
    .evaluateAll((els) => els.map((e) => e.value));
  assert.equal(new Set(chosen).size, 12);
  for (const [w, h] of [
    [1340, 860],
    [1024, 768],
    [945, 800],
    [768, 968],
    [390, 844],
    [320, 667],
  ])
    await buttonsFit(p, w, h, w >= 945);
  await p.click("#bandClose");
  assert.ok(await p.isVisible("#mic"));
  await p.click("#band");
  await bandReady(p, 12);
  assert.equal(await p.evaluate(() => window.micRequests), 0);
  assert.ok(await p.isHidden(".bandPlay"));
});
test("workspace: optional lesson uses the editor controls, preserves the chosen layout and works again", async (t) => {
  const p = await tracksPage(t);
  await p.click('[data-size="8"]');
  await bandReady(p, 8);
  await p.locator(track(3) + ".bandName select").selectOption("yanggeum");
  await bandReady(p, 8);
  const before = JSON.parse(await bandDownload(p));
  await p.click("#bandLearn");
  await stepShown(p, 1);
  await p.click("#lessonLeave");
  await bandReady(p, 8);
  assert.deepEqual(JSON.parse(await bandDownload(p)), before);
  await p.click("#bandLearn");
  await stepShown(p, 1);
  await bandReady(p, 5, true);
  await p.click(track(2) + ".listenOne");
  await stepShown(p, 2);
  assert.equal(await p.locator("#bandTracks .rowmic:enabled").count(), 0);
  await p.getByRole("button", { name: "02 해금에 첫 구절 넣기" }).click();
  await stepShown(p, 3);
  assert.match(
    await p.textContent(track(2) + ".bandBadge"),
    /개별 허밍바람길 첫 구절/,
  );
  await p.click('[data-size="12"]');
  await stepShown(p, 4);
  await bandReady(p, 12, true);
  assert.equal(
    await p.locator('#bandTracks li[data-source="auto"]').count(),
    10,
  );
  assert.equal(await p.locator("#bandTracks .bandChart").count(), 12);
  assert.match(await p.textContent(track(2) + ".bandBadge"), /바람길 첫 구절/);
  await p.click("#bandPlay");
  await stepShown(p, 5);
  await p.waitForFunction(
    () => +document.getElementById("bandSeek").value > 60,
  );
  await p.click("#lessonAgain");
  await stepShown(p, 1);
  for (const n of [2, 3, 4, 5]) {
    await p.click("#lessonDo");
    await stepShown(p, n);
  }
  await p.click("#lessonDo");
  await bandReady(p, 8);
  assert.equal(await p.evaluate(() => window.micRequests), 0);
  assert.deepEqual(JSON.parse(await bandDownload(p)), before);
  await p.click("#bandUndo");
  await bandReady(p, 8);
  assert.equal(await p.inputValue(track(3) + "select"), "daegeum");
});
test("workspace: start at row two, save and reopen before a lead, fill only empty tracks, undo, compare raw and instrument", async (t) => {
  const p = await tracksPage(t);
  await placeFile(p, 2, await bandInput(p, "ripple"));
  await bandReady(p, 5, true);
  const prior = JSON.parse(await bandDownload(p, "private"));
  assert.deepEqual(
    prior.layers.map((l) => l.role),
    ["empty", "take", "empty", "empty", "empty"],
  );
  assert.ok(prior.recordings[1]);
  await bandFile(p, "#bandLoad", documentFile("waiting.band.json", prior));
  await p.waitForFunction(
    () => document.querySelector("#bandState").textContent === "저장됨",
  );
  await bandReady(p, 5, true);
  await placeFile(p, 1, await bandInput(p, "wind"));
  await p.waitForSelector(track(1) + ".hearRaw");
  await bandReady(p, 5, true);
  const next = JSON.parse(await bandDownload(p, "private"));
  assert.deepEqual(next.layers[1], prior.layers[1]);
  assert.deepEqual(next.recordings[1], prior.recordings[1]);
  assert.equal(
    next.layers.filter((l) => !l.score && l.role !== "empty").length,
    3,
  );
  await p.click(track(2) + ".hearRaw");
  assert.equal(
    await p.getAttribute(track(2) + ".hearRaw", "aria-pressed"),
    "true",
  );
  await p.click(track(2) + ".listenOne");
  assert.equal(
    await p.getAttribute(track(2) + ".hearRaw", "aria-pressed"),
    "false",
  );
  assert.equal(
    await p.getAttribute(track(2) + ".listenOne", "aria-pressed"),
    "true",
  );
  await p.waitForFunction(() =>
    document
      .querySelector("#bandTracks li:nth-child(2).audition")
      ?.style.getPropertyValue("--clipAt"),
  );
  assert.equal(await p.inputValue("#bandSeek"), "0");
  const unchanged = JSON.parse(await bandDownload(p, "private"));
  assert.equal(await p.locator("#bandTracks .audition").count(), 0);
  assert.deepEqual(unchanged, next);
  await p.click("#bandSeparate");
  await p.waitForSelector('#bandSeparate[aria-pressed="true"]');
  await bandReady(p, 5, true);
  assert.equal(await p.locator("#bandTracks .bandChart").count(), 2);
  const without = JSON.parse(await bandDownload(p, "private"));
  assert.equal(without.accompany, false);
  assert.deepEqual(without.layers, next.layers);
  await p.click("#bandUndo");
  await bandReady(p, 5, true);
  assert.deepEqual(JSON.parse(await bandDownload(p, "private")), next);
  await p.click("#bandRedo");
  await bandReady(p, 5, true);
  await p.click("#bandAuto");
  await bandReady(p, 5, true);
  assert.deepEqual(JSON.parse(await bandDownload(p, "private")), next);
});
test("workspace: file mapping assigns, swaps, cancels and preserves existing takes", async (t) => {
  const p = await tracksPage(t);
  await p.click("#bandSeparate");
  await p.waitForSelector('#bandSeparate[aria-pressed="true"]');
  const takes = [await bandInput(p, "wind"), await bandInput(p, "spring")];
  await bandFile(p, "#bandFile", takes);
  await p.click("#mapCancel");
  assert.equal(await p.locator("#bandTracks .bandChart").count(), 0);
  await bandFile(p, "#bandFile", takes);
  await p.waitForSelector("#mapRows li");
  assert.equal(await p.getAttribute("#mapExisting", "aria-pressed"), "true");
  const dest = p.locator("#mapRows li:first-child select").first();
  await dest.selectOption("1");
  assert.equal(
    await p.locator("#mapRows li:nth-child(2) select").first().inputValue(),
    "0",
  );
  await p
    .locator("#mapRows li:first-child select")
    .last()
    .selectOption("ajaeng");
  await p.click("#mapApply");
  await bandReady(p, 5, true);
  const data = JSON.parse(await bandDownload(p, "private"));
  assert.equal(data.layers[0].score.title, "spring");
  assert.equal(data.layers[1].score.title, "wind");
  assert.equal(data.layers[1].patch, "ajaeng");
  assert.equal(data.layers[2].role, "empty");
  assert.equal(data.accompany, false);
  await bandFile(p, "#bandImport", takes);
  await p.waitForSelector("#mapRows li");
  assert.ok(await p.isHidden("#mapTabs"));
  assert.deepEqual(
    await p
      .locator("#mapRows li:first-child select:first-of-type option")
      .evaluateAll((els) => els.map((e) => e.value)),
    ["2", "3", "4"],
  );
  await p.click("#mapApply");
  await p.waitForSelector(track(4) + ".hearRaw");
  await bandReady(p, 5, true);
  const after = JSON.parse(await bandDownload(p, "private"));
  assert.deepEqual(after.layers.slice(0, 2), data.layers.slice(0, 2));
  assert.deepEqual(after.recordings.slice(0, 2), data.recordings.slice(0, 2));
});
test("workspace: choose exact instruments first and record directly in a non-lead slot", async (t) => {
  const p = await tracksPage(t, 1180, virtualMic);
  await p.click("#bandLineup");
  await p.click("#bandPicked button:first-child");
  await p.check('#bandChoices input[value="janggu"]');
  assert.ok(await p.isDisabled("#bandPickAdd"));
  await p.uncheck('#bandChoices input[value="janggu"]');
  const keys = ["daegeum", "gayageum", "piri", "janggu", "danso", "geomungo"];
  for (const key of keys)
    await p.check('#bandChoices input[value="' + key + '"]');
  await p.click("#bandPickAdd");
  await bandReady(p, keys.length);
  await p
    .getByRole("button", { name: "03 향피리 허밍 녹음", exact: true })
    .click();
  assert.match(await p.textContent("#recordTitle"), /03 향피리/);
  assert.equal(await p.isVisible("#liveRow"), false);
  assert.equal(await p.isVisible("#recordAlongLabel"), false);
  await p.waitForSelector("#start:enabled");
  await p.click("#start");
  await p.waitForTimeout(860);
  await p.getByRole("button", { name: "이 줄에 넣기" }).click();
  await bandReady(p, 6, true);
  const before = JSON.parse(await bandDownload(p, "private"));
  assert.deepEqual(
    before.layers.map((l) => l.patch),
    keys,
  );
  assert.deepEqual(
    before.layers.map((l) => l.role),
    ["empty", "empty", "take", "empty", "empty", "empty"],
  );
  assert.equal(before.layers[2].score.instrument, "piri");
  assert.equal(before.recordings.filter(Boolean).length, 1);
  assert.ok(
    await p.evaluate(() =>
      window.fake.tracks.every((t) => t.readyState === "ended"),
    ),
  );
  await p.click(track(3) + ".trackSettings");
  await p.click("#bandMain");
  await p.waitForFunction(
    () => document.querySelector("#bandTracks select").value === "piri",
  );
  await bandReady(p, 6, true);
  const after = JSON.parse(await bandDownload(p, "private"));
  assert.equal(after.layers[0].patch, "piri");
  assert.equal(after.layers[0].role, "lead");
  assert.deepEqual(after.recordings[0], before.recordings[2]);
  assert.equal(after.recordings[2], null);
  assert.equal(after.layers[2].patch, "daegeum");
});
test("workspace: 12-track example, preserve all other tracks when swapping a file, reset and restore", async (t) => {
  const p = await tracksPage(t);
  await p.click('[data-size="3"]');
  await bandReady(p, 3);
  await p.getByRole("button", { name: "12트랙 예시 듣기" }).click();
  await bandReady(p, 12, true);
  await p.waitForFunction(
    () => +document.getElementById("bandSeek").value > 60,
  );
  const initial = JSON.parse(await bandDownload(p));
  assert.ok(initial.blend);
  assert.ok(initial.layers.some((p) => p.pan < 0));
  assert.ok(initial.layers.some((p) => p.pan > 0));
  assert.ok(new Set(initial.layers.slice(1).map((p) => p.gain)).size > 4);
  assert.ok(
    initial.layers.find((p) => p.patch === "janggu").gain >
      initial.layers.find((p) => p.patch === "kkwaenggwari").gain,
  );
  assert.equal(new Set(initial.layers.map((l) => l.patch)).size, 12);
  assert.equal(initial.layers.filter((l) => !!l.score).length, 1);
  assert.equal(await p.locator("#bandTracks .bandChart canvas").count(), 12);
  assert.ok(await p.isHidden("#bandLesson"));
  for (const [w, h] of [
    [1340, 860],
    [1024, 768],
    [945, 800],
    [721, 745],
    [390, 844],
    [320, 760],
  ])
    await buttonsFit(p, w, h, w >= 945);
  await p.setViewportSize({ width: 1340, height: 860 });
  await placeFile(p, 12, await bandInput(p, "spring"));
  await p.waitForSelector(track(12) + ".hearRaw");
  await bandReady(p, 12, true);
  const next = JSON.parse(await bandDownload(p));
  assert.deepEqual(next.layers.slice(0, 11), initial.layers.slice(0, 11));
  assert.equal(next.layers[11].role, "take");
  assert.equal(next.layers[11].patch, initial.layers[11].patch);
  assert.ok(await p.isDisabled('[data-size="8"]'));
  await p.click(track(12) + ".trackSettings");
  await p.click("#bandErase");
  await p.waitForSelector(track(12) + ".dropSpace");
  assert.equal(JSON.parse(await bandDownload(p)).layers[11].role, "empty");
  await p.click("#bandUndo");
  await bandReady(p, 12, true);
  assert.deepEqual(JSON.parse(await bandDownload(p)), next);
  await p.click("#bandRelink");
  await p.waitForSelector(track(12) + ".bandChart");
  await bandReady(p, 12, true);
  const linked = JSON.parse(await bandDownload(p));
  assert.equal(linked.layers[11].role, "beat");
  assert.equal(linked.layers[11].score, null);
  await p.click("#bandClear");
  await bandReady(p, 3);
  assert.equal(await p.locator("#bandTracks .bandChart").count(), 0);
});
test("workspace: mic denial, cancelled recording and a broken file leave every instrument intact", async (t) => {
  const p = await tracksPage(t);
  await p.click("#bandTwelve");
  await bandReady(p, 12, true);
  const baseline = JSON.parse(await bandDownload(p));
  await p.click(track(8) + ".rowmic");
  await p.waitForFunction(() =>
    document.getElementById("micTip").textContent.includes("마이크 권한"),
  );
  assert.match(await p.textContent("#recordTitle"), /08 좌고/);
  assert.ok(await p.isDisabled("#start"));
  await p.keyboard.press("Escape");
  await placeFile(p, 8, {
    name: "bad.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from("not sound"),
  });
  await p.waitForSelector("#bandNotice.problem:visible");
  assert.deepEqual(JSON.parse(await bandDownload(p)), baseline);
  assert.equal(await p.evaluate(() => window.micRequests), 1);
});
test("workspace: editing during practice keeps user input after exiting the lesson", async (t) => {
  const p = await tracksPage(t, 390);
  await p.click("#bandLearn");
  await bandReady(p, 5, true);
  await placeFile(p, 3, await bandInput(p, "spring"));
  await p.waitForSelector(track(3) + ".hearRaw");
  assert.ok(await p.isHidden("#bandLesson"));
  assert.equal(await p.textContent("#bandState"), "미저장");
  const newState = JSON.parse(await bandDownload(p, "private"));
  assert.equal(newState.layers[2].score.title, "spring");
  assert.equal(newState.recordings.filter(Boolean).length, 2);
  await p.click("#bandClose");
  await p.click("#band");
  await bandReady(p, 5, true);
  assert.deepEqual(JSON.parse(await bandDownload(p, "private")), newState);
});

async function dropExamples(p, index, keys) {
  const target = index === null ? "#bandWelcome" : track(index) + ".bandName";
  await p.locator(target).evaluate(async (el, keys) => {
    const transfer = new DataTransfer();
    for (const key of keys) {
      const r = await fetch("/api/hum/example/" + key);
      if (!r.ok) throw Error("Unable to load bundled recording");
      transfer.items.add(
        new File([await r.blob()], key + ".wav", { type: "audio/wav" }),
      );
    }
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    el.dispatchEvent(event);
  }, keys);
}

test("workspace: drag a batch onto one row, switch assignment tabs, then drop a single file", async (t) => {
  const p = await tracksPage(t);
  await dropExamples(p, 4, ["wind", "spring"]);
  await p.waitForSelector("#mapRows li");
  assert.equal(await p.getAttribute("#mapExisting", "aria-pressed"), "true");
  await p.locator("#mapRows li:nth-child(2) select").first().selectOption("3");
  await p
    .locator("#mapRows li:nth-child(2) select")
    .last()
    .selectOption("piri");
  await p.click("#mapSuggested");
  await p.click("#mapExisting");
  assert.equal(
    await p.locator("#mapRows li:nth-child(2) select").first().inputValue(),
    "3",
  );
  assert.equal(
    await p.locator("#mapRows li:nth-child(2) select").last().inputValue(),
    "piri",
  );
  await p.click("#mapApply");
  await bandReady(p, 5, true);
  const first = JSON.parse(await bandDownload(p, "private"));
  assert.equal(first.layers[3].score.title, "spring");
  assert.equal(first.layers[3].score.instrument, "piri");
  assert.equal(first.layers[3].patch, "piri");
  assert.equal(first.recordings.filter(Boolean).length, 2);
  await dropExamples(p, 2, ["ripple"]);
  await p.waitForSelector(track(2) + ".hearRaw");
  await bandReady(p, 5, true);
  const after = JSON.parse(await bandDownload(p, "private"));
  assert.equal(after.layers[1].score.title, "ripple");
  assert.equal(after.layers[1].score.instrument, "haegeum");
  for (const i of [0, 2, 3, 4]) {
    assert.deepEqual(after.layers[i], first.layers[i]);
    assert.equal(after.recordings[i], first.recordings[i]);
  }
});

test("workspace: microphone denial offers a file for the exact same instrument", async (t) => {
  const p = await tracksPage(t, 375);
  await p.click(track(4) + ".rowmic");
  await bandFile(p, "#recordFile", await bandInput(p, "spring"));
  await bandReady(p, 5, true);
  assert.ok(await p.isHidden("#record"));
  assert.equal(await p.locator("#bandTracks .hearRaw").count(), 1);
  assert.ok(await p.isVisible(track(4) + ".hearRaw"));
  assert.equal(await p.evaluate(() => window.micRequests), 1);
  const project = JSON.parse(await bandDownload(p));
  assert.equal(project.layers[3].score.instrument, "geomungo");
  assert.equal(project.layers[0].role, "empty");
});

test("workspace: keep only the instruments from a demo and undo back to the previous setup", async (t) => {
  const p = await tracksPage(t, 945);
  await p.click('[data-size="3"]');
  await bandReady(p, 3);
  await p.click("#bandTwelve");
  await bandReady(p, 12, true);
  const demo = JSON.parse(await bandDownload(p));
  await p.click("#bandUse");
  await p.waitForSelector("#bandWelcome:visible");
  await bandReady(p, 12);
  assert.ok(await p.isHidden(".bandPlay"));
  assert.equal(await p.locator("#bandTracks .hearRaw").count(), 0);
  const blank = JSON.parse(await bandDownload(p));
  assert.ok(
    blank.layers.every((row) => row.role === "empty" && row.score === null),
  );
  assert.deepEqual(
    blank.layers.map((row) => row.patch),
    demo.layers.map((row) => row.patch),
  );
  await p.click("#bandUndo");
  await bandReady(p, 3);
  await p.click("#bandLearn");
  await stepShown(p, 1);
  for (const n of [2, 3, 4, 5]) {
    await p.click("#lessonDo");
    await stepShown(p, n);
  }
  await p.click("#lessonUse");
  await p.waitForSelector("#bandWelcome:visible");
  await bandReady(p, 12);
  assert.deepEqual(JSON.parse(await bandDownload(p)), blank);
  assert.equal(await p.evaluate(() => window.micRequests), 0);
});

test("workspace: search and keep multiple seats with the same instrument", async (t) => {
  const p = await tracksPage(t);
  await p.locator(track(3) + ".bandName select").selectOption("haegeum");
  await bandReady(p, 5);
  await p.click("#bandLineup");
  await p.fill("#bandSearch", "해 금");
  assert.equal(await p.locator("#bandChoices label:visible").count(), 1);
  await p.fill("#bandSearch", "이름없음");
  assert.ok(await p.isVisible("#noInstruments"));
  await p.fill("#bandSearch", "janggu");
  assert.equal(
    await p.locator("#bandChoices label:visible input").inputValue(),
    "janggu",
  );
  await p.click("#bandPickAdd");
  await bandReady(p, 5);
  for (const i of [2, 3])
    assert.equal(await p.inputValue(track(i) + ".bandName select"), "haegeum");
});

test("workspace: recover the board after the first instrument lookup fails", async (t) => {
  const p = await pageFor(t);
  await p.route(
    "**/api/hum/band/info",
    (route) => route.fulfill({ status: 503, json: { error: "busy" } }),
    { times: 1 },
  );
  await p.click("#band");
  await p.waitForSelector("#bandRetry:visible");
  await p.click("#bandRetry");
  await bandReady(p, 5);
  assert.equal(await p.locator("#bandTracks .rowmic:visible").count(), 5);
  assert.ok(await p.isHidden("#bandRetry"));
});

test("workspace: twelve separate file inputs, swap endpoints, then replace only one recording", async (t) => {
  const p = await tracksPage(t);
  await p.click("[data-size='12']");
  await bandReady(p, 12);
  await p.click("#bandSeparate");
  await p.waitForSelector('#bandSeparate[aria-pressed="true"]');
  // The local render queue is bounded. Fetch examples in the same order
  // as a user would, then submit the whole batch through a single chooser.
  const clips = [];
  for (const key of ["ripple", "spring", "wind"])
    clips.push(await bandInput(p, key));
  const files = Array.from({ length: 12 }, (_, i) => ({
    ...clips[i % clips.length],
    name: "연습 " + (i + 1) + ".wav",
  }));
  await bandFile(p, "#bandFile", files);
  await p.waitForSelector("#mapRows li:nth-child(12)");
  await p.locator("#mapRows li:first-child select").first().selectOption("11");
  await p.click("#mapApply");
  await p.waitForSelector(track(12) + ".hearRaw");
  await bandReady(p, 12, true);
  assert.equal(await p.locator("#bandTracks .listenOne:enabled").count(), 12);
  assert.equal(await p.locator("#bandTracks .hearRaw").count(), 12);
  assert.ok(await p.isDisabled("#bandImport"));
  const prior = JSON.parse(await bandDownload(p, "private"));
  assert.equal(prior.recordings.filter(Boolean).length, 12);
  assert.equal(prior.layers[0].score.title, "연습 12");
  assert.equal(prior.layers[11].score.title, "연습 1");
  assert.ok(prior.layers.slice(1).every((item) => item.role === "take"));
  await placeFile(p, 8, clips[0]);
  await p.waitForFunction(
    () =>
      document.querySelector("#bandTracks li:nth-child(8) .bandBadge span")
        ?.textContent === "ripple",
  );
  await bandReady(p, 12, true);
  const after = JSON.parse(await bandDownload(p, "private"));
  for (let i = 0; i < 12; i++) {
    if (i === 7) {
      assert.notEqual(after.recordings[i], prior.recordings[i]);
      assert.equal(after.layers[i].score.title, "ripple");
    } else {
      assert.deepEqual(after.layers[i], prior.layers[i]);
      assert.equal(after.recordings[i], prior.recordings[i]);
    }
  }
});

test("workspace: a full lineup can replace selected backing after confirmation without replacing original recordings", async (t) => {
  const p = await tracksPage(t);
  await p.click("#bandTwelve");
  await bandReady(p, 12, true);
  const before = JSON.parse(await bandDownload(p, "private"));
  const files = [await bandInput(p, "ripple"), await bandInput(p, "spring")];
  assert.equal(await p.textContent("#bandImport"), "반주에 파일 넣기");
  await bandFile(p, "#bandImport", [files[0]]);
  await p.click("#mapCancel");
  await bandReady(p, 12, true);
  assert.deepEqual(JSON.parse(await bandDownload(p, "private")), before);
  await bandFile(p, "#bandImport", files);
  const select = p.locator("#mapRows li:first-child select").first();
  await p.waitForSelector("#mapApply:visible");
  assert.equal(await select.locator("option[value='0']").count(), 0);
  await select.selectOption("11");
  await p.click("#mapApply");
  await p.waitForSelector(track(12) + ".hearRaw");
  await bandReady(p, 12, true);
  const next = JSON.parse(await bandDownload(p, "private"));
  for (let i = 0; i < 12; i++) {
    if (i !== 11 && i !== 2) assert.deepEqual(next.layers[i], before.layers[i]);
  }
  assert.equal(next.layers[11].score.title, "ripple");
  assert.equal(next.layers[2].score.title, "spring");
  assert.equal(next.recordings[0], before.recordings[0]);
  await p.click("#bandUndo");
  await bandReady(p, 12, true);
  assert.deepEqual(JSON.parse(await bandDownload(p, "private")), before);
});

test("workspace: returning from the solo tab keeps a saved blank lineup until explicit transfer", async (t) => {
  const p = await tracksPage(t);
  await p.click('[data-size="8"]');
  await bandReady(p, 8);
  await p.locator(track(1) + ".bandName select").selectOption("piri");
  await bandReady(p, 8);
  await bandDownload(p);
  await p.click("#bandNotice .confirm-save");
  await p.click("#bandClose");
  await example(p, "spring");
  await p.click("#band");
  await bandReady(p, 8);
  assert.equal(await p.locator("#bandTracks .bandChart").count(), 0);
  await p.click("#bandBring");
  await bandReady(p, 8, true);
  const after = JSON.parse(await bandDownload(p));
  assert.equal(after.layers[0].patch, "piri");
  assert.equal(after.layers[0].score.title, "봄마중");
  assert.ok(after.layers.every((layer) => layer.role !== "empty"));
  await p.click("#bandUndo");
  await p.waitForSelector("#bandBring:visible");
  assert.equal(await p.locator("#bandTracks .bandChart").count(), 0);
});

test("workspace: a single raw hum and the five-track listen button use the same mix", async (t) => {
  const p = await tracksPage(t);
  const requests = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/band/play")) requests.push(r.postDataJSON());
  });
  await p.getByRole("button", { name: "5트랙 자동 합주 듣기" }).click();
  await bandReady(p, 5, true);
  await p.waitForFunction(
    () => +document.getElementById("bandSeek").value > 90,
  );
  const start = +(await p.inputValue("#bandSeek"));
  for (const mode of ["hum", "blend", "music"]) {
    const button = p.locator('[data-hear="' + mode + '"]');
    await button.click();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    assert.equal(
      await p.locator('#bandReference [aria-pressed="true"]').count(),
      1,
    );
    assert.equal(await p.getAttribute("#bandPlay", "title"), "일시정지");
    assert.ok(+(await p.inputValue("#bandSeek")) >= start);
  }
  assert.equal(requests.length, 1);
  assert.equal(await p.textContent("#bandState"), "예시");
  const demo = requests[0].band;
  assert.equal(demo.layers[0].score.rhythm, "gutgeori");
  assert.equal(demo.layers.filter((r) => r.score).length, 1);
  assert.equal(demo.blend, true);
  await p.click("#bandClear");
  await bandReady(p, 5);
  await placeFile(p, 1, {
    ...(await bandInput(p, "wind")),
    name: "바람길.wav",
  });
  await bandReady(p, 5, true);
  assert.deepEqual(requests.at(-1).band, demo);
  assert.equal(await p.evaluate(() => window.micRequests), 0);
});

test("workspace: queued playback can be stopped and correction preserves edited faders and the playhead", async (t) => {
  const p = await tracksPage(t);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await p.route(
    "**/api/hum/band/play",
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  await p.click("#bandFive");
  await p.waitForSelector('#bandPlay[title="재생 취소"]');
  try {
    await p.click("#bandPlay");
  } finally {
    release();
  }
  await bandReady(p, 5, true);
  assert.equal(await p.inputValue("#bandSeek"), "0");
  assert.equal(await p.getAttribute("#bandPlay", "title"), "재생");
  const row = p.locator(track(2) + ".bandStrip input");
  const old = await row.inputValue();
  await row.press("ArrowLeft");
  const manual = await row.inputValue();
  assert.notEqual(manual, old);
  await p.locator("#bandSeek").press("End");
  await p.locator("#bandSeek").press("ArrowLeft");
  const at = await p.inputValue("#bandSeek");
  await p.click("#bandBlend");
  await p.waitForSelector('#bandBlend[aria-pressed="false"]');
  await bandReady(p, 5, true);
  assert.equal(await p.inputValue("#bandSeek"), at);
  assert.equal(await row.inputValue(), manual);
  assert.equal(await p.inputValue(track(3) + ".bandStrip input"), "55");
  await p.click("#bandBlend");
  await p.waitForSelector('#bandBlend[aria-pressed="true"]');
  await bandReady(p, 5, true);
  assert.equal(await row.inputValue(), manual);
  const project = JSON.parse(await bandDownload(p));
  assert.equal(project.layers[1].auto_mix, false);
  assert.equal(project.layers[2].auto_mix, true);
  assert.equal(project.layers[1].gain, +manual);
  await p.click("#bandBalance");
  await p.waitForFunction(
    ([sel, was]) => document.querySelector(sel).value === was,
    [track(2) + ".bandStrip input", old],
  );
  await bandReady(p, 5, true);
  await p.click("#bandUndo");
  await bandReady(p, 5, true);
  assert.equal(await row.inputValue(), manual);
});

test("workspace: an invalid concert file never changes the original mix or leaks a recording", async (t) => {
  const p = await tracksPage(t);
  await p.click("#bandFive");
  await bandReady(p, 5, true);
  const posts = [];
  p.on("request", (r) => {
    if (r.method() === "POST") posts.push(r.url());
  });
  await p.click("#bandConcert");
  assert.equal(await p.getAttribute("#bandPlay", "title"), "재생");
  await bandFile(p, "#concertPick", {
    name: "wrong.zip",
    mimeType: "application/zip",
    buffer: Buffer.alloc(70),
  });
  await p.waitForSelector("#concertStatus.warning");
  assert.match(await p.textContent("#concertStatus"), /ZIP/);
  assert.ok(await p.isHidden("#concertReady"));
  await p.keyboard.press("Escape");
  await p.waitForSelector("#concert", { state: "hidden" });
  assert.equal(await p.getAttribute("#concertPlayer", "src"), null);
  assert.equal(await p.textContent("#bandState"), "예시");
  assert.equal(await p.evaluate(() => window.micRequests), 0);
  assert.deepEqual(posts, []);
});

test("workspace: a distribution can include the local studio example, without sending the archive back", async (t) => {
  const p = await tracksPage(t);
  const info = await (await p.request.get(root + "/api/hum/band/info")).json();
  await p.click("#bandTwelve");
  await bandReady(p, 12, true);
  await p.click("#bandConcert");
  assert.equal(await p.isVisible("#concertExample"), info.studioExample);
  if (!info.studioExample) {
    const missing = await p.request.get(root + "/api/hum/band/studio-example");
    assert.equal(missing.status(), 404);
    await p.click("#concertClose");
    return;
  }
  p.setDefaultTimeout(50000);
  const posts = [];
  p.on("request", (r) => {
    if (r.method() === "POST")
      posts.push([r.url().split("/").pop(), Object.keys(r.postDataJSON())]);
  });
  // Force the first local media URL to fail. The retry must neither
  // request another render nor replace the WAV that will be downloaded.
  await p.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    window.attempts = 0;
    URL.createObjectURL = (blob) => {
      if (blob.type === "audio/wav" && !window.attempts++)
        return create(new Blob(["invalid"], { type: blob.type }));
      return create(blob);
    };
  });
  await p.click("#concertExample");
  await p.waitForSelector("#concertReady:visible");
  const player = p.locator("#concertPlayer");
  await p.waitForFunction(
    () => document.querySelector("#concertPlayer").duration > 0,
  );
  assert.equal(await p.evaluate(() => window.attempts), 2);
  await player.evaluate((a) => a.pause());
  await player.press("Space");
  await p.waitForFunction(() => {
    const a = document.querySelector("#concertPlayer");
    return !a.paused && a.currentTime > 0.1;
  });
  await player.press("Space");
  assert.ok(await player.evaluate((a) => a.paused));
  assert.match(await p.textContent("#concertParts"), /현악/);
  const url = await player.getAttribute("src");
  assert.match(url, /^blob:/);
  await bandFile(p, "#concertPick", {
    name: "wrong.zip",
    mimeType: "application/zip",
    buffer: Buffer.alloc(112),
  });
  await p.waitForSelector("#concertStatus.warning");
  assert.equal(await player.getAttribute("src"), url);
  assert.ok(await p.isEnabled("#concertSave"));
  await p.locator("#concertLevel").press("ArrowLeft");
  await p.waitForFunction(
    (prev) => document.querySelector("#concertPlayer").src !== prev,
    url,
  );
  const saving = p.waitForEvent("download");
  await p.click("#concertSave");
  const data = await readFile(await (await saving).path());
  assert.equal(data.toString("ascii", 0, 4), "RIFF");
  assert.equal(data.readUInt32LE(4) + 8, data.length);
  assert.equal(data.readUInt16LE(34), 24);
  for (const credit of ["국립국악원", "Versilian Studios"])
    assert.ok(data.includes(Buffer.from(credit)));
  // A stalled player can deliver neither metadata nor an error. Ignore the
  // next two source assignments, then let the user retry the very same WAV.
  await player.evaluate((audio) => {
    const create = URL.createObjectURL.bind(URL);
    const clips = (window.previewClips = []);
    URL.createObjectURL = (blob) => {
      if (blob.type === "audio/wav") clips.push(blob);
      return create(blob);
    };
    Object.defineProperty(audio, "src", {
      configurable: true,
      set() {
        if (clips.length === 2) delete this.src;
      },
    });
  });
  await p.locator("#concertLevel").press("ArrowLeft");
  await player.focus();
  const retry = p.locator("#concertRetry");
  await retry.waitFor({ state: "visible", timeout: 15000 });
  assert.ok(
    await retry.evaluate((button) => button === document.activeElement),
  );
  assert.ok(await p.isEnabled("#concertSave"));
  await retry.press("Enter");
  await p.waitForFunction(() => {
    const a = document.querySelector("#concertPlayer");
    return !a.paused && a.currentTime > 0.1;
  });
  assert.ok(await retry.isHidden());
  assert.ok(await player.evaluate((audio) => audio === document.activeElement));
  assert.ok(
    await p.evaluate(
      () =>
        window.previewClips.length === 3 &&
        window.previewClips.every((b) => b === window.previewClips[0]),
    ),
  );
  assert.deepEqual(posts, [["wav", ["band"]]]);
  await p.click("#concertClose");
  assert.equal(await player.getAttribute("src"), null);
  assert.equal(await p.evaluate(() => window.micRequests), 0);
});

test("workspace: UI stages lead choice, cancels without changes, then starts with the chosen instrument", async (t) => {
  const p = await tracksPage(t);
  const patches = () =>
    p
      .locator("#bandTracks .bandName select")
      .evaluateAll((rows) => rows.map((s) => s.value));
  const original = await patches();
  assert.deepEqual(original, [
    "gayageum",
    "haegeum",
    "daegeum",
    "geomungo",
    "janggu",
  ]);
  assert.equal(await p.locator(".bandRegister i").count(), 4);
  assert.equal(await p.locator("#bandTracks .dropSpace").count(), 0);
  await p.click("#bandLineup");
  assert.equal(await p.locator("#bandFirst option").count(), 4);
  await p.selectOption("#bandFirst", "1");
  assert.match(await p.textContent("#bandPicked .first"), /01 해금/);
  await p.click("#bandPickClose");
  assert.deepEqual(await patches(), original);
  await p.click("#bandLineup");
  await p.selectOption("#bandFirst", "1");
  await p.click("#bandPickAdd");
  await p.waitForFunction(() =>
    document.getElementById("bandIntro").textContent.includes("해금"),
  );
  assert.deepEqual(await patches(), [
    "haegeum",
    "gayageum",
    ...original.slice(2),
  ]);
  await bandFile(p, "#bandStartFile", await bandInput(p, "wind"));
  await bandReady(p, 5, true);
  assert.equal(await p.inputValue(track(1) + "select"), "haegeum");
  assert.equal(await p.locator('#bandTracks [data-source="auto"]').count(), 4);
  assert.equal(await p.evaluate(() => window.micRequests), 0);
  assert.ok(await p.isHidden("#bandWelcome"));
  assert.ok(await p.isHidden("#bandFile"));
  assert.equal(await p.inputValue("#bandFormat"), "pack");
  assert.ok(!(await p.isChecked("#bandInclude")));
  await p.check("#bandInclude");
  await p.click(track(3) + ".trackSettings");
  await p.selectOption("#bandFormat", "stem");
  assert.match(await p.textContent("#bandStemOption"), /03 산조대금 WAV/);
  assert.ok(await p.isHidden("#bandIncludeRow"));
  await p.selectOption("#bandFormat", "wav");
  assert.ok(!(await p.isChecked("#bandInclude")));
});

test("workspace: UI record, keyboard focus and file drop share the individual destination", async (t) => {
  const p = await tracksPage(t, 375);
  await p.click("#bandSeparate");
  await p.waitForSelector("#bandSeparate[aria-pressed=true]");
  await p.locator(track(3) + ".trackSettings").press("Enter");
  await p.waitForSelector("#bandDetail:focus");
  await p.keyboard.press("Escape");
  assert.ok(await p.isVisible(track(3) + ".trackSettings:focus"));
  assert.match(await p.textContent("#bandIntro"), /3번 산조대금/);
  await p.click("#bandStartMic");
  await p.waitForSelector("#recordFile:visible");
  assert.match(await p.textContent("#recordTitle"), /03 산조대금/);
  await p.keyboard.press("Escape");
  await p.waitForSelector("#record", { state: "hidden" });
  await dropExamples(p, null, ["spring"]);
  await bandReady(p, 5, true);
  assert.equal(await p.evaluate(() => window.micRequests), 1);
  assert.ok(await p.isVisible(track(3) + ".hearRaw"));
  assert.ok(await p.isHidden("#bandReference"));
  assert.equal(await p.locator(".bandChart").count(), 1);
  await p.click("#bandTools");
  assert.ok(await p.isVisible("#bandSeparate"));
  assert.equal(await p.getAttribute("#bandSeparate", "aria-pressed"), "true");
  assert.equal(JSON.parse(await bandDownload(p)).layers[0].role, "empty");
});

test("workspace: UI listens on one clock and shows twelve rows on a phone without changing the project", async (t) => {
  const p = await tracksPage(t, 390);
  await p.setViewportSize({ width: 390, height: 844 });
  let renders = 0;
  p.on("request", (r) => {
    if (r.url().endsWith("/band/play")) renders++;
  });
  await p.click("#bandTwelve");
  await bandReady(p, 12, true);
  await p.waitForSelector("#bandTracks > li.sounding");
  const lastRow = (n) =>
    p
      .locator(track(n).trim())
      .evaluate((e) => e.getBoundingClientRect().bottom);
  assert.ok((await lastRow(4)) <= 844);
  assert.ok(
    await p.locator("#bandWave").evaluate((el) => {
      const rgba = el
        .getContext("2d")
        .getImageData(0, 0, el.width, el.height).data;
      return rgba.some((v, i) => i % 4 === 3 && i < rgba.length / 3 && v > 0);
    }),
  );
  const start = +(await p.inputValue("#bandSeek"));
  await p.click("#bandOverview");
  await p.waitForSelector("#bandBoard.overview");
  assert.ok((await lastRow(12)) <= 844);
  assert.equal(await p.locator(".listenOne:visible").count(), 12);
  assert.equal(await p.locator(".rowmic:visible").count(), 0);
  assert.equal(await p.getAttribute("#bandPlay", "title"), "일시정지");
  assert.ok(+(await p.inputValue("#bandSeek")) >= start);
  await p.click('[data-hear="hum"]');
  assert.equal(await p.locator(".sounding").count(), 0);
  await p.click('[data-hear="music"]');
  await p.waitForSelector(".sounding");
  await p.click("#bandPlay");
  assert.equal(await p.locator(".sounding").count(), 0);
  const position = await p.inputValue("#bandSeek");
  for (const width of [320, 390, 720, 721, 940, 945, 1280])
    await buttonsFit(p, width, 844);
  for (const [width, height] of [
    [320, 568],
    [844, 390],
  ])
    await buttonsFit(p, width, height, true);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.keyboard.press("Escape");
  assert.ok(await p.isVisible("#bandMixer"));
  assert.equal(await p.inputValue("#bandSeek"), position);
  assert.equal(await p.textContent("#bandState"), "예시");
  await p.click("#bandMixer");
  assert.equal(await p.locator(".bandStrip input:visible").count(), 12);
  await p.click(track(2) + '[data-key="solo"]');
  assert.ok(await p.isVisible(track(1).trim() + ".silent"));
  await p.click("#bandOverview");
  assert.ok(await p.isVisible("#bandMixReset"));
  await p.click("#bandMixReset");
  assert.equal(await p.locator(".bandSwitch[aria-pressed=true]").count(), 0);
  await p.click(track(2) + ".overviewName");
  assert.ok(await p.isVisible("#bandDetail"));
  assert.match(await p.textContent("#bandSelected"), /02 해금/);
  assert.equal(renders, 1);
});

test("workspace: UI keyboard editing restores the instrument field and supports fine seeking", async (t) => {
  const p = await tracksPage(t);
  await p.keyboard.press("Tab");
  assert.ok(await p.isVisible("#bandStartMic:focus"));
  await p.keyboard.press("Tab");
  assert.ok(await p.isVisible("#bandStartFile:focus"));
  assert.equal(await p.evaluate(() => window.micRequests), 0);
  const instrument = p.locator(track(3) + ".bandName select");
  await instrument.focus();
  await instrument.selectOption("yanggeum");
  await p.waitForFunction(
    () =>
      document.querySelector(
        "#bandTracks > li:nth-child(3).chosen .bandName select:focus",
      )?.value === "yanggeum",
  );
  await p.locator("#bandFive").press("Enter");
  await bandReady(p, 5, true);
  await p.waitForSelector("#bandPlay:focus");
  await p.waitForSelector(".sounding");
  await p.keyboard.press("Enter");
  await p.locator("#bandOverview").press("Enter");
  assert.ok(await p.isVisible("#bandBoard.overview"));
  await p.locator(track(1) + ".bandChart").press("Enter");
  await p.waitForSelector("#bandSeek:focus");
  await p.keyboard.press("Space");
  await p.waitForSelector('#bandPlay[aria-label="일시정지"]');
  await p.keyboard.press("Space");
  await p.waitForSelector('#bandPlay[aria-label="합주 재생"]');
  await p.keyboard.press("Home");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Shift+ArrowLeft");
  assert.equal(await p.inputValue("#bandSeek"), "900");
  assert.equal(await p.getAttribute("#bandSeek", "aria-valuetext"), "0:00.9");
  await p.keyboard.press("Escape");
  assert.ok(await p.isVisible("#bandOverview:focus"));
  assert.ok(await p.isHidden("#bandBoard.overview"));
  assert.equal(await p.inputValue("#bandSeek"), "900");
  await p.locator("#bandClear").press("Enter");
  assert.equal(await instrument.inputValue(), "yanggeum");
  assert.equal(await p.evaluate(() => window.micRequests), 0);
});

test("workspace: UI saves the focused title and current mix locally even when the render slots are busy", async (t) => {
  const p = await tracksPage(t);
  await p.click("#bandFive");
  await bandReady(p, 5, true);
  await p.click("#bandPlay");
  const attempts = [];
  // A save must not race a previous preview for a worker, or duplicate a
  // download on a retry. Keep the ordinary file free of all recordings.
  await p.route("**/api/hum/band/**", (route) => {
    attempts.push(route.request().url());
    return route.fulfill({ status: 429, json: { error: "occupied" } });
  });
  await p.click(track(2) + '[data-key="mute"]');
  await p.locator(track(3) + ".bandStrip input").press("End");
  await p.fill("#bandTitle", "  새로운 합주  ");
  const [file] = await Promise.all([
    p.waitForEvent("download", { timeout: 6000 }),
    p.keyboard.press("Control+s"),
  ]);
  assert.deepEqual(attempts, []);
  // WebKit normalizes spaces to underscores in the suggested filename.
  assert.match(file.suggestedFilename(), /^새로운[ _]합주\.band\.json$/);
  assert.ok(await p.isVisible("#bandTitle:focus"));
  const copy = JSON.parse(await readFile(await file.path()));
  assert.equal(copy.title, "새로운 합주");
  assert.equal(copy.layers[1].mute, true);
  assert.equal(copy.layers[2].gain, 120);
  assert.equal(copy.recordings, undefined);
  assert.equal(copy.inputs, undefined);
  assert.equal(copy.audio, undefined);
  assert.equal(await p.textContent("#bandState"), "미저장");
  await p.click("#bandNotice .confirm-save");
  assert.equal(await p.textContent("#bandState"), "저장됨");
  await p.unroute("**/api/hum/band/**");
  await p.click("#bandClear");
  await bandReady(p, 5);
  await bandFile(p, "#bandLoad", documentFile("다시 열기.band.json", copy));
  await bandReady(p, 5, true);
  assert.ok(await p.isHidden("#bandReference"));
  assert.deepEqual(JSON.parse(await bandDownload(p)), copy);
});

test("workspace: UI keeps undo, file import and the last instrument reachable on narrow screens", async (t) => {
  const p = await tracksPage(t, 320);
  await p.setViewportSize({ width: 320, height: 568 });
  await p.click("#bandSeparate");
  await p.waitForSelector("#bandUndo:enabled");
  const layout = await p.evaluate(() => {
    const undo = document.getElementById("bandUndo").getBoundingClientRect();
    const files = document.getElementById("bandFile").getBoundingClientRect();
    return files.right <= undo.left || files.bottom <= undo.top;
  });
  assert.ok(layout);
  await p.click("#bandUndo");
  await p.waitForSelector("#bandAuto[aria-pressed=true]");
  await p.click("#bandLineup");
  const finalChoice = p.locator("#bandChoices input:enabled").last();
  await finalChoice.focus();
  await finalChoice.scrollIntoViewIfNeeded();
  assert.ok(
    await finalChoice.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const apply = document
        .getElementById("bandPickAdd")
        .getBoundingClientRect();
      const area = document
        .getElementById("bandPickBody")
        .getBoundingClientRect();
      return (
        rect.bottom <= area.bottom + 1 &&
        area.bottom <= apply.top &&
        apply.bottom <= innerHeight
      );
    }),
  );
  await p.keyboard.press("Escape");
  assert.ok(await p.isHidden("#bandPicker"));
  assert.equal(await p.evaluate(() => window.micRequests), 0);
});
