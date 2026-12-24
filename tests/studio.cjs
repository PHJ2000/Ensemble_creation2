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
async function pageFor(t, width = 1340, acceptDownloads = true) {
  const p = await browser.newPage({
    acceptDownloads,
    viewport: { width, height: 870 },
    locale: "ko-KR",
  });
  const errors = [];
  p.setDefaultTimeout(8500);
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
  await p.goto(root + "/studio");
  await p.waitForFunction(() => document.title.includes("파란 새벽"));
  return p;
}
async function download(p, format) {
  if (format) await p.click("#export");
  const wait = p.waitForEvent("download", { timeout: 45000 });
  if (format)
    await p.locator("#body").getByText(format, { exact: true }).click();
  else await p.click("#save");
  const d = await wait;
  return readFile(await d.path());
}
const project = async (p) => JSON.parse(await download(p));
const choose = async (p, title) => {
  await p.click("#new");
  await p.locator("#body").getByText(title, { exact: true }).click();
  await p.waitForSelector("#modal", { state: "hidden" });
};
const edit = async (p, action, fn) => {
  const pending = p.waitForResponse((r) => r.url().endsWith("/edit/" + action));
  await fn();
  const response = await pending;
  const result = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(result.error));
  await p.waitForFunction(
    ({ title, n }) =>
      document.querySelector("#title").value === title &&
      document.querySelector("#stats").innerText.endsWith("· " + n + "음"),
    { title: result.song.title, n: result.song.notes.length },
  );
  return result.song;
};
async function value(p, id, val) {
  await p.fill("#" + id, String(val));
  await p.press("#" + id, "Tab");
}
const manual = async (p, action, bar) => {
  await p.click("#manual");
  if (bar) await p.locator("#body input").fill(String(bar));
  await p.locator("#body").getByText(action).click();
  await p.waitForSelector("#modal", { state: "hidden" });
};
test("Korean lead and handwritten accompaniment survive undo, save and reopen", async (t) => {
  const p = await pageFor(t);
  assert.equal(await p.locator("#part option").count(), 32);
  await choose(p, "빈 악보에서 시작");
  await edit(p, "validate", () => p.selectOption("#lead", "gayageum"));
  await edit(p, "validate", () => p.click("#insert"));
  const lead = await p.inputValue("#pitch");
  await p.selectOption("#part", "haegeum");
  await edit(p, "validate", () => p.click("#insert"));
  await p.waitForFunction(
    () => document.querySelector("#index").textContent === "1 / 1",
  );
  const patch = await edit(p, "validate", () => p.selectOption("#pitch", "71"));
  const at = patch.bars.findIndex((b) => b.parts.haegeum);
  assert.ok(at >= 0);
  assert.equal(patch.bars[at].parts.haegeum[0].pitch, 71);
  assert.match(await p.textContent("#manual"), /직접/);
  assert.equal(await p.isVisible("#syllable"), false);
  await manual(p, "이 마디 쉼", at + 1);
  assert.equal(await p.textContent("#index"), "0 / 0");
  await edit(p, "validate", () => p.click("#undo"));
  await p.waitForFunction(
    () => document.querySelector("#pitch").value === "71",
  );
  const data = await project(p);
  assert.equal(data.lead, "gayageum");
  assert.deepEqual(data.bars[at].parts.haegeum, patch.bars[at].parts.haegeum);
  await choose(p, "해류 지도");
  await edit(p, "validate", () =>
    p.setInputFiles("#file", {
      name: "아리랑.sorieum.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    }),
  );
  assert.equal(await p.inputValue("#lead"), "gayageum");
  assert.equal(await p.inputValue("#pitch"), lead);
  await p.selectOption("#part", "haegeum");
  assert.equal(await p.inputValue("#pitch"), "71");
  await manual(p, "자동 편곡으로 복원", at + 1);
  assert.ok(!(await project(p)).bars[at].parts.haegeum);
});
test("the arranger can be muted, pinned or restored for one instrument and bar", async (t) => {
  const p = await pageFor(t);
  await p.selectOption("#part", "piano");
  const notes = await p.textContent("#index");
  const bar = Number.parseInt(await p.textContent("#manual"));
  await manual(p, "현재 음표 고정", bar);
  assert.ok((await project(p)).bars[bar - 1].parts.piano.length > 0);
  await manual(p, "이 마디 쉼", bar);
  assert.deepEqual((await project(p)).bars[bar - 1].parts.piano, []);
  await manual(p, "자동 편곡으로 복원", bar);
  assert.equal(await p.textContent("#index"), notes);
  assert.equal((await project(p)).bars[bar - 1].parts.piano, undefined);
});
test("compose Korean lyrics, keep phonetic edits and transfer via MIDI", async (t) => {
  const p = await pageFor(t);
  await p.fill("#lyrics", "[절]\n하늘을 날아\n[후렴]\n우리의 노래+");
  const song = await edit(p, "compose", () => p.click("#compose"));
  assert.equal(song.notes.length, 11);
  assert.equal(song.lead, "singer");
  assert.equal(song.notes.at(-1).lyric, "+");
  await edit(p, "validate", () => value(p, "phonetic", "아"));
  const title = "우리들의 푸른 노래를 하늘 멀리 보내자"
    .replaceAll(" ", "")
    .repeat(2);
  await value(p, "title", title);
  const data = await project(p);
  assert.equal(data.title, title);
  assert.equal(data.notes[0].phonetic, "아");
  assert.match((await download(p, "OpenUtau")).toString(), /ustx_version/);
  assert.match((await download(p, "관현악 총보")).toString(), /score-partwise/);
  assert.match((await download(p, "가사 자막")).toString(), /하늘을/);
  const midi = await download(p, "MIDI");
  await p.setInputFiles("#file", {
    name: "예제.mid",
    mimeType: "audio/midi",
    buffer: midi,
  });
  await p.waitForSelector("#body select");
  assert.match(await p.locator("#body option").first().textContent(), /주선율/);
  await p.getByText("가져오기", { exact: true }).click();
  await p.waitForSelector("#modal", { state: "hidden" });
  const imported = await project(p);
  const shape = ({ at, length, pitch, lyric, velocity }) => [
    at,
    length,
    pitch,
    lyric,
    velocity,
  ];
  assert.deepEqual(imported.notes.map(shape), song.notes.map(shape));
});
test("hum files give the studio only note data, including the pitch contour", async (t) => {
  const p = await pageFor(t);
  const data = {
    version: "sorieum-hum-1",
    title: "저녁",
    instrument: "daegeum",
    duration: 1550,
    bpm: 90,
    notes: [
      { pitch: 52, start: 120, duration: 480, curve: [-20, 0, 18, 1] },
      { pitch: 57, start: 730, duration: 640 },
    ],
    audio: "private-recording",
  };
  const input = {
    name: "저녁.hum.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  };
  const sent = [];
  p.on("request", (r) => {
    if (r.postData()) sent.push(r.postData());
  });
  const result = await edit(p, "hum", () => p.setInputFiles("#file", input));
  assert.equal(result.lead, "daegeum");
  assert.equal(result.notes.length, 2);
  assert.deepEqual(result.notes[0].curve, [-16, 0, 14, 1]);
  assert.ok(!sent.join("").includes("private-recording"));
  await p.click("#export");
  assert.match(await p.textContent("#body"), /국립국악원/);
  await p.press("#close", "Escape");
  await p.reload();
  await p.waitForFunction(() => document.title.includes("저녁"));
  assert.equal(await p.inputValue("#lead"), "daegeum");
  if (process.env.TEST_STUDIO_ASSETS === "1") {
    await p.click("#render");
    await p.waitForSelector("#master[aria-pressed=true]", { timeout: 30000 });
    const audio = await download(p, "FLAC");
    assert.equal(audio.toString("ascii", 0, 4), "fLaC");
    assert.ok(audio.includes(Buffer.from("국립국악원")));
  }
});
for (const width of [340, 760, 1200]) {
  test(
    "studio fits " + width + "px including the instrument menu and mixer",
    async (t) => {
      const p = await pageFor(t, width);
      const fits = () =>
        p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      assert.ok(await fits());
      await p.selectOption("#part", "violin-pizz");
      assert.ok(await fits());
      await p.click("[data-tab=mix]");
      assert.ok(await fits());
      await p.click("#guide");
      assert.ok(await fits());
    },
  );
}
test("fit lyrics on a hummed tune, preserve the original instrument and undo in one step", async (t) => {
  const p = await pageFor(t);
  const s = {
    version: "sorieum-hum-1",
    title: "새벽별",
    instrument: "gayageum",
    duration: 2300,
    bpm: 100,
    notes: [57, 60, 62, 67, 64].map((pitch, i) => ({
      pitch,
      start: 100 + i * 425,
      duration: 385,
      curve: [0, 11, 0],
    })),
  };
  const original = await edit(p, "hum", () =>
    p.setInputFiles("#file", {
      name: "한 소절.hum.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(s)),
    }),
  );
  await p.fill("#lyrics", "별이 떠");
  await p.click("#apply");
  assert.match(await p.textContent("#heading"), /이 선율로 노래하기/);
  const result = await edit(p, "sing", () =>
    p.getByText("산조가야금과 함께 부르기", { exact: true }).click(),
  );
  await p.waitForSelector("#modal", { state: "hidden" });
  assert.equal(await p.inputValue("#lead"), "singer");
  assert.equal(result.notes.filter((n) => n.lyric === "+").length, 2);
  assert.equal(
    result.notes
      .filter((n) => n.lyric !== "+")
      .map((n) => n.lyric)
      .join(""),
    "별이떠",
  );
  assert.ok(result.bars.some((b) => b.parts.gayageum?.length));
  const shape = (n) => [n.at, n.pitch, n.length, n.curve];
  assert.deepEqual(result.notes.map(shape), original.notes.map(shape));
  if (process.env.TEST_STUDIO_ASSETS === "1") {
    await p.click("#render");
    await p.waitForSelector("#master[aria-pressed=true]", { timeout: 45000 });
    const mp3 = await download(p, "MP3");
    assert.ok(mp3.includes(Buffer.from("CHiAKi", "utf16le")));
    assert.ok(mp3.includes(Buffer.from("산조가야금", "utf16le")));
  }
  await edit(p, "validate", () => p.click("#undo"));
  await p.waitForFunction(
    () => document.querySelector("#lead").value === "gayageum",
  );
  assert.equal(await p.inputValue("#lyrics"), "별이 떠");
});

const draftSong = (p) =>
  p.evaluate(
    () => JSON.parse(sessionStorage.getItem("sori-studio-tab"))?.song ?? null,
  );

test("a blocked project download keeps the studio tab recoverable", async (t) => {
  const p = await pageFor(t, 1340, false);
  await value(p, "title", "다운로드를 취소한 곡");
  const prior = await draftSong(p);
  assert.equal(prior.title, "다운로드를 취소한 곡");
  const waiting = p.waitForEvent("download");
  await p.click("#save");
  assert.ok(await (await waiting).failure());
  await p.waitForSelector("#top:not([inert])");
  assert.deepEqual(await draftSong(p), prior);
  assert.ok(await p.isVisible("#saved.pending"));
  await p.reload();
  await p.waitForFunction(() =>
    document.title.includes("다운로드를 취소한 곡"),
  );
  assert.deepEqual(await draftSong(p), prior);
});

test("project confirmation clears only the matching studio draft", async (t) => {
  const p = await pageFor(t);
  await value(p, "title", "저장할 곡");
  assert.equal((await project(p)).title, "저장할 곡");
  const previous = await p.waitForSelector("#toast .confirm-save");
  await p.fill("#title", "새 수정본");
  await previous.evaluate((button) => button.click());
  assert.equal((await draftSong(p)).title, "새 수정본");
  assert.equal((await project(p)).title, "새 수정본");
  await p.click("#toast .confirm-save");
  assert.equal(await draftSong(p), null);
  assert.equal(await p.isVisible("#saved.pending"), false);
});

test("MIDI export, native cancellation and write failure keep the project draft", async (t) => {
  const p = await pageFor(t);
  await value(p, "title", "직접 저장");
  const before = await draftSong(p);
  const midi = await download(p, "MIDI");
  assert.equal(midi.subarray(0, 4).toString(), "MThd");
  assert.deepEqual(await draftSong(p), before);
  assert.equal(await p.isVisible("#toast .confirm-save"), false);
  await p.evaluate(() => {
    window.sorieumSaveFeedback = true;
    const results = ["cancelled", "failed", "unknown", "saved"];
    HTMLAnchorElement.prototype.click = function () {
      window.dispatchEvent(
        new CustomEvent("sorieum-save", {
          detail: { url: this.href, result: results.shift() },
        }),
      );
    };
  });
  for (const text of [
    "취소했어요",
    "실패했어요",
    "확인할 수 없어요",
    "저장했어요",
  ]) {
    await p.click("#save");
    await p.waitForFunction(
      (s) => document.querySelector("#toast").textContent.includes(s),
      text,
    );
    assert.deepEqual(await draftSong(p), text === "저장했어요" ? null : before);
    assert.equal(await p.isVisible("#toast .confirm-save"), false);
  }
});

test("reload after a failed draft check keeps the original song and lyrics", async (t) => {
  const p = await pageFor(t);
  await value(p, "title", "남겨 둔 가락");
  await p.fill("#lyrics", "산길의 바람");
  const stored = () =>
    p.evaluate(() => sessionStorage.getItem("sori-studio-tab"));
  const before = await stored();
  assert.equal(JSON.parse(before).lyrics, "산길의 바람");
  const request = "**/api/studio/edit/validate";
  await p.route(request, (route) =>
    route.fulfill({ status: 503, json: { error: "임시 오류" } }),
  );
  await p.reload();
  await p.waitForSelector("#top:not([inert])");
  await p.waitForFunction(() =>
    document.querySelector("#toast").textContent.includes("임시 오류"),
  );
  assert.equal(
    (await stored()) === before,
    true,
    "lost the unsaved draft on startup",
  );
  await p.unroute(request);
  await p.reload();
  await p.waitForFunction(() => document.title.includes("남겨 둔 가락"));
  assert.equal(await p.inputValue("#lyrics"), "산길의 바람");
});

test("a delayed tempo validation keeps a newer title and its undo step", async (t) => {
  const p = await pageFor(t);
  const original = await p.inputValue("#title");
  const tempo = Number(await p.inputValue("#tempo")) + 2;
  let release;
  const paused = new Promise((resolve) => {
    release = resolve;
  });
  const route = "**/api/studio/edit/validate";
  await p.route(route, async (r) => {
    await paused;
    await r.continue();
  });
  const sent = p.waitForRequest("**/api/studio/edit/validate");
  await value(p, "tempo", tempo);
  await sent;
  try {
    await value(p, "title", "제목을 바꾼 뒤");
  } finally {
    release();
  }
  await p.waitForFunction(
    (tempo) =>
      JSON.parse(sessionStorage.getItem("sori-studio-tab"))?.song?.tempo ===
      tempo,
    tempo,
  );
  await p.unroute(route);
  assert.equal((await draftSong(p)).title, "제목을 바꾼 뒤");
  await edit(p, "validate", () => p.click("#undo"));
  assert.equal(await p.inputValue("#title"), original);
  assert.equal(Number(await p.inputValue("#tempo")), tempo);
});

test("lyrics typed during composition survive the previous request", async (t) => {
  const p = await pageFor(t);
  await p.fill("#lyrics", "첫 소절");
  let resume;
  const hold = new Promise((resolve) => {
    resume = resolve;
  });
  const path = "**/api/studio/edit/compose";
  await p.route(path, async (r) => {
    await hold;
    await r.continue();
  });
  const sent = p.waitForRequest(path);
  await p.click("#compose");
  await sent;
  const done = p.waitForResponse(path);
  try {
    await p.fill("#lyrics", "다음 소절도 쓸 거야");
  } finally {
    resume();
  }
  const data = await (await done).json();
  await p.waitForFunction(
    (name) =>
      JSON.parse(sessionStorage.getItem("sori-studio-tab"))?.song?.title ===
      name,
    data.song.title,
  );
  assert.equal(await p.inputValue("#lyrics"), "다음 소절도 쓸 거야");
  await p.reload();
  await p.waitForSelector("#top:not([inert])");
  assert.equal(await p.inputValue("#lyrics"), "다음 소절도 쓸 거야");
});

test("a failed hum transfer can retry in this tab without a microphone recording", async (t) => {
  const p = await pageFor(t);
  const take = {
    score: {
      version: "sorieum-hum-1",
      title: "다시 찾은 허밍",
      instrument: "gayageum",
      bpm: 100,
      duration: 2300,
      notes: [57, 60, 62, 67, 64].map((pitch, i) => ({
        pitch,
        start: 100 + i * 425,
        duration: 385,
        curve: [0, 11, 0],
      })),
    },
  };
  const key = "sori-take";
  await p.evaluate(
    ({ key, take }) => {
      sessionStorage.setItem(key, JSON.stringify(take));
      location.hash = "take";
    },
    { key, take },
  );
  const request = "**/api/studio/edit/hum";
  const read = () =>
    p.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), key);
  await p.route(request, (r) =>
    r.fulfill({ status: 503, json: { error: "가락 전송 지연" } }),
  );
  await p.reload();
  await p.waitForFunction(() =>
    document.querySelector("#toast").textContent.includes("가락 전송 지연"),
  );
  assert.deepEqual(await read(), take);
  assert.equal(new URL(p.url()).hash, "#take");
  await p.unroute(request);
  await p.reload();
  await p.waitForFunction(() => document.title.includes("다시 찾은 허밍"));
  assert.equal(await read(), null);
  assert.equal(new URL(p.url()).hash, "");
  assert.equal((await draftSong(p)).lead, "gayageum");
});

for (const writing of [false, true]) {
  test(
    "pending validation before synthesis " +
      (writing ? "protects newer lyrics" : "starts only one render"),
    async (t) => {
      const p = await pageFor(t);
      // This is a scheduling test. Keep it independent of installed voice banks.
      await p.route("**/api/studio/info", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: { ...(await response.json()), orchestra: true, singer: true },
        });
      });
      await p.reload();
      await p.waitForSelector("#top:not([inert])");
      let release;
      const hold = new Promise((resolve) => {
        release = resolve;
      });
      const validation = "**/api/studio/edit/validate";
      await p.route(validation, async (r) => {
        await hold;
        await r.continue();
      });
      const renders = [];
      await p.route("**/api/studio/render", async (r) => {
        renders.push(r.request().postDataJSON().song.tempo);
        await r.fulfill({ status: 409, json: { error: "검사 종료" } });
      });
      const tempo = Number(await p.inputValue("#tempo")) + 3;
      const sent = p.waitForRequest(validation);
      await value(p, "tempo", tempo);
      await sent;
      try {
        await p.evaluate(() => {
          const button = document.getElementById("render");
          window.requests = Promise.all([button.onclick(), button.onclick()]);
        });
        if (writing) await p.fill("#lyrics", "추가한 가사");
      } finally {
        release();
      }
      await p.evaluate(() => window.requests);
      assert.deepEqual(renders, writing ? [] : [tempo]);
      if (writing) {
        assert.equal(await p.inputValue("#lyrics"), "추가한 가사");
        assert.match(await p.textContent("#toast"), /가사 초안/);
      }
      assert.equal(await p.locator("#render").isEnabled(), true);
    },
  );
}

