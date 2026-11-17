/**
 * 管理页「多语言」标签的接线：读覆盖、按状态筛、改一行再保存。
 *
 * 这里走真实的点击事件而不是直接调内部函数：「只提交改过的键」和「删掉覆盖等于
 * 退回基线」都发生在组件内部状态里，直接调函数测不到接线是否真的接上了。
 * jsdom 里 React 的合成 `input` 只会到 `onInput`（不会触发 `onChange`），所以文本
 * 输入交给 `overrides.test.ts` 的纯函数覆盖，这里只驱动可点击的部分。
 */
import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { LangProvider } from '../i18n';
import { I18nSettings } from './I18nSettings';
import type { I18nAdminState } from '../../../ui/i18n-api';

const baseState: I18nAdminState = {
  revision: 7,
  default_language: 'zh',
  locales: ['zh', 'en'],
  overrides: { 'admin.tabI18n': { zh: '多语言' } },
  coverage: {
    mods_total: 4,
    mods_missing_english_summary: 2,
    tags_total: 6,
    tags_missing_english_name: 1,
    override_keys: 1,
  },
  override_bytes: 40,
  override_limit_bytes: 262144,
};

type Recorded = { url: string; method: string; body?: unknown; csrf?: string | null };

function mount(patched: I18nAdminState = baseState) {
  const records: Recorded[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    records.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      csrf: init?.headers ? new Headers(init.headers).get('X-CSRF-Token') : null,
    });
    if (url.endsWith('/session')) {
      return Response.json({
        user: { id: 'flarum:1', username: 'admin', display_name: 'Admin' },
        roles: ['admin'],
        csrf_token: 'csrf-token',
      });
    }
    if (url.endsWith('/admin/i18n')) {
      return Response.json(method === 'PATCH' ? { ...patched, revision: patched.revision + 1, overrides: {} } : patched);
    }
    if (url.endsWith('/i18n')) {
      return Response.json({
        revision: patched.revision,
        default_language: patched.default_language,
        locales: patched.locales,
        overrides: patched.overrides,
      });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  }) as typeof fetch;

  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    window: globals.window,
    document: globals.document,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(dom.window.document.getElementById('root')!);

  const toasts: Array<{ type: string; message: string }> = [];
  const savedStates: number[] = [];
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
      });
    }
  };

  return {
    dom,
    records,
    toasts,
    savedStates,
    async paint() {
      await act(async () => {
        root.render(
          <LangProvider initialLang="zh">
            <I18nSettings
              apiBase="/api/v1"
              revision={patched.revision}
              onSaved={(next) => savedStates.push(next.revision)}
              onConflict={() => toasts.push({ type: 'conflict', message: '' })}
              onToast={(type, message) => toasts.push({ type, message })}
            />
          </LangProvider>,
        );
      });
      await settle();
    },
    text() {
      return dom.window.document.body.textContent ?? '';
    },
    /** 找到某个键所在的行。 */
    row(key: string): HTMLElement | null {
      const codes = [...dom.window.document.querySelectorAll('li code')];
      const match = codes.find((code) => code.textContent === key);
      return (match?.closest('li') as HTMLElement) ?? null;
    },
    rows(): string[] {
      return [...dom.window.document.querySelectorAll('li code')].map((code) => code.textContent ?? '');
    },
    async click(label: string) {
      const button = [...dom.window.document.querySelectorAll('button')].find((candidate) =>
        (candidate.textContent ?? '').trim().startsWith(label),
      );
      assert.ok(button, `button starting with ${label} must exist`);
      await act(async () => {
        button.click();
      });
      await settle();
    },
    async restore() {
      await act(async () => {
        root.unmount();
      });
      globals.window = saved.window;
      globals.document = saved.document;
      globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
      globalThis.fetch = originalFetch;
    },
  };
}

test('统计、覆盖标记与内容欠账都显示出来', async () => {
  const view = mount();
  await view.paint();
  const text = view.text();
  assert.match(text, /已覆盖 1 条/);
  assert.match(text, /2\/4/);
  assert.match(text, /1\/6/);

  // 覆盖只落在 admin.tabI18n 上，按状态筛一下就能把它缩到唯一一行。
  await view.click('已覆盖');
  const row = view.row('admin.tabI18n');
  assert.ok(row);
  assert.match(row!.textContent ?? '', /使用基线/);
  await view.restore();
});

