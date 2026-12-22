import type { AuthorArchiveUploadResult } from './submission-api';

/**
 * Resumable archive upload.
 *
 * The browser cannot report progress on a fetch() body, and a single POST that
 * fails at 90% has to start over. The server therefore stages the bytes of a
 * package in ordered chunks and remembers how far it got; this module walks
 * those chunks, resumes from the offset the server reports, and turns every
 * confirmed chunk into a progress event the workbench can render as real
 * numbers instead of a fake bar.
 *
 * Resume is keyed by the file fingerprint (version + platform + name + size),
 * so closing the tab, reloading the page or re-picking the same ZIP continues
 * where the server stopped.
 */

export type ArchiveUploadPhase = 'preparing' | 'uploading' | 'verifying';

export interface ArchiveUploadProgress {
  phase: ArchiveUploadPhase;
  /** Bytes the server has durably accepted. Never derived from local guesses. */
  uploaded: number;
  total: number;
  /** Integer 0-100, floored so "100%" only appears once the file is complete. */
  percent: number;
  /** Recent throughput in bytes per second; 0 until there is a measurement. */
  bytesPerSecond: number;
  /** Milliseconds remaining at the current rate; null while unknown. */
  etaMs: number | null;
  /** True while the transfer continues an earlier, interrupted attempt. */
  resuming: boolean;
}

export interface ArchiveUploadOptions {
  platform?: 'windows' | 'android' | 'macos';
  filename?: string;
  onProgress?: (progress: ArchiveUploadProgress) => void;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  /** How many times one chunk is retried after a transport failure. */
  chunkRetries?: number;
  /** Test seam so a unit test does not have to wait out the backoff. */
  retryDelayMs?: number;
  /** Swaps the transport (XHR by default); tests inject a fake one. */
  sendChunk?: ChunkSender;
  /** Render throttle for intra-chunk progress events; defaults to 100 ms. */
  progressIntervalMs?: number;
}

export class ArchiveUploadError extends Error {
  /** Stable machine code from the server (or a local one like upload_interrupted). */
  code: string;
  /**
   * The server's own explanation, when it sent one. This used to be replaced by
   * an English fallback sentence, which hid the real reason ("archive has no
   * installable MAS path: docs/readme.txt") behind "the archive was not
   * accepted" — the dialog must show what actually went wrong.
   */
  detail: string;

  constructor(code: string, detail = '') {
    super(code);
    this.name = 'ArchiveUploadError';
    this.code = code;
    this.detail = detail;
  }
}

interface UploadSessionView {
  upload_id: string;
  size_bytes: number;
  received_bytes: number;
  chunk_size: number;
}

function endpoint(base: string, path: string): string {
  return `${base.replace(/\/$/, '')}${path}`;
}

function sessionPath(base: string, versionId: string, uploadId = ''): string {
  const suffix = uploadId ? `/${encodeURIComponent(uploadId)}` : '';
  return endpoint(base, `/author/versions/${encodeURIComponent(versionId)}/uploads${suffix}`);
}

async function readError(response: Response): Promise<{ code: string; message: string }> {
  const body = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
  return {
    code: body?.code || body?.message || `http_${response.status}`,
    message: body?.message || '',
  };
}

/**
 * One chunk in flight.
 *
 * `onBytes` is the whole point: it reports how many bytes THIS request has
 * already pushed, so the bar can be cumulative instead of jumping once per
 * 8 MiB chunk. It is a measurement of sent bytes, never an animation.
 */
export interface ChunkSenderContext {
  offset: number;
  onBytes: (sent: number) => void;
  signal?: AbortSignal;
}

export interface ChunkTransfer {
  status: number;
  body: unknown;
}

export type ChunkSender = (url: string, chunk: Blob, context: ChunkSenderContext) => Promise<ChunkTransfer>;

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The default sender. `fetch()` exposes no upload progress, so a fetch-based
 * client can only report at chunk boundaries; XMLHttpRequest's
 * `upload.onprogress` is what gives the sub-chunk, cumulative numbers.
 */
