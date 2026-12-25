export const tunes = {
  wind: ["바람길", "gayageum", "group", "gutgeori"],
  ripple: ["잔물결", "haegeum", "solo", "none"],
  spring: ["봄마중", "daegeum", "group", "semachi"],
};

// The server returns 429 before starting work. Only retry examples,
// analysis and previews, never file exports. Keep the request body stable.
const previews = new Set([
  ...Object.keys(tunes).map((key) => "example/" + key),
  "play",
  "song/play",
  "band/play",
  "song/check",
  "band/check",
  "band/recommend",
  "listen",
]);

// Aborting fetch does not stop the local renderer. Until headers arrive,
// keep one slot free for an edit or file open. Superseded edits waiting
// here never reach the server, and the player never sees stale bytes.
let pendingBand;
async function fetchBandPreview(url, options) {
  const { signal } = options;
  while (pendingBand) {
    await pendingBand.catch(() => {});
    signal?.throwIfAborted();
  }
  const transport = new AbortController();
  let limit;
  // A lost response must not indefinitely hold up a newer selection.
  const retire = () => {
    limit = setTimeout(() => transport.abort(), 8000);
  };
  signal?.addEventListener("abort", retire, { once: true });
  try {
    pendingBand = fetch(url, { ...options, signal: transport.signal });
    const response = await pendingBand;
    if (signal?.aborted) {
      transport.abort();
      signal.throwIfAborted();
    }
    return response;
  } finally {
    pendingBand = undefined;
    clearTimeout(limit);
    signal?.removeEventListener("abort", retire);
  }
}

export async function request(path, data, signal) {
  const binary = typeof Blob !== "undefined" && data instanceof Blob;
  const options = data
    ? {
        method: "POST",
        headers: binary
          ? { "X-Sorieum": "1" }
          : { "X-Sorieum": "1", "Content-Type": "application/json" },
        body: binary ? data : JSON.stringify(data),
        signal,
      }
    : { signal };
  const send = path === "band/play" ? fetchBandPreview : fetch;
  // 100 + 200 + ... + 1000 ms is a bounded 5.5-second wait even on a slow host.
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const res = await send("/api/hum/" + path, options);
    if (res.ok) return res;
    const message = await res.json().catch(() => ({}));
    if (res.status !== 429 || !previews.has(path) || attempt >= 10)
      throw Error(message?.error || "요청을 처리하지 못했어요.");
    await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 100));
  }
}

export async function parse(...args) {
  return (await request(...args)).json();
}

export async function readProject(file, localBand = null) {
  // Ordinary projects keep their 2 MiB cap. A local copy with twelve
  // 30-second PCM takes is larger, but never goes to the score endpoint.
  const small = 2 * 1024 * 1024;
  if (file.size > (localBand ? 12 : 1) * small) throw Error("size");
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw Error("settings");
  }
  if (
    file.size > small &&
    (data?.version !== localBand || !Array.isArray(data.recordings))
  )
    throw Error("size");
  return data;
}

export async function loadExample(key, signal) {
  const data = await (await request("example/" + key, null, signal)).blob();
  return Sori.decode(data);
}

export function arrangeExample(score, key) {
  const [, instrument, ensemble, rhythm] = tunes[key];
  Object.assign(score, { instrument, ensemble, rhythm });
}
