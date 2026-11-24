import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { AppProvider } from '../context/AppContext';
import { ReviewerWorkbench } from './ReviewerWorkbench';

test('reviewer requests server pages, retries failures, and refreshes the last filtered page after approval', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const oldFetch = globalThis.fetch;
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  let rows = Array.from({ length: 12 }, (_, i) => ({ id: `s${i + 1}`, mod_id: `m${i}`, version_id: `v${i}`, author_id: 'author', state: 'ready_for_review', mod_title: `Mod ${i + 1}`, author_name: 'Author', version_str: '1.0.0', category: 'submod', created_at: '2026-10-21' }));
  const requests: string[] = [];
  let failList = false;
  let failAction = false;
  let releaseOld: (() => void) | undefined;
  let delayNext = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    requests.push(path);
    const url = new URL(path, 'http://localhost');
    if (url.pathname === '/api/v1/session') return Response.json({user:{id:'admin',username:'admin',display_name:'Admin'},roles:['admin'],csrf_token:'csrf'});
    if (['/api/v1/mods','/api/v1/author/mods','/api/v1/author/submissions'].includes(url.pathname)) return Response.json({items:[]});
    if (url.pathname.endsWith('/decision')) {
      if (failAction) return Response.json({code:'unavailable'}, {status:503});
      const id=url.pathname.split('/').at(-2);
      const decision=JSON.parse(String(init?.body)).decision;
      rows=rows.map(row=>row.id===id?{...row,state:decision==='approve'?'published':'rejected'}:row);
      return Response.json(rows.find(row=>row.id===id));
    }
    if (url.pathname.endsWith('/review/submissions')) {
      if (failList) return Response.json({ code: 'unavailable' }, { status: 503 });
      const size = Number(url.searchParams.get('page_size'));
      assert.ok(size > 0 && size <= 100);
      const state = url.searchParams.get('state');
      const filtered = rows.filter((row) => !state || row.state === state);
      const page = Math.min(Number(url.searchParams.get('page')), Math.max(1, Math.ceil(filtered.length / size)));
      const body = { items: filtered.slice((page - 1) * size, page * size), page, page_size: size, total: filtered.length, pending_count: rows.filter((row) => row.state === 'ready_for_review').length };
      // Ignore cancellation deliberately: the hook must still discard late results.
      if (delayNext) { delayNext = false; await new Promise<void>((resolve) => { releaseOld = resolve; }); }
      return Response.json(body);
    }
    if (url.pathname.endsWith('/review/audit')) return Response.json({ items: [], total: 43, page: Number(url.searchParams.get('page')), page_size: Number(url.searchParams.get('page_size')) });
    const row = rows.find((item) => url.pathname.endsWith('/' + item.id));
    if (row) return Response.json({ submission: row, mod: { summary: `Detail ${row.id}` }, version: { id: row.version_id, dependencies: [] }, scan_report: { files: [{ source: 'file.rpy', target: 'game/file.rpy', size: 12, sha256: 'hash', class: 'script' }] }, archive_availability: { shared: false, platforms: [] } });
    throw Error('unexpected request ' + path);
  }) as typeof fetch;
  const container = dom.window.document.getElementById('root')!;
  const root = createRoot(container);
  const settle = async () => { await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); }); };
  const button = (label: string, scope: Element = container) => {
    const found = Array.from(scope.querySelectorAll('button')).find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
    assert.ok(found, `missing button ${label}`);
    return found;
  };
  const click = async (label: string, scope?: Element) => { await act(async () => { button(label, scope).click(); }); await settle(); };
  const nav = () => container.querySelector('nav[aria-label="提交队列分页"]')!;
  try {
    await act(async () => { root.render(<AppProvider><ReviewerWorkbench /></AppProvider>); });
    await settle();
    assert.ok(requests.includes('/api/v1/review/submissions?page=1&page_size=10'));
    assert.equal(requests.includes('/api/v1/review/submissions'), false, 'provider must not fetch an unbounded review list');
    assert.equal(requests.some((path) => path.includes('/review/audit')), false, 'audit must load only when opened');
    assert.match(container.textContent!, /完整包文件树/);
    await click('下一页', nav());
    assert.match(container.querySelector('h2.text-base')!.textContent!, /Mod 11/);
    assert.ok(requests.includes('/api/v1/review/submissions?page=2&page_size=10'));
    await click('待处理');
    assert.match(nav().textContent!, /1 \/ 2 页/);
    await click('下一页', nav());
    failAction = true;
    await click('批准并发布');
    await act(async () => { container.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    assert.ok(container.querySelector('textarea'), 'failed decision keeps modal and reason');
    failAction = false;
    await act(async () => { container.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    await click('批准并发布');
    await act(async () => { container.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    assert.match(nav().textContent!, /1 \/ 1 页/);
    assert.match(container.querySelector('h2.text-base')!.textContent!, /Mod 1 /);

    failList = true;
    await click('已驳回');
    assert.match(container.querySelector('[role="alert"]')!.textContent!, /提交队列加载失败/);
    assert.equal(container.querySelector('h2.text-base'), null, 'old detail hidden on failed query');
    failList = false;
    await click('重试');
    assert.match(container.textContent!, /当前筛选下暂无提交/);

    delayNext = true;
    await click('全部');
    assert.ok(releaseOld);
    await click('已上线');
    assert.match(nav().textContent!, /共 2 条/);
    await act(async () => { releaseOld!(); });
    await settle();
    assert.match(nav().textContent!, /共 2 条/, 'old all-state response cannot overwrite published filter');
    await click('审核历史');
    const audit = container.querySelector('nav[aria-label="审计流水分页"]')!;
    await click('最后一页', audit);
    assert.ok(requests.includes('/api/v1/review/audit?page=3&page_size=20'));
  } finally {
    await act(async () => { root.unmount(); });
    t.mock.timers.reset();
    dom.window.close();
    Object.assign(globalThis, { window: oldWindow, document: oldDocument, fetch: oldFetch });
  }
});

// A per-platform version is one submission covering two builds. The reviewer has
// to be able to read each build's own report, otherwise the second platform is
// approved on evidence nobody looked at.
test('reviewer opens each platform report of a per-platform submission', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const oldFetch = globalThis.fetch;
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const row = { id: 's1', mod_id: 'm1', version_id: 'v1', author_id: 'author', state: 'ready_for_review', mod_title: '拆分平台模组', author_name: 'Author', version_str: '1.0.0', category: 'submod', created_at: '2026-10-21' };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const url = new URL(path, 'http://localhost');
    if (url.pathname === '/api/v1/session') return Response.json({ user: { id: 'admin', username: 'admin', display_name: 'Admin' }, roles: ['admin'], csrf_token: 'csrf' });
    if (['/api/v1/mods', '/api/v1/author/mods', '/api/v1/author/submissions'].includes(url.pathname)) return Response.json({ items: [] });
    if (url.pathname.endsWith('/review/submissions')) {
      return Response.json({ items: [row], page: 1, page_size: Number(url.searchParams.get('page_size')), total: 1, pending_count: 1 });
    }
    if (url.pathname.endsWith('/review/audit')) return Response.json({ items: [], total: 0, page: 1, page_size: 20 });
    if (url.pathname.endsWith('/' + row.id)) {
      return Response.json({
        submission: row,
        mod: { summary: '拆分平台说明' },
        version: {
          id: 'v1',
          dependencies: [],
          size_bytes: 0,
          sha256: '',
          platform_assets: [
            { platform: 'windows', size_bytes: 2048, sha256: 'w'.repeat(64) },
            { platform: 'android', size_bytes: 4096, sha256: 'a'.repeat(64) },
          ],
        },
        scan_report: { files: [{ source: 'windows.rpy', target: 'game/windows.rpy', size: 11, sha256: 'h1', class: 'script' }] },
        scan_reports: {
          'scan_v1-windows': { files: [{ source: 'windows.rpy', target: 'game/windows.rpy', size: 11, sha256: 'h1', class: 'script' }] },
          'scan_v1-android': { files: [{ source: 'android.rpy', target: 'game/android.rpy', size: 22, sha256: 'h2', class: 'script' }] },
        },
        archive_availability: { shared: false, platforms: ['windows', 'android'] },
      });
    }
    throw Error('unexpected request ' + path);
  }) as typeof fetch;
  const container = dom.window.document.getElementById('root')!;
  const root = createRoot(container);
  const settle = async () => { await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); }); };
  const platformTab = (label: string) => {
    const found = Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label);
    assert.ok(found, `missing platform tab ${label}`);
    return found;
  };
  try {
    await act(async () => { root.render(<AppProvider><ReviewerWorkbench /></AppProvider>); });
    await settle();
    assert.match(container.textContent!, /逐个平台核对报告/);
    assert.match(container.textContent!, /2048 bytes/, 'the chosen platform size replaces the empty version-wide size');
    assert.match(container.textContent!, /windows\.rpy/);
    assert.doesNotMatch(container.textContent!, /android\.rpy/, 'the other platform is not shown until it is selected');
    await act(async () => { platformTab('Android').click(); });
    await settle();
    assert.match(container.textContent!, /android\.rpy/);
    assert.match(container.textContent!, /4096 bytes/);
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    Object.assign(globalThis, { window: oldWindow, document: oldDocument, fetch: oldFetch });
  }
});

