/**
 * 首屏闸门的行为契约。
 *
 * 钉三件事：
 *  1. 登录态与覆盖文档落地之前，页面内容一个都不许渲染（挡住游客顶栏闪现）；
 *  2. 结果到手后的第一帧就是真实身份 + 覆盖译文（不是先基线再重排）；
 *  3. 登录态失败停在带重试的失败屏，重试真的会重新发请求。
 */
import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { BootGate } from './BootGate';
import { BOOT_SESSION_CODE, BootStateError, type CriticalState } from './criticalState';
import { LangProvider, useI18n } from '../i18n';
import type { Session } from '../../../ui/auth-api';

const SESSION: Session = {
  user: { id: 'u1', username: 'monika', display_name: 'Monika' },
  roles: ['author'],
  csrf_token: 'csrf-1',
};

const STATE: CriticalState = {
  session: SESSION,
  overrides: { 'header.catalog': { en: 'Mods (override)' } },
  overridesUnavailable: false,
};

/** 第一帧就按英文渲染，用来验证覆盖译文确实来自闸门，而不是后补的一次拉取。 */
function Probe({ state }: { state: CriticalState }) {
  const { t } = useI18n();
  return (
    <div data-testid="app">
      <span data-testid="user">{state.session.user?.display_name ?? 'guest'}</span>
      <span data-testid="label">{t('header.catalog')}</span>
    </div>
  );
}

function mount() {
  const dom = new JSDOM('<!doctype html><body><div id="boot-splash"></div><div id="root"></div></body>', {
    url: 'http://localhost/',
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    window: globals.window,
    document: globals.document,
    localStorage: globals.localStorage,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.localStorage = dom.window.localStorage;
  globals.IS_REACT_ACT_ENVIRONMENT = true;

  const pending: Array<{ resolve: (state: CriticalState) => void; reject: (error: unknown) => void }> = [];
  const load = () =>
    new Promise<CriticalState>((resolve, reject) => {
      pending.push({ resolve, reject });
    });

  const doc = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);

  return {
    doc,
    get attempts() {
      return pending.length;
    },
    /** index.html 里那份静态骨架：只有它带 `id`，React 那份只有 testid。 */
    staticSplash: () => doc.getElementById('boot-splash'),
    reactSplash: () => doc.querySelector('[data-testid="boot-splash"]'),
    app: () => doc.querySelector('[data-testid="app"]'),
    failure: () => doc.querySelector('[data-testid="boot-failure"]'),
    text: (selector: string) => doc.querySelector(selector)?.textContent ?? '',
    async paint() {
      await act(async () => {
        root.render(
          <BootGate load={load}>
            {(state) => (
              <LangProvider initialLang="en" initialOverrides={state.overrides}>
                <Probe state={state} />
              </LangProvider>
            )}
          </BootGate>,
        );
      });
    },
    async resolve(state: CriticalState = STATE) {
      await act(async () => {
        pending[pending.length - 1].resolve(state);
      });
    },
    async reject(error: unknown) {
      await act(async () => {
        pending[pending.length - 1].reject(error);
      });
    },
    async clickRetry() {
      const button = doc.querySelector('[data-testid="boot-failure"] button') as HTMLButtonElement | null;
      assert.ok(button, '失败屏必须有重试按钮');
      await act(async () => {
        button!.click();
      });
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

test('登录态与语言未确认前，页面内容不渲染', async () => {
  const h = mount();
  try {
    await h.paint();
    assert.equal(h.app(), null, '闸门打开前不该出现页面内容');
    // 静态骨架在 React 接管第一帧后就被撤掉，改由组件自己画同一张骨架。
    assert.equal(h.staticSplash(), null);
    assert.ok(h.reactSplash(), '加载画面必须一直在');
  } finally {
    await h.dispose();
  }
});

test('确认之后首帧就是真实身份与覆盖译文', async () => {
  const h = mount();
  try {
    await h.paint();
    await h.resolve();

    assert.equal(h.text('[data-testid="user"]'), 'Monika');
    // 英文覆盖来自闸门取到的覆盖文档：若 Provider 再自己拉一次，第一帧只会是基线 'Catalog'。
    assert.equal(h.text('[data-testid="label"]'), 'Mods (override)');
    assert.equal(h.reactSplash(), null, '内容渲染后骨架必须撤掉');
  } finally {
    await h.dispose();
  }
});

test('登录态失败停在失败屏，重试会重新发请求', async () => {
  const h = mount();
  try {
    await h.paint();
    await h.reject(new BootStateError(BOOT_SESSION_CODE));

    assert.equal(h.app(), null, '没确认身份就不能渲染页面内容');
    assert.equal(h.reactSplash(), null);
    assert.match(h.text('[data-testid="boot-failure"]'), new RegExp(BOOT_SESSION_CODE));

    await h.clickRetry();
    assert.equal(h.attempts, 2, '点重试必须真的再发一次首屏请求');
    assert.ok(h.reactSplash(), '重试期间显示加载画面');

    await h.resolve();
    assert.equal(h.text('[data-testid="user"]'), 'Monika');
  } finally {
    await h.dispose();
  }
});