export const xhrChunkSender: ChunkSender = (url, chunk, { onBytes, signal }) =>
  new Promise<ChunkTransfer>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The upload was cancelled', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const settle = () => signal?.removeEventListener('abort', onAbort);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.loaded > 0) onBytes(Math.min(event.loaded, chunk.size));
    };
    xhr.onload = () => {
      settle();
      // The boundary is reported even when the browser coalesced its last
      // progress event, so the bar still lands on the server's confirmation.
      onBytes(chunk.size);
      resolve({ status: xhr.status, body: parseBody(xhr.responseText) });
    };
    xhr.onerror = () => {
      settle();
      reject(new TypeError('network error'));
    };
    xhr.onabort = () => {
      settle();
      reject(new DOMException('The upload was cancelled', 'AbortError'));
    };
    xhr.send(chunk);
  });

/** For hosts without XMLHttpRequest (tests): correct, just chunk-granular. */
export function fetchChunkSender(fetcher: typeof fetch = fetch): ChunkSender {
  return async (url, chunk, { onBytes, signal }) => {
    const response = await fetcher(url, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: chunk,
      signal,
    });
    onBytes(chunk.size);
    return { status: response.status, body: parseBody(await response.text().catch(() => '')) };
  };
}

function defaultChunkSender(fetcher: typeof fetch): ChunkSender {
  return typeof XMLHttpRequest === 'undefined' ? fetchChunkSender(fetcher) : xhrChunkSender;
}

/** Throughput over a short window: a whole-file average lies during a stall. */
class RateMeter {
  private samples: Array<{ at: number; bytes: number }> = [];

  record(at: number, bytes: number) {
    this.samples.push({ at, bytes });
    const cutoff = at - 5000;
    while (this.samples.length > 2 && this.samples[0].at < cutoff) this.samples.shift();
  }

  bytesPerSecond(now: number): number {
    if (this.samples.length < 2) return 0;
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const elapsed = (last.at - first.at) / 1000;
    if (elapsed <= 0) return 0;
    // A recent sample is required, otherwise a stalled upload keeps advertising
    // the speed it had a minute ago.
    if (now - last.at > 4000) return 0;
    return Math.max(0, (last.bytes - first.bytes) / elapsed);
  }
}

