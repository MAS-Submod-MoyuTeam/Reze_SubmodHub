import React, { act, useContext, useEffect, useRef } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { AppContext, AppProvider, type AppContextType } from './AppContext';
import { LangProvider } from '../i18n';
import type { ArchiveUploadProgress } from '../../../ui/archive-upload';

/**
 * 上传动作的接线契约。
 *
 * 弹窗能显示真实进度，前提是 `uploadArchiveAndScan` 真的走分片续传接口并把
 * 服务端确认的字节数转发出来；如果这里退回单次 multipart POST，界面会重新
 * 变成一条假进度条，而组件测试看不出来。所以钉住三件事：
 * - 第一跳是 `POST /uploads`（会话），不是 `POST /archive`；
 * - 每一片都按服务端给的 offset 追加，进度单调递增到文件大小；
 * - 失败可以继续（这里验证成功路径返回的 report 键）。
 */

const BYTES = 24;

function makeFile(): File {
  return new File([new Uint8Array(BYTES)], 'Mod.zip', { type: 'application/zip' });
}

function uploadFetcher(state: { received: number; calls: string[] }) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    state.calls.push(`${method} ${url}`);
    if (url.endsWith('/session')) {
      return Response.json({ user: { id: 'u1', display_name: '作者' }, roles: ['author'], csrf_token: 't' });
    }
    if (url.endsWith('/source-policy')) return Response.json({});
    if (url.includes('/mods')) return Response.json({ items: [], total: 0, page: 1, page_size: 20 });
    if (method === 'POST' && url.endsWith('/uploads')) {
      return Response.json({ upload_id: 'up_1', size_bytes: BYTES, received_bytes: state.received, chunk_size: 8 });
    }
    if (method === 'PUT') {
      state.received += 8;
      return Response.json({ upload_id: 'up_1', size_bytes: BYTES, received_bytes: state.received, chunk_size: 8 });
    }
    if (method === 'POST' && url.endsWith('/complete')) {
      return Response.json({ version_id: 'v1', version: '1.0.0', state: 'uploaded', size_bytes: BYTES, sha256: 'abc' });
    }
    throw new Error(`unexpected ${method} ${url}`);
  }) as unknown as typeof fetch;
}

function mount() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    window: globals.window,
    document: globals.document,
    localStorage: globals.localStorage,
    fetch: globals.fetch,
    File: globals.File,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.localStorage = dom.window.localStorage;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const win = dom.window as unknown as Record<string, unknown>;
  win.matchMedia = () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });

  const state = { received: 0, calls: [] as string[] };
  globals.fetch = uploadFetcher(state);
  const progress: ArchiveUploadProgress[] = [];
  let reportId = '';
  let failure = '';

  // 只跑一次：context 值每次渲染都是新对象，按它做依赖会把上传重复触发成死循环。
  function Harness() {
    const app = useContext(AppContext) as AppContextType;
    const started = useRef(false);
    useEffect(() => {
      if (started.current) return;
      started.current = true;
      void app.uploadArchiveAndScan('v1', makeFile(), undefined, (event) => progress.push(event))
        .then((id) => { reportId = id; })
        .catch((error: Error) => { failure = error.message; });
    }, [app]);
    return null;
  }

  const root = createRoot(dom.window.document.getElementById('root')!);

  return {
    state,
    progress,
    get reportId() { return reportId; },
    get failure() { return failure; },
    async paint() {
      await act(async () => {
        root.render(
          <AppProvider>
            <LangProvider initialLang="zh">
              <Harness />
            </LangProvider>
          </AppProvider>,
        );
      });
      // 上传是异步的：让出几轮微任务，等所有分片与 complete 落地。
      for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    },
    async dispose() {
      await act(async () => { root.unmount(); });
      // 成功上传会弹一条 toast，而 toast 自己在 4500ms 后清理；全局 window 一旦
      // 提前还原，那个定时器回调就会在真实环境下炸成「读不到 event」的异步错误，
      // 被 node:test 记为测试失败。等过 toast 生命周期再还原，测试才与实现解耦。
      await new Promise((resolve) => setTimeout(resolve, 5000));
      globals.window = saved.window;
      globals.document = saved.document;
      globals.localStorage = saved.localStorage;
      globals.fetch = saved.fetch;
      globals.File = saved.File;
      globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

test('上传走分片续传接口，并把服务端字节数转成进度', async () => {
  const app = mount();
  try {
    await app.paint();
    assert.equal(app.failure, '', `上传失败：${app.failure}`);
    assert.equal(app.reportId, 'scan_v1');
    assert.equal(app.state.received, BYTES);

    const uploadCalls = app.state.calls.filter((call) => call.includes('/uploads'));
    assert.ok(uploadCalls.length >= 4, `期望会话 + 多片 + complete，实际：${uploadCalls.join(', ')}`);
    assert.equal(uploadCalls[0], 'POST /api/v1/author/versions/v1/uploads');
    // 单次 multipart 上传会让弹窗失去进度，必须确认它没有出现。
    assert.equal(app.state.calls.some((call) => call.startsWith('POST') && call.includes('/archive')), false);
    assert.ok(uploadCalls.some((call) => call.includes('?offset=8')));
    assert.ok(uploadCalls.some((call) => call.includes('/complete')));

    const uploaded = app.progress.filter((event) => event.phase === 'uploading').map((event) => event.uploaded);
    assert.deepEqual(uploaded, [...uploaded].sort((a, b) => a - b));
    assert.equal(uploaded[uploaded.length - 1], BYTES);
    assert.equal(app.progress[app.progress.length - 1].phase, 'verifying');
  } finally {
    await app.dispose();
  }
});