test('「已覆盖」筛选只剩覆盖过的键，「全部」恢复整页', async () => {
  const view = mount();
  await view.paint();
  assert.equal(view.rows().length, 20);

  await view.click('已覆盖');
  assert.deepEqual(view.rows(), ['admin.tabI18n']);

  await view.click('全部');
  assert.equal(view.rows().length, 20);
  await view.restore();
});

test('「使用基线」等于删除覆盖：保存请求带修订号、CSRF 与空值', async () => {
  const view = mount();
  await view.paint();
  await view.click('已覆盖');
  assert.ok(view.row('admin.tabI18n'));

  await view.click('使用基线');
  await view.click('保存 1 条');

  const patch = view.records.find((record) => record.method === 'PATCH');
  assert.ok(patch, '保存必须发出 PATCH');
  assert.equal(patch!.url, '/api/v1/admin/i18n');
  assert.equal(patch!.csrf, 'csrf-token');
  assert.deepEqual(patch!.body, {
    revision: 7,
    edits: [{ key: 'admin.tabI18n', values: {} }],
  });
  assert.deepEqual(view.savedStates, [8]);
  assert.equal(view.toasts.filter((toast) => toast.type === 'success').length, 1);
  await view.restore();
});

test('没有改动时保存按钮禁用，也不会发请求', async () => {
  const view = mount();
  await view.paint();
  const button = [...view.dom.window.document.querySelectorAll('button')].find((candidate) =>
    (candidate.textContent ?? '').includes('保存'),
  );
  assert.ok(button);
  assert.equal((button as HTMLButtonElement).disabled, true);
  assert.match(view.text(), /没有未保存的改动/);
  assert.equal(view.records.filter((record) => record.method === 'PATCH').length, 0);
  await view.restore();
});

test('存进去的覆盖占位符和基线不一致时，那一行立刻被标出来', async () => {
  // 历史数据可能早就写坏了：`{used} / {limit} KiB` 里两个占位符都没了。
  const view = mount({ ...baseState, overrides: { 'admin.i18nBudget': { zh: '没有占位符' } } });
  await view.paint();
  await view.click('已覆盖');
  const row = view.row('admin.i18nBudget');
  assert.ok(row);
  assert.match(row!.textContent ?? '', /占位符不一致/);
  const invalid = row!.querySelectorAll('textarea[aria-invalid="true"]');
  assert.equal(invalid.length, 1, '只有出问题的那一个语言字段该被标红');
  assert.match(view.text(), /缺少 \{limit\} \{used\}/);
  await view.restore();
});
test('导出把整张表交给浏览器，带上基线且不写库', async () => {
  const created: Blob[] = [];
  const scope = URL as unknown as Record<string, unknown>;
  const originalCreate = scope.createObjectURL;
  scope.createObjectURL = (blob: Blob) => {
    created.push(blob);
    return 'blob:mock';
  };
  scope.revokeObjectURL = () => {};
  const view = mount();
  try {
    await view.paint();
    await view.click('导出 JSON');
    assert.equal(created.length, 1, '导出应当只触发一次保存');
    const payload = JSON.parse(await created[0].text());
    assert.equal(payload.format, 'submodhub-i18n-overrides');
    assert.ok(payload.entries.length > 100, '导出的是整张表，不只是被改过的键');
    const row = payload.entries.find((entry: { key: string }) => entry.key === 'admin.tabI18n');
    assert.deepEqual(row.values, { zh: '多语言' }, '导出的是已保存的覆盖');
    assert.ok(row.baseline.zh, '导出要带基线原文，别人才能不看界面就翻译');
    assert.equal(
      view.records.some((record) => record.method === 'PATCH'),
      false,
      '导出不该写库',
    );
    assert.ok(view.toasts.some((toast) => toast.type === 'success' && toast.message.includes('已导出')));
  } finally {
    scope.createObjectURL = originalCreate;
    await view.restore();
  }
});

test('导入入口就位，未选文件时不写库', async () => {
  const view = mount();
  await view.paint();
  // 点了只是唤起隐藏的 file input；jsdom 里不会真的开对话框，也不该发请求
  await view.click('导入 JSON');
  assert.equal(view.records.some((record) => record.method === 'PATCH'), false);
  assert.equal(view.text().includes('确认导入译文'), false, '没有文件就不该出现确认条');
  await view.restore();
});