// Approving a package nobody opened is exactly what this workspace exists to
// prevent, so the reviewer has to be able to read the ZIP the submission would
// publish — and the server, not the page, decides whether those bytes exist.
async function mountReviewPage(options: {
  availability?: { shared: boolean; platforms: string[] };
  versionExtra?: Record<string, unknown>;
  scanReport?: Record<string, unknown>;
  fileDiffs?: Record<string, unknown>;
  baselineVersion?: Record<string, unknown>;
  scanReports?: Record<string, unknown>;
} = {}) {
  const availability = options.availability ?? { shared: false, platforms: [] };
  const versionExtra = options.versionExtra ?? {};
  const scanReport = options.scanReport ?? { files: [] };
  const fileDiffs = options.fileDiffs;
  const baselineVersion = options.baselineVersion;
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const oldFetch = globalThis.fetch;
  const mutableURL = URL as unknown as { createObjectURL?: (blob: Blob) => string; revokeObjectURL?: (url: string) => void };
  const oldCreate = mutableURL.createObjectURL;
  const oldRevoke = mutableURL.revokeObjectURL;
  const oldClick = dom.window.HTMLAnchorElement.prototype.click;
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const row = { id: 's1', mod_id: 'm1', version_id: 'v1', author_id: 'author', state: 'ready_for_review', mod_title: '待审模组', author_name: 'Author', version_str: '1.0.0', category: 'submod', created_at: '2026-10-21' };
  const archive = new TextEncoder().encode('PK-review-archive');
  const digest = bytesToHex(sha256(archive));
  const requests: string[] = [];
  const saved: Array<{ download: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    requests.push(path);
    const url = new URL(path, 'http://localhost');
    if (url.pathname === '/api/v1/session') return Response.json({ user: { id: 'admin', username: 'admin', display_name: 'Admin' }, roles: ['admin'], csrf_token: 'csrf' });
    if (['/api/v1/mods', '/api/v1/author/mods', '/api/v1/author/submissions'].includes(url.pathname)) return Response.json({ items: [] });
    if (url.pathname.endsWith('/review/submissions')) return Response.json({ items: [row], page: 1, page_size: 10, total: 1, pending_count: 1 });
    if (url.pathname.endsWith('/review/audit')) return Response.json({ items: [], total: 0, page: 1, page_size: 20 });
    if (url.pathname === '/api/v1/review/submissions/s1/archive') {
      return new Response(archive, { status: 200, headers: { 'Content-Type': 'application/zip', 'X-Archive-SHA256': digest, 'Content-Disposition': 'attachment; filename="m1_1.0.0.zip"' } });
    }
    if (url.pathname.endsWith('/s1')) {
      return Response.json({
        submission: row,
        mod: { summary: '待审说明' },
        version: { id: 'v1', dependencies: [], size_bytes: archive.length, sha256: digest, ...versionExtra },
        scan_report: scanReport,
        ...(options.scanReports ? { scan_reports: options.scanReports } : {}),
        ...(fileDiffs ? { file_diffs: fileDiffs } : {}),
        ...(baselineVersion ? { baseline_version: baselineVersion } : {}),
        archive_availability: availability,
      });
    }
    throw Error('unexpected request ' + path);
  }) as typeof fetch;
  mutableURL.createObjectURL = () => 'blob:review-archive';
  mutableURL.revokeObjectURL = () => undefined;
  dom.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { saved.push({ download: this.download }); };
  const container = dom.window.document.getElementById('root')!;
  const root = createRoot(container);
  const settle = async () => { await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); }); };
  await act(async () => { root.render(<AppProvider><ReviewerWorkbench /></AppProvider>); });
  await settle();
  return {
    container,
    requests,
    saved,
    settle,
    archiveButton: () => Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.includes('mod文件')),
    platformTab: (label: string) => Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label),
    restore: async () => {
      await act(async () => { root.unmount(); });
      dom.window.HTMLAnchorElement.prototype.click = oldClick;
      mutableURL.createObjectURL = oldCreate;
      mutableURL.revokeObjectURL = oldRevoke;
      dom.window.close();
      Object.assign(globalThis, { window: oldWindow, document: oldDocument, fetch: oldFetch });
    },
  };
}

