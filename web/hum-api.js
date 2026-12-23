export async function request(path, data, signal, retries = 0) {
  const res = await fetch(
    "/api/hum/" + path,
    data
      ? {
          method: "POST",
          headers: { "X-Sorieum": "1", "Content-Type": "application/json" },
          body: JSON.stringify(data),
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