function progressEvent(
  phase: ArchiveUploadPhase,
  uploaded: number,
  total: number,
  meter: RateMeter,
  resuming: boolean,
  now: number,
): ArchiveUploadProgress {
  const bytesPerSecond = phase === 'uploading' ? meter.bytesPerSecond(now) : 0;
  const remaining = Math.max(0, total - uploaded);
  const etaMs = bytesPerSecond > 0 && remaining > 0 ? Math.round((remaining / bytesPerSecond) * 1000) : null;
  // One decimal: at 8 MiB chunks a whole-percent bar looked frozen between
  // chunks, which is exactly the imprecision this reports away.
  const percent = total > 0 ? Math.min(100, Math.round((uploaded / total) * 1000) / 10) : 0;
  return { phase, uploaded, total, percent, bytesPerSecond, etaMs, resuming };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * Uploads one ZIP through the resumable endpoints and returns the same result
 * shape the single-shot upload produced, so callers keep their existing
 * bookkeeping.
 */
export async function uploadArchiveResumable(
  base: string,
  versionId: string,
  file: Blob & { name?: string },
  options: ArchiveUploadOptions = {},
): Promise<AuthorArchiveUploadResult> {
  const fetcher = options.fetcher || fetch;
  const total = file.size;
  const filename = options.filename || file.name || 'archive.zip';
  const platform = options.platform;
  const retries = options.chunkRetries ?? 3;
  const retryDelay = options.retryDelayMs ?? 400;
  const meter = new RateMeter();
  const sendChunk = options.sendChunk || defaultChunkSender(fetcher);
  const progressInterval = options.progressIntervalMs ?? 100;

  const emit = (phase: ArchiveUploadPhase, uploaded: number, resuming = false) => {
    options.onProgress?.(progressEvent(phase, uploaded, total, meter, resuming, Date.now()));
  };
  const throwIfAborted = () => {
    if (options.signal?.aborted) throw new DOMException('The upload was cancelled', 'AbortError');
  };

  emit('preparing', 0);

  // Opening the session is idempotent: the server answers with the bytes it
  // already holds for this exact file, which is what makes the reload case work.
  let opened: Response;
  try {
    opened = await fetcher(sessionPath(base, versionId), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, size_bytes: total, platform: platform || '' }),
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new ArchiveUploadError('upload_unreachable');
  }
  if (!opened.ok) {
    const failure = await readError(opened);
    throw new ArchiveUploadError(failure.code, failure.message);
  }
  const session = (await opened.json()) as UploadSessionView;
  try {
    const chunkSize = session.chunk_size > 0 ? session.chunk_size : 8 << 20;
    let offset = session.received_bytes;
    const resuming = offset > 0 && offset < total;
    meter.record(Date.now(), offset);
    emit('uploading', offset, resuming);

    // Highest byte count shown so far. Retries and resyncs must never make the
    // bar walk backwards.
    let displayed = offset;
    let lastEmit = 0;

    while (offset < total) {
      throwIfAborted();
      const start = offset;
      const end = Math.min(total, offset + chunkSize);
      const chunk = file.slice(start, end);
      const chunkLength = end - start;
      let attempt = 0;
      for (;;) {
        throwIfAborted();
        // Cumulative progress for this request: what the server already
        // confirmed at `start`, plus the bytes this chunk has pushed so far.
        const reportSent = (sent: number) => {
          const absolute = Math.min(total, start + Math.min(Math.max(0, sent), chunkLength));
          if (absolute <= displayed) return;
          displayed = absolute;
          const now = Date.now();
          meter.record(now, absolute);
          // The transport fires far more often than a human can read; keep the
          // rate/eta samples and render at ~10 Hz.
          if (now - lastEmit < progressInterval && absolute < total) return;
          lastEmit = now;
          emit('uploading', absolute);
        };
        let transfer: ChunkTransfer | null = null;
        let transportError: unknown = null;
        try {
          transfer = await sendChunk(`${sessionPath(base, versionId, session.upload_id)}?offset=${offset}`, chunk, {
            offset,
            onBytes: reportSent,
            signal: options.signal,
          });
        } catch (error) {
          if ((error as Error)?.name === 'AbortError') throw error;
          transportError = error;
        }
        if (transportError) {
          if (attempt >= retries) throw new ArchiveUploadError('upload_interrupted');
          attempt += 1;
          await sleep(retryDelay * attempt);
          continue;
        }
        const result = transfer as ChunkTransfer;
        const body = result.body as { received_bytes?: number; code?: string; message?: string } | null;
        if (result.status === 409) {
          // The server holds a different offset (a retried chunk landed, or the
          // page resumed elsewhere). Trust the server and continue from there
          // instead of guessing: it is the owner of the byte count.
          const confirmed = typeof body?.received_bytes === 'number' ? body.received_bytes : null;
          if (confirmed === null) throw new ArchiveUploadError('offset_mismatch');
          offset = confirmed;
          displayed = Math.max(displayed, offset);
          meter.record(Date.now(), offset);
          emit('uploading', offset, true);
          break;
        }
        if (result.status < 200 || result.status >= 300) {
          throw new ArchiveUploadError(body?.code || body?.message || `http_${result.status}`, body?.code ? body?.message || '' : '');
        }
        offset = typeof body?.received_bytes === 'number' ? body.received_bytes : end;
        displayed = Math.max(displayed, offset);
        meter.record(Date.now(), offset);
        emit('uploading', offset);
        break;
      }
    }

    emit('verifying', total);
    throwIfAborted();
    const completed = await fetcher(`${sessionPath(base, versionId, session.upload_id)}/complete`, {
      method: 'POST',
      credentials: 'same-origin',
      signal: options.signal,
    });
    if (!completed.ok) {
      const failure = await readError(completed);
      throw new ArchiveUploadError(failure.code, failure.message);
    }
    return (await completed.json()) as AuthorArchiveUploadResult;
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') {
      // Cancelling means "forget this file": the staged bytes go away, so a
      // later attempt starts clean instead of silently resuming someone who
      // already walked away.
      void cancelArchiveUpload(base, versionId, session.upload_id, fetcher);
    }
    throw error;
  }
}

/** Cancels a staged upload and frees its bytes; used when the author gives up. */
export async function cancelArchiveUpload(base: string, versionId: string, uploadId: string, fetcher: typeof fetch = fetch): Promise<void> {
  await fetcher(sessionPath(base, versionId, uploadId), { method: 'DELETE', credentials: 'same-origin' }).catch(() => undefined);
}