test('administrator downloads the pending archive with a verified hash', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const harness = await mountReviewPage({ availability: { shared: true, platforms: [] } });
  try {
    const button = harness.archiveButton();
    assert.ok(button, 'the review page offers the archive download');
    assert.equal((button as HTMLButtonElement).disabled, false);
    assert.match((button as HTMLButtonElement).textContent!, /下载.*mod文件/);
    assert.doesNotMatch(harness.container.textContent!, /保存前按服务端记录核对大小与 SHA-256/);
    await act(async () => { (button as HTMLButtonElement).click(); });
    await harness.settle();
    assert.ok(harness.requests.includes('/api/v1/review/submissions/s1/archive'), 'the reviewed submission is downloaded');
    assert.deepEqual(harness.saved, [{ download: 'm1_1.0.0.zip' }], 'the server names the saved file');
  } finally {
    await harness.restore();
  }
});

test('review page does not offer a download the server cannot serve', async () => {
  const harness = await mountReviewPage({ availability: { shared: false, platforms: [] } });
  try {
    const button = harness.archiveButton() as HTMLButtonElement | undefined;
    assert.ok(button, 'the control is still shown so the state is explainable');
    assert.equal(button.disabled, true);
    assert.match(harness.container.textContent!, /服务端没有保留这个版本的归档字节/);
    await act(async () => { button.click(); });
    await harness.settle();
    assert.equal(harness.requests.some((path) => path.endsWith('/archive')), false, 'a disabled control must not request bytes');
    assert.equal(harness.saved.length, 0);
  } finally {
    await harness.restore();
  }
});