test("mixer commits one step after a slow tempo edit and preserves zero on redo", async (t) => {
  const p = await pageFor(t);
  await p.click("[data-tab=mix]");
  const volume = p.locator('[aria-label="주선율 음량"]');
  const original = Number(await volume.inputValue());
  const tempo = Number(await p.inputValue("#tempo")) + 1;
  const request = "**/api/studio/edit/validate";
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  await p.route(request, async (r) => {
    await hold;
    await r.continue();
  });
  const sent = p.waitForRequest(request);
  await value(p, "tempo", tempo);
  await sent;
  try {
    await volume.evaluate((v) => {
      for (const level of [40, 6, 0]) {
        v.value = String(level);
        v.dispatchEvent(new Event("input", { bubbles: true }));
      }
      v.dispatchEvent(new Event("change", { bubbles: true }));
    });
  } finally {
    release();
  }
  const waitLevel = async (level) =>
    p.waitForFunction(
      (level) =>
        JSON.parse(sessionStorage.getItem("sori-studio-tab"))?.song?.mix.lead
          .level === level,
      level,
    );
  await waitLevel(0);
  await p.unroute(request);
  assert.equal((await draftSong(p)).tempo, tempo);
  await p.click("#undo");
  await waitLevel(original);
  assert.equal((await draftSong(p)).tempo, tempo);
  await p.click("#redo");
  await waitLevel(0);
  assert.equal(await volume.inputValue(), "0");
  await p.click('[aria-label="주선율 음소거"]');
  assert.equal((await draftSong(p)).mix.lead.mute, true);
  await p.click("#resetMix");
  await waitLevel(100);
  assert.equal((await draftSong(p)).mix.lead.mute, false);
});

