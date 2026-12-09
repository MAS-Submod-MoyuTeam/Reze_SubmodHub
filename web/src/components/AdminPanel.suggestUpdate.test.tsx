/**
 * 建议更新卡片的交互契约。
 *
 * 与强制更新不同，这条策略只影响「提示与否」，所以测试关注的是**回填**与**提交**：
 *   1. 服务端存的是三种口径之一（未启用 / 指定版本 / 落后阈值），卡片要如实显示；
 *   2. 「按 1 / 1 / 10 填入」是唯一的快捷入口，点完必须同时改三个输入框并让保存可用；
 *   3. 关闭建议更新 = 一次把版本清空、三个阈值归零的提交。
 *
 * 这里同样只点按钮不敲键盘：jsdom + React 19 的 harness 里 onChange 特性探测退化
 * （模块加载时没有 window），派发 input/change 不会触发受控更新。
 */
import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot, type Root } from 'react-dom/client';

import { AppContext } from '../context/AppContext';
import { createMockContext } from '../test/appContextMock';
import { LangProvider } from '../i18n';
import { AdminPanel } from './AdminPanel';

interface SettingsShape {
  suggest_client_version: string;
  suggest_lag_major: number;
  suggest_lag_minor: number;
  suggest_lag_patch: number;
}

const settings = (overrides: Partial<SettingsShape> = {}) => ({
  github_proxy_template: '',
  github_token_configured: false,
  github_token_encrypted: false,
  github_sync_max_age: '1h0m0s',
  github_sync_max_age_locked: false,
  min_client_version: '',
  suggest_client_version: '',
  suggest_lag_major: 0,
  suggest_lag_minor: 0,
  suggest_lag_patch: 0,
  tag_catalog: [{ name: '工具', children: [] }],
  master_key_configured: false,
  revision: 4,
  ...overrides,
});

const nodesBody = { items: [], revision: 1, builtin_fallback: true, master_key_configured: false };

function installDom() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/setting' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = { window: globals.window, document: globals.document, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  return {
    dom,
    restore() {
      globals.window = saved.window;
      globals.document = saved.document;
      globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

function patchFetch(respond: () => unknown) {
  const original = globalThis.fetch;
  const patches: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url.endsWith('/session')) {
      return Response.json({ user: { id: 'flarum:1', username: 'admin', display_name: 'Admin' }, roles: ['admin'], csrf_token: 'csrf-test' });
    }
    if (url.endsWith('/admin/settings') && method === 'PATCH') {
      patches.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json(respond());
    }
    if (url.endsWith('/admin/settings')) return Response.json(respond());
    if (url.endsWith('/admin/download-nodes')) return Response.json(nodesBody);
    return Response.json({});
  }) as typeof fetch;
  return { patches, restore: () => { globalThis.fetch = original; } };
}

const settle = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  }
};

async function mountAdmin() {
  const { dom, restore } = installDom();
  const container = dom.window.document.getElementById('root')!;
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(
      <LangProvider initialLang="zh">
        <AppContext.Provider value={createMockContext({ hasRole: () => true })}>
          <AdminPanel />
        </AppContext.Provider>
      </LangProvider>
    );
  });
  await settle();
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((node) => (node.textContent || '').includes(label));
  return {
    container,
    input: (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!,
    button,
    async click(label: string) {
      const node = button(label);
      assert.ok(node, `找不到按钮：${label}`);
      await act(async () => {
        node!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      });
      await settle();
    },
    async unmount() {
      await act(async () => root.unmount());
      restore();
    },
  };
}

test('按落后阈值配置时，徽标显示当前生效的三个数', async () => {
  const fetchState = patchFetch(() => settings({ suggest_lag_major: 1, suggest_lag_minor: 1, suggest_lag_patch: 10 }));
  const view = await mountAdmin();
  try {
    assert.match(view.container.textContent ?? '', /落后 1\/1\/10/);
    assert.equal(view.input('suggest-lag-major').value, '1');
    assert.equal(view.input('suggest-lag-minor').value, '1');
    assert.equal(view.input('suggest-lag-patch').value, '10');
    assert.equal(view.input('suggest-version-input').value, '');
    // 没有任何改动时不该能保存。
    assert.equal(view.button('保存建议策略')?.hasAttribute('disabled'), true);
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});

test('指定版本时只显示版本口径', async () => {
  const fetchState = patchFetch(() => settings({ suggest_client_version: '0.11.0', suggest_lag_patch: 10 }));
  const view = await mountAdmin();
  try {
    assert.match(view.container.textContent ?? '', /指定 v0\.11\.0/);
    assert.equal(view.input('suggest-version-input').value, '0.11.0');
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});

test('「按 1 / 1 / 10 填入」会同时改三个输入框，保存时按数字提交', async () => {
  let current = settings();
  const fetchState = patchFetch(() => current);
  const view = await mountAdmin();
  try {
    await view.click('按 1 / 1 / 10 填入');
    assert.equal(view.input('suggest-lag-major').value, '1');
    assert.equal(view.input('suggest-lag-patch').value, '10');

    current = settings({ suggest_lag_major: 1, suggest_lag_minor: 1, suggest_lag_patch: 10 });
    await view.click('保存建议策略');

    assert.equal(fetchState.patches.length, 1, '应当只有一次 PATCH');
    assert.deepEqual(fetchState.patches[0], {
      suggest_client_version: '',
      suggest_lag_major: 1,
      suggest_lag_minor: 1,
      suggest_lag_patch: 10,
      revision: 4,
    });
    assert.match(view.container.textContent ?? '', /落后 1\/1\/10/);
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});

test('关闭建议更新提交空版本与全零阈值', async () => {
  let current = settings({ suggest_client_version: '0.11.0' });
  const fetchState = patchFetch(() => current);
  const view = await mountAdmin();
  try {
    current = settings();
    await view.click('关闭建议更新');
    assert.deepEqual(fetchState.patches[0], {
      suggest_client_version: '',
      suggest_lag_major: 0,
      suggest_lag_minor: 0,
      suggest_lag_patch: 0,
      revision: 4,
    });
    assert.match(view.container.textContent ?? '', /未启用/);
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});
