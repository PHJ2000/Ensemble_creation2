// A same-origin popup gets a copy of sessionStorage. The opener must not
// retain a transfer. Only the editable score is sent, never the source audio.
const TAKE = "sori-take";
const DRAFT = "sori-studio-tab";

export function openStudio(data) {
  try {
    sessionStorage.setItem(TAKE, JSON.stringify(data));
    const tab = window.open("/studio#take", "_blank");
    if (tab) tab.opener = null;
    return Boolean(tab);
  } finally {
    try {
      sessionStorage.removeItem(TAKE);
    } catch {}
  }
}

export class StudioSession {
  #protected = false;
  #failed = false;

  get unavailable() {
    return this.#protected || this.#failed;
  }

  // The default song is still usable when loading fails. Never let it
  // overwrite the pending transfer or a draft that failed validation.
  async restore(transfer, api) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(transfer ? TAKE : DRAFT));
      if (transfer) {
        const hum = saved?.score?.version === "sorieum-hum-1";
        const data = await api(hum ? "edit/hum" : "edit/take", saved || {});
        sessionStorage.removeItem(TAKE);
        window.history.replaceState(null, "", location.pathname);
        return {
          data,
          options: { dirty: true, reset: true },
          message: hum
            ? "허밍 선율과 국악기를 16분음표에 맞췄어요. 합성하면 실제 악기 소리를 들을 수 있어요."
            : "녹음실의 선율을 가져왔어요. 주선율을 바꾸거나 가사를 붙여 보세요.",
        };
      }
      if (saved === null) return null;
      if (!saved?.song) throw Error("임시 보관한 악보를 읽을 수 없어요.");
      const data = await api("edit/validate", { song: saved.song });
      return {
        data,
        options: { ...saved, reset: true, dirty: true },
        message: "이 탭에서 작업하던 곡을 복구했어요.",
      };
    } catch (error) {
      this.#protected = true;
      throw error;
    }
  }

  update(entry, warn) {
    if (this.#protected) return;
    try {
      if (entry) sessionStorage.setItem(DRAFT, JSON.stringify(entry));
      else sessionStorage.removeItem(DRAFT);
      this.#failed = false;
    } catch {
      if (!this.#failed)
        warn(
          "탭에 임시 보관할 수 없어요. 닫기 전에 프로젝트 파일로 저장하세요.",
        );
      this.#failed = true;
    }
  }
}