test('downloads the build whose report is on screen', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const harness = await mountReviewPage({
    availability: { shared: false, platforms: ['windows', 'android'] },
    versionExtra: { platform_assets: [{ platform: 'windows', size_bytes: 2048, sha256: 'w' }, { platform: 'android', size_bytes: 4096, sha256: 'a' }] },
  });
  try {
    const windows = harness.archiveButton() as HTMLButtonElement;
    assert.match(windows.textContent!, /Windows/, 'the default download is the build whose report is shown');
    await act(async () => { harness.platformTab('Android')!.click(); });
    await harness.settle();
    const android = harness.archiveButton() as HTMLButtonElement;
    assert.match(android.textContent!, /Android/);
    await act(async () => { android.click(); });
    await harness.settle();
    assert.ok(harness.requests.includes('/api/v1/review/submissions/s1/archive?platform=android'), 'the chosen build is the one downloaded');
    assert.equal(harness.saved.length, 1);
  } finally {
    await harness.restore();
  }
});

// The reviewer's job is a decision, not reading a file list: the per-file table is
// reference material and starts folded. The summary has to keep saying what is
// inside, otherwise folding would hide the only warning about native binaries.
test('package file tree starts folded and its summary still says what is inside', async () => {
  const harness = await mountReviewPage({
    scanReport: {
      files: [
        { source: 'game/script.rpy', target: 'game/script.rpy', size: 2048, sha256: 'a'.repeat(64), class: 'script' },
        { source: 'lib/native.dll', target: 'lib/native.dll', size: 4096, sha256: 'b'.repeat(64), class: 'binary' },
      ],
    },
  });
  try {
    const tree = Array.from(harness.container.querySelectorAll('details')).find((item) =>
      item.querySelector('summary')?.textContent?.includes('Package File Tree'),
    );
    assert.ok(tree, 'the file tree is a disclosure control');
    assert.equal(tree.open, false, 'the per-file table is folded by default');
    const summary = tree.querySelector('summary')!;
    assert.match(summary.textContent!, /共 2 个目标映射文件/);
    assert.match(summary.textContent!, /1 个原生二进制/);
    assert.match(summary.textContent!, /展开逐文件哈希与诊断/);
    // Folding the table must not fold the conclusion that a native binary is inside.
    assert.match(harness.container.textContent!, /包含原生执行模块/);
    assert.match(harness.container.textContent!, /Sprite 礼物名与注册冲突校验/);
    assert.deepEqual(
      Array.from(tree.querySelectorAll('th')).map((cell) => cell.textContent),
      ['归档内路径 (Source Path)', '安装目标 (Target Path)', '类型', '大小', 'SHA-256', '静态诊断'],
    );
    assert.equal(tree.querySelector('td[title]')?.getAttribute('title'), 'a'.repeat(64), 'the full hash is one hover away');
  } finally {
    await harness.restore();
  }
});

