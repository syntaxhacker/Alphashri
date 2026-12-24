export interface SseFrame {
  event: string;
  data: string;
  /** SSE `id:` field, present only when the frame carried one (additive). */
  id?: string;
}

/**
 * Parse one SSE frame (the text between two blank lines) into `{event, data}`.
 *
 * - lines are split on CRLF or LF (a CRLF-emitting proxy must not stall frames)
 * * `event:` sets the event name (default `"message"`)
 * * `data:` appends its value; multiple `data:` lines are joined with `\n`
 * * a field line without a colon is a field with an empty value (`data` alone)
 * * `id:` sets the frame id, surfaced as `SseFrame.id` only when present
 * * `:` comment lines and unknown fields are ignored
 * * a frame with no `data:` and the default event yields `null`
 */
function parseSseFrame(part: string): SseFrame | null {
  let event = "message";
  let id: string | undefined;
  const dataLines: string[] = [];
  let hasData = false;

  for (const rawLine of part.split(/\r?\n/)) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(":")) {
      continue; // blank or comment line
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      event = value;
    } else if (field === "id") {
      // SSE forbids NUL in ids; other values (incl. empty) pass through.
      if (!value.includes("\0")) {
        id = value;
      }
    } else if (field === "data") {
      dataLines.push(value);
      hasData = true;
    }
    // other fields are ignored
  }

  if (!hasData && event === "message") {
    return null;
  }
  return { event, data: dataLines.join("\n"), ...(id !== undefined ? { id } : {}) };
}

function isAbort(err: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (err as Error)?.name === "AbortError";
}

/**
 * Iterate SSE frames from a `Response` body.
 *
 * Semantics:
 * - frames are delimited by blank lines (`\n\n`); chunks are buffered so frames
 *   split across chunk boundaries are reassembled
 * - multi-line `data:` values are joined with `\n`
 * - default event name is `"message"`; `:` comment lines are ignored
 * - a trailing buffer is flushed when the stream ends
 * - an `AbortSignal` cancels the reader and releases the lock; abort is silent
 */
export async function* iterateSse(
  response: Response,
  opts: { signal?: AbortSignal } = {},
): AsyncGenerator<SseFrame> {
  const { signal } = opts;
  const body = response.body;
  if (!body) {
    throw new Error("Empty stream response");
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const onAbort = (): void => {
    // cancel() is async: swallow its rejection instead of leaving it unhandled.
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    for (;;) {
      if (signal?.aborted) {
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      // Frame separator: blank line, LF or CRLF (a CRLF proxy must not stall).
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const frame = parseSseFrame(part);
        if (frame) {
          yield frame;
        }
      }
    }
    if (buffer.trim()) {
      const frame = parseSseFrame(buffer);
      if (frame) {
        yield frame;
      }
    }
  } catch (err) {
    if (isAbort(err, signal)) {
      return;
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // Early exit (abort, consumer break, error) leaves the body stream open;
    // cancel it so the transport tears down instead of pumping into a
    // decompressor that later emits an unhandled error (Gunzip ERR_INVALID_STATE).
    try {
      await reader.cancel();
    } catch {
      /* non-fatal */
    }
    try {
      reader.releaseLock();
    } catch {
      /* non-fatal */
    }
  }
}

/**
 * Consume all SSE frames from a `Response`, invoking `onFrame` for each.
 * Resolves silently on abort; non-abort read errors are thrown.
 */
export async function readSseStream(
  response: Response,
  onFrame: (frame: SseFrame) => void,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  for await (const frame of iterateSse(response, opts)) {
    onFrame(frame);
  }
}
