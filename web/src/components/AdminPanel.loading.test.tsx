/**
 * 设置页的加载契约：卡在「正在加载配置…」的两个入口都要被这条测试守住。
 *
 * 1. 会话是异步到达的。直接落在 `/setting`（刷新、书签、分享链接）时，首帧
 *    `currentUser` 还是 null，`hasRole('admin')` 为 false；如果加载只跑一次并且
 *    被这个首帧挡掉，会话随后到达也不会再触发请求——界面就永远停在加载文案上。
 * 2. 请求本身没有上界。服务端被存储锁或数据库拖住时，promise 一直不 settle，
 *    错误态（带「重试」）永远不会出现。超时后必须落到失败态，而不是继续转圈。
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
import { setRequestTimeoutMs } from '../requestDeadline';

/** 把截止时间压到几十毫秒，让「永远不 settle」的请求在一次 tick 里就超时。 */
const TEST_TIMEOUT_MS = 60;

const settingsBody = {
  github_proxy_template: 'https://proxy.example/{url}',
  github_token_configured: false,
  github_token_encrypted: false,
  github_sync_max_age: '1h0m0s',
  github_sync_max_age_locked: false,
  tag_catalog: [{ name: '工具', children: [] }],
  master_key_configured: false,
  revision: 3,
};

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

/** 收集每一次真实发出的请求地址，并按路径返回固定响应。 */
function patchFetch(handler?: (url: string, init?: RequestInit) => Promise<Response> | undefined) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const custom = handler?.(url, init);
    if (custom) return custom;
    if (url.endsWith('/admin/settings')) return Response.json(settingsBody);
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

async function mount(admin: boolean) {
  const { dom, restore } = installDom();
  const container = dom.window.document.getElementById('root')!;
  const root: Root = createRoot(container);
  const render = async (isAdmin: boolean) => {
    await act(async () => {
      root.render(
        <LangProvider initialLang="zh">
          <AppContext.Provider value={createMockContext({ hasRole: () => isAdmin })}>
            <AdminPanel />
          </AppContext.Provider>
        </LangProvider>,
      );
    });
  };
  await render(admin);
  await settle();
  return {
    text: () => container.textContent ?? '',
    render,
    async unmount() {
      await act(async () => root.unmount());
      restore();
    },
  };
}

test('会话在挂载之后才确认管理员身份时，设置仍然会被请求', async () => {
  const fetchState = patchFetch();
  const view = await mount(false);
  try {
    // 首帧没有管理员身份：只有「访问受限」，不该有请求，也不该出现加载文案。
    assert.equal(fetchState.calls.filter((url) => url.endsWith('/admin/settings')).length, 0);
    assert.doesNotMatch(view.text(), /正在加载配置/);

    // 会话到达：身份变成管理员，同一个组件实例继续跑下去。
    await view.render(true);
    await settle();

    assert.equal(
      fetchState.calls.filter((url) => url.endsWith('/admin/settings')).length,
      1,
      '身份确认后必须发起一次设置请求',
    );
    assert.doesNotMatch(view.text(), /正在加载配置/);
    assert.match(view.text(), /proxy\.example/);
  } finally {
    await view.unmount();
    fetchState.restore();
  }
});

test('设置请求被卡住时报错而不是一直转圈', async () => {
  // 服务端被存储锁拖住：请求永远不 settle。
  setRequestTimeoutMs(TEST_TIMEOUT_MS);
  const fetchState = patchFetch((url) => {
    if (url.endsWith('/admin/settings')) return new Promise<Response>(() => {});
    return undefined;
  });
  const view = await mount(true);
  try {
    // 超时窗口之内请求还在飞；过了窗口必须落到失败态。
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, TEST_TIMEOUT_MS * 4));
    });
    await settle();
    assert.doesNotMatch(view.text(), /正在加载配置/, '超时后不该继续显示加载文案');
    assert.match(view.text(), /读取配置失败|超时/);
    assert.match(view.text(), /重新加载|重试/);
  } finally {
    await view.unmount();
    fetchState.restore();
    setRequestTimeoutMs(null);
  }
});