// The giftname verdict is the reviewer's decision input, so folding must keep it
// in the summary; only the registration list is hidden behind the disclosure.
test('giftname conflict check starts folded but keeps its verdict in the summary', async () => {
  const harness = await mountReviewPage({
    scanReport: {
      derived: [{ target: 'gift_custom_outfit_daily' }],
      conflicts: [{ kind: 'giftname', value: 'gift_custom_outfit_daily', first: 'mods/a/a.rpy', second: 'mods/b/b.rpy' }],
    },
  });
  try {
    const card = Array.from(harness.container.querySelectorAll('details')).find((item) =>
      item.querySelector('summary')?.textContent?.includes('Sprite 礼物名与注册冲突校验'),
    );
    assert.ok(card, 'the conflict check is a disclosure control');
    assert.equal(card.open, false, 'the conflict check is folded by default');
    assert.match(card.querySelector('summary')!.textContent!, /检出 1 项注册\/覆盖冲突/);
    assert.doesNotMatch(card.querySelector('summary')!.textContent!, /未检测到重复注册冲突/);
  } finally {
    await harness.restore();
  }
});

test('giftname card reports a conflict instead of claiming a clean scan', async () => {
  const harness = await mountReviewPage({
    scanReport: {
      files: [{ source: 'game/script.rpy', target: 'game/script.rpy', size: 2048, sha256: 'a'.repeat(64), class: 'script' }],
      derived: [{ target: 'gift_custom_outfit_daily' }],
      conflicts: [{ kind: 'giftname', value: 'gift_custom_outfit_daily', first: 'mods/a/a.rpy', second: 'mods/b/b.rpy' }],
    },
  });
  try {
    assert.match(harness.container.textContent!, /检出高危阻断项/);
    assert.match(harness.container.textContent!, /登记衍生礼物/);
    assert.match(harness.container.textContent!, /检出 1 项注册\/覆盖冲突/);
    assert.doesNotMatch(harness.container.textContent!, /未检测到重复注册冲突/);
  } finally {
    await harness.restore();
  }
});

