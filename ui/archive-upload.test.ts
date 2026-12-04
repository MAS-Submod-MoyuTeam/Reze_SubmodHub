import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uploadArchiveResumable, ArchiveUploadError, fetchChunkSender, type ArchiveUploadProgress, type ChunkSender } from './archive-upload';

/**
 * The resumable upload client is what makes the workbench dialog honest: it
 * walks server-owned chunks and reports the byte count the server confirmed.
 * These tests pin the three behaviours the dialog depends on — real progress,
 * resuming from the server's offset, and a cancel that frees the staged bytes.
 */

const BODY = new Uint8Array(24).map((_, index) => index);

function makeFile(size = BODY.length, name = 'Mod.zip') {
  return { name, size, slice: (start: number, end: number) => ({ start, end, bytes: BODY.slice(start, end) }) } as unknown as File;
}

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/** A fake server that stores chunks exactly like the real endpoints do. */
function fakeServer(options: { chunkSize?: number; failOnceAt?: number } = {}) {
  const chunkSize = options.chunkSize ?? 8;
  const state = {
    received: 0,
    uploadId: 'up_1',
    calls: [] as Call[],
    completes: 0,
    deletes: 0,
    putAttempts: 0,
    resyncOnce: false,
  };

  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    state.calls.push({ url, method, body: init?.body });
    if (method === 'POST' && url.endsWith('/uploads')) {
      return Response.json({ upload_id: state.uploadId, size_bytes: BODY.length, received_bytes: state.received, chunk_size: chunkSize }, { status: state.received > 0 ? 200 : 201 });
    }
    if (method === 'PUT') {
      state.putAttempts += 1;
      if (options.failOnceAt !== undefined && state.putAttempts === options.failOnceAt) {
        throw new TypeError('network down');
      }
      const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
      if (state.resyncOnce) {
        state.resyncOnce = false;
        return Response.json({ code: 'offset_mismatch', received_bytes: state.received, size_bytes: BODY.length }, { status: 409 });
      }
      if (offset !== state.received) {
        return Response.json({ code: 'offset_mismatch', received_bytes: state.received, size_bytes: BODY.length }, { status: 409 });
      }
      const chunk = (init?.body as { bytes: Uint8Array }).bytes;
      state.received += chunk.length;
      return Response.json({ upload_id: state.uploadId, size_bytes: BODY.length, received_bytes: state.received, chunk_size: chunkSize });
    }
    if (method === 'POST' && url.endsWith('/complete')) {
      state.completes += 1;
      return Response.json({ version_id: 'v1', version: '1.0.0', state: 'uploaded', size_bytes: BODY.length, sha256: 'abc' }, { status: 201 });
    }
    if (method === 'DELETE') {
      state.deletes += 1;
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected ${method} ${url}`);
  }) as unknown as typeof fetch;

  return { fetcher, state };
}

test('reports the bytes the server stored, chunk by chunk', async () => {
  const { fetcher, state } = fakeServer({ chunkSize: 8 });
  const events: ArchiveUploadProgress[] = [];
  const result = await uploadArchiveResumable('/api/v1', 'v1', makeFile(), {
    fetcher,
    onProgress: (progress) => events.push(progress),
  });

  assert.equal(result.state, 'uploaded');
  assert.equal(state.received, BODY.length);
  assert.equal(state.completes, 1);

  // Progress is monotonic and ends at the exact file size, never above it.
  const uploads = events.filter((event) => event.phase === 'uploading');
  assert.ok(uploads.length >= 4, `expected one event per chunk, got ${uploads.length}`);
  const bytes = uploads.map((event) => event.uploaded);
  assert.deepEqual(bytes, [...bytes].sort((a, b) => a - b));
  assert.equal(bytes[bytes.length - 1], BODY.length);
  assert.equal(events[0].phase, 'preparing');
  assert.equal(events[events.length - 1].phase, 'verifying');
  // The percentage is floored, so "100%" only appears once the whole file landed.
  assert.equal(uploads[uploads.length - 1].percent, 100);
});

test('resumes a previous attempt at the offset the server reports', async () => {
  const { fetcher, state } = fakeServer({ chunkSize: 8 });
  state.received = 8;
  const events: ArchiveUploadProgress[] = [];

  await uploadArchiveResumable('/api/v1', 'v1', makeFile(), { fetcher, onProgress: (event) => events.push(event) });

  const firstPut = state.calls.find((call) => call.method === 'PUT');
  assert.ok(firstPut, 'expected a chunk request');
  assert.match(String(firstPut.url), /offset=8$/);
  const firstUploading = events.find((event) => event.phase === 'uploading');
  assert.equal(firstUploading?.uploaded, 8);
  assert.equal(firstUploading?.resuming, true);
  assert.equal(state.received, BODY.length);
});

test('resyncs instead of guessing when the server holds another offset', async () => {
  const { fetcher, state } = fakeServer({ chunkSize: 8 });
  state.resyncOnce = true;
  // The first attempt is refused with the true offset; the client must follow it.
  state.received = 8;

  await uploadArchiveResumable('/api/v1', 'v1', makeFile(), { fetcher, retryDelayMs: 0 });

  assert.equal(state.received, BODY.length);
  assert.equal(state.completes, 1);
});

test('retries a dropped chunk instead of failing the whole upload', async () => {
  const { fetcher, state } = fakeServer({ chunkSize: 8, failOnceAt: 2 });
  await uploadArchiveResumable('/api/v1', 'v1', makeFile(), { fetcher, retryDelayMs: 0 });
  assert.equal(state.putAttempts, 4);
  assert.equal(state.received, BODY.length);
});

test('gives up on a chunk after the retry budget', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/uploads')) {
      return Response.json({ upload_id: 'up_1', size_bytes: BODY.length, received_bytes: 0, chunk_size: 8 });
    }
    if (init?.method === 'PUT') throw new TypeError('network down');
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error('unexpected');
  }) as unknown as typeof fetch;

  await assert.rejects(
    () => uploadArchiveResumable('/api/v1', 'v1', makeFile(), { fetcher, chunkRetries: 1, retryDelayMs: 0 }),
    (error: unknown) => error instanceof ArchiveUploadError && error.code === 'upload_interrupted',
  );
});

test('cancelling aborts the transfer and discards the staged bytes', async () => {
  const { fetcher, state } = fakeServer({ chunkSize: 8 });
  const controller = new AbortController();
  const events: ArchiveUploadProgress[] = [];

  const upload = uploadArchiveResumable('/api/v1', 'v1', makeFile(), {
    fetcher,
    signal: controller.signal,
    onProgress: (event) => {
      events.push(event);
      if (event.phase === 'uploading' && event.uploaded === 8) controller.abort();
    },
  });

  await assert.rejects(upload, (error: unknown) => (error as Error).name === 'AbortError');
  // The session is deleted so a later attempt does not silently resume bytes the
  // author deliberately walked away from.
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(state.deletes, 1);
  assert.equal(state.completes, 0);
});

test('advances inside a chunk, not just at chunk boundaries', async () => {
  const { fetcher, state } = fakeServer({ chunkSize: 8 });
  const events: ArchiveUploadProgress[] = [];

  // A transport that reports partial progress, which is what XHR does while a
  // request is in flight. Boundary-only reporting would produce exactly
  // [0, 8, 16, 24]; cumulative reporting has to fill the gaps in between.
  const sendChunk: ChunkSender = async (url, chunk, { onBytes, signal }) => {
    const size = (chunk as unknown as { bytes: Uint8Array }).bytes.length;
    onBytes(2);
    onBytes(5);
    onBytes(7);
    const result = await fetchChunkSender(fetcher)(url, chunk, { offset: 0, onBytes: () => undefined, signal });
    onBytes(size);
    return result;
  };

  await uploadArchiveResumable('/api/v1', 'v1', makeFile(), {
    fetcher,
    sendChunk,
    progressIntervalMs: 0,
    onProgress: (event) => events.push(event),
  });

  const uploaded = events.filter((event) => event.phase === 'uploading').map((event) => event.uploaded);
  const boundaries = new Set([0, 8, 16, 24]);
  const inside = uploaded.filter((value) => !boundaries.has(value));
  assert.ok(inside.length >= 6, `期望片内进度事件，实际：${uploaded.join(',')}`);
  // Monotonic and never past the file size.
  assert.deepEqual(uploaded, [...uploaded].sort((a, b) => a - b));
  assert.equal(Math.max(...uploaded), BODY.length);
  // Percent keeps a decimal instead of rounding to a frozen whole number.
  const percents = events.filter((event) => event.phase === 'uploading').map((event) => event.percent);
  assert.ok(percents.some((percent) => !Number.isInteger(percent)), `期望出现小数百分比：${percents.join(',')}`);
  assert.equal(state.received, BODY.length);
});

test('把服务端的拒绝原因原样带出来，而不是一句笼统的"没被接受"', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/uploads')) {
      return Response.json({ upload_id: 'up_1', size_bytes: BODY.length, received_bytes: 0, chunk_size: 8 });
    }
    if (init?.method === 'PUT') {
      return Response.json({ upload_id: 'up_1', size_bytes: BODY.length, received_bytes: BODY.length, chunk_size: 8 });
    }
    if (init?.method === 'POST' && url.endsWith('/complete')) {
      return Response.json(
        { code: 'invalid_archive', message: 'archive rejected: archive has no installable MAS path; 1 unsupported entries: docs/readme.txt' },
        { status: 400 },
      );
    }
    throw new Error('unexpected ' + url);
  }) as unknown as typeof fetch;

  await assert.rejects(
    () => uploadArchiveResumable('/api/v1', 'v1', makeFile(), { fetcher }),
    (error: unknown) =>
      error instanceof ArchiveUploadError &&
      error.code === 'invalid_archive' &&
      error.message === 'invalid_archive' &&
      error.detail.includes('no installable MAS path'),
  );
});