test("studio title protects unsaved typing and restores a tab draft before blur", async (t) => {
  const p = await pageFor(t);
  const initial = await p.inputValue("#title");
  const warns = () =>
    p.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
  assert.equal(await warns(), false);
  await p.fill("#title", "새 곡".normalize("NFD"));
  assert.equal(await warns(), true);
  assert.equal((await draftSong(p)).title, "새 곡");
  await p.fill("#title", initial);
  assert.equal(await warns(), false);
  assert.equal(await draftSong(p), null);
  await p.fill("#title", "돌아온 봄");
  await p.reload();
  await p.waitForFunction(() => document.title.includes("돌아온 봄"));
  assert.equal(await p.inputValue("#title"), "돌아온 봄");
});

test("studio title is committed by the save shortcut before creating the file", async (t) => {
  const p = await pageFor(t);
  await p.fill("#title", "  쉼표  ");
  await p.dispatchEvent("#title", "keydown", {
    key: "Enter",
    isComposing: true,
  });
  assert.ok(
    await p.evaluate(
      () => document.activeElement === document.querySelector("#title"),
    ),
  );
  const link = p.waitForEvent("download");
  await p.keyboard.press("Control+s");
  const doc = JSON.parse(await readFile(await (await link).path()));
  assert.equal(doc.title, "쉼표");
  await p.click(".confirm-save");
  assert.equal(await draftSong(p), null);
});

test("pasted invisible title characters cannot spoil a recoverable studio draft", async (t) => {
  const p = await pageFor(t);
  await value(p, "tempo", 109);
  await p.waitForFunction(
    () =>
      JSON.parse(sessionStorage.getItem("sori-studio-tab"))?.song?.tempo ===
      109,
  );
  await p.fill("#title", "밤\u200b하늘");
  await p.reload();
  // The static page title also contains the app's name. Wait for adoption
  // of the validated tab draft before reading either control.
  await p.waitForFunction(
    () =>
      document.title.endsWith(" · 소리이음") &&
      !document.getElementById("desk").inert,
  );
  assert.equal(await p.inputValue("#tempo"), "109");
  assert.equal(await p.inputValue("#title"), "밤하늘");
  assert.equal((await project(p)).title, "밤하늘");
});
