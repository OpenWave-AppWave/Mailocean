/**
 * A vendor's response body as text, read chunk by chunk; rejects once it passes `max` bytes (or announces more in
 * Content-Length), so a broken or hostile upstream cannot fill the process memory.
 */
export async function readCapped(response: Response, max: number): Promise<string> {
  if (Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    throw new Error("response too large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error("response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The body parsed as JSON within `max` bytes; rejects when it is larger, unreadable or not JSON. */
export const readJson = async (response: Response, max: number): Promise<unknown> => JSON.parse(await readCapped(response, max));
