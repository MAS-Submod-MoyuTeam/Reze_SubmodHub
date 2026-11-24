/**
 * 新建模组弹窗的「发行平台」分段。
 *
 * 这一块的文案是取舍说明而不是表单标签，常驻显示会把版面撑满，所以它收在
 * 分段右侧的问号里。这里钉住三件事：
 * - 默认是「全平台兼容」，问号在，说明收起（它回答「什么时候该改成按平台适配」）；
 * - 切到「按平台适配」后同一块面板换成好处与代价，问号的展开状态不丢；
 * - 再点一下收起。
 */
import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { AppContext, type AppContextType } from '../context/AppContext';
import { LangProvider } from '../i18n';
import { AuthorWorkbench } from './AuthorWorkbench';
import { createMockContext } from '../test/appContextMock';

function buttonByText(doc: Document, text: string): HTMLButtonElement {
  const found = [...doc.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === text);
  assert.ok(found, `找不到按钮「${text}」`);
  return found as HTMLButtonElement;
}

const HELP_LABEL = '发行平台的说明';

function mount() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    window: globals.window,
    document: globals.document,
    localStorage: globals.localStorage,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
    fetch: globals.fetch,
  };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.localStorage = dom.window.localStorage;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  // 打开工作台会读作者列表与标签目录；这里只断言表单，接口统一回空。
  globals.fetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [], groups: [] }), text: async () => '' });
  const win = dom.window as unknown as Record<string, unknown>;
  win.matchMedia = () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });

  const root = createRoot(dom.window.document.getElementById('root')!);
  const ctx = createMockContext({
    currentUser: { id: 'author_1', username: 'author', display_name: '作者', roles: ['author'] },
    hasRole: (role) => role === 'author',
  });

  return {
    doc: dom.window.document,
    saved,
    async paint() {
      await act(async () => {
        root.render(
          <AppContext.Provider value={ctx as AppContextType}>
            <LangProvider initialLang="zh">
              <AuthorWorkbench />
            </LangProvider>
          </AppContext.Provider>,
        );
      });
    },
    async click(text: string) {
      const el = buttonByText(dom.window.document, text);
      await act(async () => {
        el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      });
    },
    async clickElement(el: Element) {
      await act(async () => {
        el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      });
    },
    helpButton() {
      return dom.window.document.querySelector(`button[aria-label="${HELP_LABEL}"]`);
    },
    text() {
      return dom.window.document.body.textContent || '';
    },
    async dispose() {
      await act(async () => { root.unmount(); });
      dom.window.close();
    },
  };
}

test('发行平台的取舍说明默认收起，点问号才展开', { timeout: 60000 }, async () => {
  const app = mount();
  try {
    await app.paint();
    await app.click('新建模组草稿');
    await app.click('GitHub Releases');

    // 全平台兼容也带问号：它回答的是「什么时候该改成按平台适配」。
    assert.match(app.text(), /发行平台/);
    assert.ok(buttonByText(app.doc, '全平台兼容').getAttribute('aria-pressed') === 'true');
    const sharedHelp = app.helpButton();
    assert.ok(sharedHelp, '全平台兼容也应有问号');
    assert.equal(sharedHelp!.getAttribute('aria-expanded'), 'false');
    assert.doesNotMatch(app.text(), /你的模组全平台适配/);

    // 点开：全平台兼容给的是判断依据，不是取舍清单。
    await app.clickElement(sharedHelp!);
    assert.match(app.text(), /你的模组全平台适配，如果不同平台的文件不同，请选择按平台适配。/);
    assert.doesNotMatch(app.text(), /可为不同平台分发不同的适配文件/);

    // 切到按平台适配：同一块面板换成好处与代价，问号保持展开。
    await app.click('按平台适配');
    assert.ok(buttonByText(app.doc, '按平台适配').getAttribute('aria-pressed') === 'true');
    assert.match(app.text(), /好处：可为不同平台分发不同的适配文件。/);
    assert.match(app.text(), /代价：如果对应平台留空，则表示不兼容此平台。/);
    assert.doesNotMatch(app.text(), /你的模组全平台适配/);

    // 再点一次收起。
    await app.clickElement(app.helpButton()!);
    assert.equal(app.helpButton()!.getAttribute('aria-expanded'), 'false');
    assert.doesNotMatch(app.text(), /可为不同平台分发不同的适配文件/);
    assert.doesNotMatch(app.text(), /匹配不到时回退|整体跳过/);
  } finally {
    await app.dispose();
    const globals = globalThis as unknown as Record<string, unknown>;
    globals.window = app.saved.window;
    globals.document = app.saved.document;
    globals.localStorage = app.saved.localStorage;
    globals.IS_REACT_ACT_ENVIRONMENT = app.saved.IS_REACT_ACT_ENVIRONMENT;
    globals.fetch = app.saved.fetch;
  }
});
