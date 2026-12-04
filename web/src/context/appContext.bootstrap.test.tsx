/**
 * 预取登录态的下游契约。
 *
 * 闸门把会话交给 `AppProvider` 之后，身份必须是**第一帧**的值：晚一次渲染，
 * 顶栏就会先画成「游客 + 登录按钮」，再换成用户名与「发布」标签。
 * 同时这里守住「不重复问」：`/session` 由闸门问一次，Provider 不该再问第二次。
 */
import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { AppProvider, useApp } from './AppContext';
import { LangProvider } from '../i18n';
import type { Session } from '../../../ui/auth-api';
import type { User } from '../types/submodhub';

const SESSION: Session = {
  user: { id: 'u1', username: 'monika', display_name: 'Monika' },
  roles: ['author'],
  csrf_token: 'csrf-1',
};

const GUEST: Session = { user: null, roles: [], csrf_token: '' };

function mount(initialSession: Session) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    window: globals.window,
    document: globals.document,
    localStorage: globals.localStorage,
    fetch: globals.fetch,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.localStorage = dom.window.localStorage;
  globals.IS_REACT_ACT_ENVIRONMENT = true;

  const calls: string[] = [];
  globals.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/source-policy')) return Response.json({});
    if (url.includes('/mods')) return Response.json({ items: [] });
    // 会话只该由闸门问：这里的失败态用来证明 Provider 没再问一次。
    if (url.endsWith('/session')) return new Response('', { status: 503 });
    throw new Error(`unexpected request: ${url}`);
  }) as unknown as typeof fetch;

  // 只在第一帧记录：之后的渲染是异步结果驱动的，不能再代表「首屏」。
  let firstUser: User | null | undefined;
  let firstHasAuthorRole: boolean | undefined;

  function Probe() {
    const app = useApp();
    if (firstUser === undefined) {
      firstUser = app.currentUser;
      firstHasAuthorRole = app.hasRole('author');
    }
    return <span data-testid="who">{app.currentUser?.display_name ?? 'guest'}</span>;
  }

  const doc = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);

  return {
    calls,
    get firstUser() {
      return firstUser;
    },
    get firstHasAuthorRole() {
      return firstHasAuthorRole;
    },
    text: () => doc.querySelector('[data-testid="who"]')?.textContent ?? '',
    async paint() {
      await act(async () => {
        root.render(
          <AppProvider initialSession={initialSession}>
            <LangProvider initialLang="zh">
              <Probe />
            </LangProvider>
          </AppProvider>,
        );
      });
      // 让目录与策略请求跑完，确认它们不会把身份改回去。
      for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
    },
    async dispose() {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globals, saved);
      dom.window.close();
    },
  };
}

test('预取的登录用户直接成为首帧身份，且不再问一次 /session', async () => {
  const h = mount(SESSION);
  try {
    await h.paint();
    assert.equal(h.firstUser?.display_name, 'Monika', '首帧就必须是真实用户');
    assert.equal(h.firstHasAuthorRole, true, '角色也要在首帧到位，否则「发布」标签会晚一拍出现');
    assert.equal(h.text(), 'Monika');
    assert.equal(h.calls.some((url) => url.endsWith('/session')), false);
  } finally {
    await h.dispose();
  }
});

test('预取结论是未登录时，首帧就是游客', async () => {
  const h = mount(GUEST);
  try {
    await h.paint();
    assert.equal(h.firstUser, null);
    assert.equal(h.firstHasAuthorRole, false);
    assert.equal(h.text(), 'guest');
    assert.equal(h.calls.some((url) => url.endsWith('/session')), false);
  } finally {
    await h.dispose();
  }
});
