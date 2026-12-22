// One local render owns one server token. Keep the start request alive until
// its token arrives, even if the user pressed Cancel while it was in flight.
export class RenderJob {
  #api;
  #controller = new AbortController();
  #token;

  constructor(api) {
    this.#api = api;
  }

  get cancelled() {
    return this.#controller.signal.aborted;
  }

  cancel() {
    if (this.cancelled) return;
    this.#controller.abort();
    if (this.#token)
      this.#api("cancel", { token: this.#token }).catch(() => {});
  }

  async run(song, decode, progress) {
    if (this.cancelled) return;
    const { token } = await this.#api("render", { song });
    this.#token = token;
    if (this.cancelled) {
      await this.#api("cancel", { token });
      return;
    }
    const { signal } = this.#controller;
    let status;
    while (!this.cancelled) {
      status = await this.#api("status", { token }, false, signal);
      if (this.cancelled) return;
      if (status.state === "done") break;
      if (status.state !== "working")
        throw Error(status.error || "합성을 취소했어요.");
      const { orchestra, vocal, mix } = status.stages;
      const done = (a) => (a ? a[0] / a[1] : 0);
      const voiceWeight = song.lead === "singer" ? 54 : 0;
      progress(
        mix
          ? "잔향과 밸런스"
          : vocal
            ? `가창 ${vocal[0]} / ${vocal[1]}`
            : "관현악 연주",
        5 +
          (62 - voiceWeight) * done(orchestra) +
          voiceWeight * done(vocal) +
          15 * done(mix),
      );
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    if (this.cancelled) return;

    // Decode into a private set. Playback switches only when every track is ready.
    const buffers = {};
    const count = status.channels.length;
    for (const [index, id] of status.channels.entries()) {
      const label = `트랙 불러오기 ${index + 1} / ${count}`;
      progress(label, 82 + (18 * index) / count);
      const response = await this.#api("listen/" + id, { token }, true, signal);
      const bytes = await response.arrayBuffer();
      if (this.cancelled) return;
      buffers[id] = await decode(bytes);
      if (this.cancelled) return;
      progress(label, 82 + (18 * (index + 1)) / count);
    }
    return { token, buffers };
  }
}
