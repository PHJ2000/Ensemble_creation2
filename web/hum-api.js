export async function request(path, data, signal, retries = 0) {
  const binary = typeof Blob !== "undefined" && data instanceof Blob;
  const res = await fetch(
    "/api/hum/" + path,
    data
      ? {
          method: "POST",
          headers: binary
            ? { "X-Sorieum": "1" }
            : { "X-Sorieum": "1", "Content-Type": "application/json" },
          body: binary ? data : JSON.stringify(data),
          signal,
        }
      : { signal },
  );
  // A rapid succession of patch changes can leave an aborted local render
  // finishing in the background. Retry just the latest preview, never a save.
  if (res.status === 429 && retries > 0) {
    await new Promise((resolve) => setTimeout(resolve, (4 - retries) * 100));
    signal?.throwIfAborted();
    return request(path, data, signal, retries - 1);
  }
  if (!res.ok) {
    const message = await res.json().catch(() => ({}));
    const error = message?.error || "요청을 처리하지 못했어요.";
    throw Error(error);
  }
  return res;
}

export const tunes = {
  wind: ["바람길", "gayageum", "group", "gutgeori"],
  ripple: ["잔물결", "haegeum", "solo", "none"],
  spring: ["봄마중", "daegeum", "group", "semachi"],
};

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