// The summary line used to restate the submitted build's own file count, so a
// build that dropped one script and rewrote another read exactly like one that
// only added a translation file. What a reviewer decides on is the difference
// against the previous version.
test('file changes compare against the previous version instead of restating the file count', async () => {
  const harness = await mountReviewPage({
    scanReport: {
      files: [
        { source: 'a.rpy', target: 'game/Submods/mod/a.rpy', size: 2048, sha256: 'a2'.repeat(32), class: 'script' },
        { source: 'new.rpy', target: 'game/Submods/mod/new.rpy', size: 512, sha256: 'c'.repeat(64), class: 'script' },
      ],
    },
    baselineVersion: { id: 'v0', version: '1.0.0' },
    fileDiffs: {
      scan_v1: {
        baseline_version_id: 'v0',
        baseline_version: '1.0.0',
        added: [{ source: 'new.rpy', target: 'game/Submods/mod/new.rpy', class: 'script', size: 512 }],
        removed: [{ source: 'gone.rpy', target: 'game/Submods/mod/gone.rpy', class: 'script', size: 64 }],
        modified: [{ source: 'a.rpy', target: 'game/Submods/mod/a.rpy', class: 'script', size: 2048, previous_size: 1024, previous_sha256: 'a1'.repeat(32) }],
      },
    },
  });
  try {
    const text = harness.container.textContent!;
    assert.match(text, /文件变化（对比上一版本）/, 'the heading says what is being compared');
    assert.match(text, /基线版本 1\.0\.0/);
    assert.match(text, /新增 1 个；删除 1 个；修改 1 个/);
    assert.match(text, /game\/Submods\/mod\/new\.rpy/);
    assert.match(text, /game\/Submods\/mod\/gone\.rpy/, 'a dropped file is reported');
    assert.match(text, /game\/Submods\/mod\/a\.rpy/);
    assert.match(text, /1\.0 KB → 2\.0 KB/, 'the modified row shows what the size became');
    assert.doesNotMatch(text, /个文件；不支持路径/, 'the old file-count line is gone');
  } finally {
    await harness.restore();
  }
});

// "No rows" has three different meanings and the page must not collapse them: a
// first release, an unchanged build, and a build whose baseline report was
// retired all produce an empty list.
test('file changes distinguish a first release from an unchanged build and a missing baseline', async () => {
  const firstRelease = await mountReviewPage({
    fileDiffs: { scan_v1: { added: [], removed: [], modified: [] } },
  });
  try {
    assert.match(firstRelease.container.textContent!, /首个版本：没有可对比的历史版本/);
    assert.doesNotMatch(firstRelease.container.textContent!, /完全一致/);
  } finally {
    await firstRelease.restore();
  }

  const unchanged = await mountReviewPage({
    fileDiffs: { scan_v1: { baseline_version_id: 'v0', baseline_version: '1.0.0', added: [], removed: [], modified: [] } },
  });
  try {
    assert.match(unchanged.container.textContent!, /与 1\.0\.0 相比，安装目标与文件内容完全一致/);
    assert.equal(unchanged.container.querySelector('[data-diff-state="unchanged"]') !== null, true);
  } finally {
    await unchanged.restore();
  }

  const retiredBaseline = await mountReviewPage({
    fileDiffs: { scan_v1: { baseline_version_id: 'v0', baseline_version: '1.0.0', baseline_report_missing: true, added: [], removed: [], modified: [] } },
  });
  try {
    const text = retiredBaseline.container.textContent!;
    assert.match(text, /基线版本 1\.0\.0 的扫描报告已不在服务端/);
    assert.doesNotMatch(text, /完全一致/, 'a missing baseline must not read as "nothing changed"');
  } finally {
    await retiredBaseline.restore();
  }
});
