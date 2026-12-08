/**
 * 强制更新卡片的交互契约。
 *
 * 这条设置与其它设置不同：写错一个数字，所有旧客户端都会被挡在一张跳不过的窗口后面。
 * 所以这里锁三件事：
 *   1. 服务端存的是规范化后的值，页面回填的是「服务端说的那个值」，不能是输入框里
 *      自己记着的字符串；
 *   2. 关闭强制更新只提交这一个字段，并带上当前 revision —— 与其它卡片共用同一条
 *      PATCH 契约；
 *   3. 被别人抢先改过（409）时停在可恢复的冲突提示上，而不是静默失败。
 *
 * 这里点按钮而不是「往输入框里打字」：本仓库的 jsdom + React 19 harness 在模块加载
 * 时 `window` 还不存在，React 的 onChange 特性探测因此退化，派发 input/change 不会
 * 触发 onChange。输入框的受控更新由 React 自身保证，测试改为覆盖点击链路。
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

const baseSettings = (minClientVersion: string) => ({
  github_proxy_template: '',
  github_token_configured: false,
  github_token_encrypted: false,
  github_sync_max_age: '1h0m0s',
  github_sync_max_age_locked: false,
  min_client_version: minClientVersion,
  tag_catalog: [{ name: '工具', children: [] }],
  master_key_configured: false,
  revision: 3,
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

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/** 记录每次请求；PATCH 设置时按 `patchResponse` 返回成功或冲突。 */
function patchFetch(settings: () => unknown, patchResponse?: () => Response) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith('/session')) {
      return Response.json({ user: { id: 'flarum:1', username: 'admin', display_name: 'Admin' }, roles: ['admin'], csrf_token: 'csrf-test' });
    }
    if (url.endsWith('/admin/settings') && method === 'PATCH') {
      return patchResponse ? patchResponse() : Response.json(settings());
    }
    if (url.endsWith('/admin/settings')) return Response.json(settings());
    if (url.endsWith('/admin/download-nodes')) return Response.json(nodesBody);
    return Response.json({});
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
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
      </LangProvider>,
    );
  });
  await settle();
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((node) => (node.textContent || '').includes(label));
  return {
    dom,
    container,
    button,
    input: () => container.querySelector<HTMLInputElement>('#min-client-version-input')!,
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

test('已声明的阈值会回填到输入框，卡片显示当前生效值', async () => {
  const fetchState = patchFetch(() => baseSettings('0.10.20'));
  const view = await mountAdmin();
  try {
    assert.equal(view.input().value, '0.10.20');
    assert.match(view.container.textContent ?? '', /0\.10\.20/);
    // 已经生效时「关闭强制更新」才可点。
    assert.equal(view.button('关闭强制更新')?.hasAttribute('disabled'), false);
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});

test('未声明时显示未启用，关闭按钮不可点', async () => {
  const fetchState = patchFetch(() => baseSettings(''));
  const view = await mountAdmin();
  try {
    assert.equal(view.input().value, '');
    assert.match(view.container.textContent ?? '', /未启用/);
    assert.equal(view.button('关闭强制更新')?.hasAttribute('disabled'), true);
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});

test('关闭强制更新只提交这一个字段，并带上当前 revision', async () => {
  let current = '0.10.20';
  const fetchState = patchFetch(() => baseSettings(current));
  const view = await mountAdmin();
  try {
    assert.equal(view.input().value, '0.10.20');

    // 服务端把空串存成「关闭」；回包之后卡片必须自己变成未启用。
    current = '';
    await view.click('关闭强制更新');

    const patches = fetchState.calls.filter((call) => call.method === 'PATCH');
    assert.equal(patches.length, 1, '应当只有一次 PATCH');
    assert.deepEqual(patches[0].body, { min_client_version: '', revision: 3 });

    assert.equal(view.input().value, '');
    assert.match(view.container.textContent ?? '', /未启用/);
    assert.equal(view.button('关闭强制更新')?.hasAttribute('disabled'), true);
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});

test('revision 冲突时停在可恢复的提示上', async () => {
  const fetchState = patchFetch(
    () => baseSettings('0.10.20'),
    () => Response.json({ code: 'settings_conflict', message: 'settings revision conflict' }, { status: 409 })
  );
  const view = await mountAdmin();
  try {
    await view.click('关闭强制更新');
    assert.match(view.container.textContent ?? '', /设置已被其他管理员/);
    // 冲突态必须给一条恢复路径，而不是让用户自己去刷新页面。
    assert.ok(view.button('获取最新'));
    // 值没有被本地乐观更新掉：页面如实显示服务端仍然生效的阈值。
    assert.equal(view.input().value, '0.10.20');
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});
