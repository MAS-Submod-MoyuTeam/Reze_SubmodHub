import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { AppContext, AppProvider, useApp } from '../context/AppContext';
import { ModDetailModal } from './ModDetailModal';
import { CatalogView } from './CatalogView';
import { ModSummary } from '../types/submodhub';
import { createMockContext, sampleMod, sampleVersion } from '../test/appContextMock';
import { MotionGlobalConfig } from 'motion/react';

// 这些用例跑在手写的 MockElement 假 DOM 上，没有 `Element.animate`。
// motion 会在 effect 里调用 WAAPI，抛错会打断 React 的更新，
// 让「请求失败后按钮恢复可用」这类断言看到过期状态。
// 关掉动画后 motion 只做状态管理，测的仍是原本要测的业务行为。
MotionGlobalConfig.skipAnimations = true;

// ---------------- DOM Helper for interactive tests ----------------
function setupMockDom() {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  class MockElement {
    nodeType = 1;
    tagName = 'DIV';
    nodeName = 'DIV';
    childNodes: any[] = [];
    _textContent?: string;
    disabled = false;
    get children(): any[] {
      return this.childNodes.filter((c: any) => c.nodeType === 1);
    }
    get textContent(): string {
      if (this._textContent !== undefined) return this._textContent;
      let text = '';
      for (const child of this.childNodes) {
        text += (child.textContent || '') + ' ';
      }
      return text.trim();
    }
    set textContent(val: string) {
      this._textContent = val;
      this.childNodes = [];
    }
    style: any = {};
    attributes: Record<string, string> = {};
    ownerDocument: any = null;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    parentNode: any = null;
    eventListeners: Record<string, Function[]> = {};

    appendChild(child: any) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) this.childNodes.splice(idx, 1);
      this.childNodes.push(child);
      child.parentNode = this;
      this._textContent = undefined;
      return child;
    }
    removeChild(child: any) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      this._textContent = undefined;
      return child;
    }
    insertBefore(newNode: any, refNode: any) {
      const existingIdx = this.childNodes.indexOf(newNode);
      if (existingIdx !== -1) this.childNodes.splice(existingIdx, 1);
      const idx = this.childNodes.indexOf(refNode);
      if (idx === -1) {
        this.childNodes.push(newNode);
      } else {
        this.childNodes.splice(idx, 0, newNode);
      }
      newNode.parentNode = this;
      this._textContent = undefined;
      return newNode;
    }
    addEventListener(event: string, handler: Function) {
      if (!this.eventListeners[event]) this.eventListeners[event] = [];
      this.eventListeners[event].push(handler);
    }
    removeEventListener(event: string, handler: Function) {
      if (this.eventListeners[event]) {
        this.eventListeners[event] = this.eventListeners[event].filter((h: any) => h !== handler);
      }
    }
    dispatchEvent(event: any) {
      event.target = this;
      event.currentTarget = this;
      let curr: any = this;
      while (curr) {
        const handlers = curr.eventListeners[event.type] || [];
        for (const h of handlers) {
          h.call(curr, event);
        }
        curr = curr.parentNode;
      }
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', bubbles: true, cancelable: true });
    }
    setAttribute(name: string, val: any) {
      this.attributes[name] = String(val);
      if (name === 'title') (this as any).title = String(val);
      if (name === 'disabled') this.disabled = true;
    }
    removeAttribute(name: string) {
      delete this.attributes[name];
      if (name === 'disabled') this.disabled = false;
    }
    getAttribute(name: string) {
      return this.attributes[name] ?? null;
    }
  }

  const doc: any = {
    nodeType: 9,
    nodeName: '#document',
    createElement(tag: string) {
      const el = new MockElement();
      el.tagName = tag.toUpperCase();
      el.nodeName = tag.toUpperCase();
      el.ownerDocument = doc;
      return el;
    },
    createElementNS(_ns: string, tag: string) { return this.createElement(tag); },
    createTextNode(text: string) {
      let val = text;
      return {
        nodeType: 3,
        nodeName: '#text',
        get textContent() { return val; },
        set textContent(v: string) { val = v; },
        get nodeValue() { return val; },
        set nodeValue(v: string) { val = v; },
        get data() { return val; },
        set data(v: string) { val = v; },
        ownerDocument: doc,
      };
    },
    createComment(text: string) { return { nodeType: 8, nodeName: '#comment', textContent: text, ownerDocument: doc }; },
    documentElement: new MockElement(),
    eventListeners: {} as Record<string, Function[]>,
    addEventListener(event: string, handler: Function) {
      if (!this.eventListeners[event]) this.eventListeners[event] = [];
      this.eventListeners[event].push(handler);
    },
    removeEventListener(event: string, handler: Function) {
      if (this.eventListeners[event]) {
        this.eventListeners[event] = (this.eventListeners[event] as Function[]).filter((h: any) => h !== handler);
      }
    },
    // 冒泡收尾阶段的监听（点菜单外收起、Esc 关闭）挂在 document 上，
    // 假 document 也得像真的一样把事件送到这些监听里。
    dispatchEvent(event: any) {
      for (const handler of this.eventListeners[event.type] || []) handler.call(this, event);
    },
  };
  (globalThis as any).HTMLIFrameElement = class {};
  (globalThis as any).Element = MockElement;
  (globalThis as any).window = {
    document: doc,
    HTMLIFrameElement: (globalThis as any).HTMLIFrameElement,
    Element: MockElement,
    addEventListener() {},
    removeEventListener() {},
    location: { origin: 'http://localhost:3000' },
    setTimeout: (fn: any, ms: any) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id: any) => globalThis.clearTimeout(id),
    setInterval: (fn: any, ms: any) => globalThis.setInterval(fn, ms),
    clearInterval: (id: any) => globalThis.clearInterval(id),
    // 默认「取消」：忘了给用例设预期时，动作不会真的往下走。
    confirm: () => false,
    prompt: () => null,
  };
  doc.defaultView = (globalThis as any).window;
  (globalThis as any).document = doc;

  return { doc, MockElement };
}

function findNodeByText(root: any, pattern: RegExp | string): any | null {
  const matches = (text: string) =>
    typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text);
  if (root.nodeType === 3 && typeof root.textContent === 'string' && matches(root.textContent)) {
    return root.parentNode;
  }
  // React may optimize a single string child by assigning element.textContent
  // directly instead of creating a text node.
  if (root.nodeType === 1 && root.childNodes.length === 0 && matches(root.textContent || '')) {
    return root;
  }
  for (const child of root.childNodes || []) {
    const found = findNodeByText(child, pattern);
    if (found) return found;
  }
  return null;
}

function findNodeByTestId(root: any, testId: string): any | null {
  if (root.nodeType === 1 && root.attributes?.['data-testid'] === testId) return root;
  for (const child of root.childNodes || []) {
    const found = findNodeByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

function findButtonByTestId(root: any, testId: string): any | null {
  const node = findNodeByTestId(root, testId);
  return node && node.tagName === 'BUTTON' ? node : null;
}

function findButtonByText(root: any, pattern: RegExp | string): any | null {
  if (root.tagName === 'BUTTON') {
    const text = root.textContent || '';
    if (typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text)) {
      return root;
    }
  }
  for (const child of root.childNodes || []) {
    const found = findButtonByText(child, pattern);
    if (found) return found;
  }
  return null;
}

// ---------------- Tests ----------------

/** 「操作」是入口而不是动作：它的内容要展开才看得见。 */
async function openActionsMenu(container: any): Promise<any> {
  const trigger = findButtonByTestId(container, 'detail-actions');
  assert.ok(trigger, 'detail header must expose the actions trigger');
  await act(async () => {
    trigger.click();
  });
  return findNodeByTestId(container, 'detail-actions-menu');
}

async function mountDetailModal(ctx: any, modId: string) {
  const { doc } = setupMockDom();
  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);
  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <ModDetailModal modId={modId} downloadVersionId={null} onClose={() => {}} />
      </AppContext.Provider>,
    );
  });
  return { container, root };
}

test('admin 的操作菜单里同时有「下架项目」与「下架此版本」', async () => {
  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [sampleMod],
    versions: [sampleVersion],
  });

  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );

  // 收起时只有入口：三个按钮不再各占一行挤在页脚和版本区。
  assert.match(markup, /操作/);
  assert.doesNotMatch(markup, /下架项目/);
  assert.doesNotMatch(markup, /下架此版本/);

  const { container, root } = await mountDetailModal(ctx, sampleMod.id);
  try {
    const menu = await openActionsMenu(container);
    assert.ok(menu, 'menu must open on click');
    assert.ok(findButtonByText(menu, /下架项目/), 'project-level takedown must be in the menu');
    assert.ok(findButtonByText(menu, /下架此版本/), 'version-level takedown must be in the menu');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

test('作者的操作菜单里有版本动作，但没有管理员限定的「下架项目」', async () => {
  const authorCtx = createMockContext({
    currentUser: { id: 'author_1', username: 'author', display_name: '原作者', roles: ['author'] },
    mods: [sampleMod],
    versions: [sampleVersion],
  });

  const authorView = await mountDetailModal(authorCtx, sampleMod.id);
  try {
    const menu = await openActionsMenu(authorView.container);
    assert.ok(menu, '作者同样需要这个入口');
    assert.equal(findButtonByText(menu, /下架项目/), null, '「下架项目」是管理员专属');
    assert.ok(findButtonByText(menu, /下架此版本/), '作者可以下架自己的版本');
  } finally {
    await act(async () => {
      authorView.root.unmount();
    });
  }

  // 匿名访客：一个动作都做不了，入口本身就不该出现。
  const visitorCtx = createMockContext({ currentUser: null, mods: [sampleMod], versions: [sampleVersion] });

  const visitorMarkup = renderToStaticMarkup(
    <AppContext.Provider value={visitorCtx}>
      <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );
  assert.doesNotMatch(visitorMarkup, /下架项目/);
  assert.doesNotMatch(visitorMarkup, /下架此版本/);
  assert.doesNotMatch(visitorMarkup, /detail-actions/, '访客没有可做的动作，入口本身就不出现');
});

test('别人的模组：普通作者没有入口；管理员保留「下架项目」', async () => {
  const otherMod = { ...sampleMod, author: { id: 'author_other', display_name: '别人' } };
  const plainAuthorCtx = createMockContext({
    currentUser: { id: 'author_1', username: 'author', display_name: '原作者', roles: ['author'] },
    mods: [otherMod],
    versions: [{ ...sampleVersion, mod_id: otherMod.id }],
  });

  const plainMarkup = renderToStaticMarkup(
    <AppContext.Provider value={plainAuthorCtx}>
      <ModDetailModal modId={otherMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );
  assert.doesNotMatch(plainMarkup, /操作/);

  const adminCtx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [otherMod],
    versions: [{ ...sampleVersion, mod_id: otherMod.id }],
  });

  const view = await mountDetailModal(adminCtx, otherMod.id);
  try {
    const menu = await openActionsMenu(view.container);
    assert.ok(findButtonByText(menu, /下架项目/), '管理员可以下架别人的项目');
    assert.ok(findButtonByText(menu, /下架此版本/), '管理员也可以下架别人的版本');
  } finally {
    await act(async () => {
      view.root.unmount();
    });
  }
});

test('已是下架状态的模组：菜单不再提供「下架项目」', async () => {
  const unpublishedMod = { ...sampleMod, is_published: false };
  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [unpublishedMod],
    versions: [sampleVersion],
  });

  const view = await mountDetailModal(ctx, unpublishedMod.id);
  try {
    const menu = await openActionsMenu(view.container);
    assert.equal(findButtonByText(menu, /下架项目/), null, '已下架的项目不该再出现这个动作');
    assert.ok(findButtonByText(menu, /下架此版本/), '版本动作仍然可用');
  } finally {
    await act(async () => {
      view.root.unmount();
    });
  }
});

test('没有版本的模组：管理员仍能从菜单下架项目', async () => {
  const noVersionsCtx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [sampleMod],
    versions: [],
  });

  const view = await mountDetailModal(noVersionsCtx, sampleMod.id);
  try {
    const menu = await openActionsMenu(view.container);
    assert.ok(findButtonByText(menu, /下架项目/), '项目级动作不依赖版本');
    assert.equal(findButtonByText(menu, /下架此版本/), null, '没有版本就没有版本动作');
  } finally {
    await act(async () => {
      view.root.unmount();
    });
  }

  // Spritepack 没有版本历史，只有项目级动作。
  const spritepackMod = { ...sampleMod, category: 'spritepack' as const };
  const spritepackCtx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [spritepackMod],
    versions: [],
  });

  const view2 = await mountDetailModal(spritepackCtx, spritepackMod.id);
  try {
    const menu = await openActionsMenu(view2.container);
    assert.ok(findButtonByText(menu, /下架项目/));
    assert.equal(findButtonByText(menu, /下架此版本/), null);
  } finally {
    await act(async () => {
      view2.root.unmount();
    });
  }
});

test('菜单展开后：按 Esc、点菜单外、再点一次入口都会收起', async () => {
  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [sampleMod],
    versions: [sampleVersion],
  });

  const { container, root } = await mountDetailModal(ctx, sampleMod.id);
  try {
    assert.ok(await openActionsMenu(container), 'menu must open');
    assert.equal(findButtonByTestId(container, 'detail-actions').getAttribute('aria-expanded'), 'true');

    await act(async () => {
      (globalThis as any).document.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
    });
    assert.equal(findNodeByTestId(container, 'detail-actions-menu'), null, 'Esc must close the menu');

    await openActionsMenu(container);
    await act(async () => {
      (globalThis as any).document.dispatchEvent({ type: 'mousedown', bubbles: true });
    });
    assert.equal(findNodeByTestId(container, 'detail-actions-menu'), null, '点菜单外必须收起');

    await openActionsMenu(container);
    await act(async () => {
      findButtonByTestId(container, 'detail-actions').click();
    });
    assert.equal(findNodeByTestId(container, 'detail-actions-menu'), null, '再点一次入口必须收起');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

test('点击菜单里的「下架项目」并取消确认：不发请求也不关弹层', async () => {
  const { doc } = setupMockDom();
  let unpublishCalled = false;
  let closeCalled = false;
  let confirmMessage = '';

  (globalThis as any).window.confirm = (msg: string) => {
    confirmMessage = msg;
    return false; // User cancels
  };

  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [sampleMod],
    versions: [sampleVersion],
    unpublishMod: async () => {
      unpublishCalled = true;
      return true;
    },
  });

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <ModDetailModal
          modId={sampleMod.id}
          downloadVersionId={null}
          onClose={() => { closeCalled = true; }}
        />
      </AppContext.Provider>
    );
  });

  const menu = await openActionsMenu(container);
  const btn = findButtonByText(menu, /下架项目/);
  assert.ok(btn, 'unpublish mod item should be found in the menu');

  await act(async () => {
    btn.click();
  });

  assert.match(confirmMessage, /测试模组标题/);
  assert.match(confirmMessage, /目录里不再显示/);
  assert.match(confirmMessage, /版本/);
  assert.match(confirmMessage, /保留/);
  assert.equal(unpublishCalled, false, 'unpublishMod should not be called when user cancels confirm');
  assert.equal(closeCalled, false, 'onClose should not be called when user cancels confirm');
  assert.equal(findNodeByTestId(container, 'detail-actions-menu'), null, '选中一项后菜单必须收起');

  await act(async () => {
    root.unmount();
  });
});

test('确认下架：进行中入口不可再点，成功关弹层、失败保留弹层并恢复入口', async () => {
  const { doc } = setupMockDom();
  let unpublishCallCount = 0;
  let closeCalled = false;
  let resolveUnpublish: ((val: boolean) => void) | null = null;

  (globalThis as any).window.confirm = () => true;

  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [sampleMod],
    versions: [sampleVersion],
    unpublishMod: async (modId: string) => {
      unpublishCallCount++;
      assert.equal(modId, sampleMod.id);
      return new Promise<boolean>((resolve) => {
        resolveUnpublish = resolve;
      });
    },
  });

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <ModDetailModal
          modId={sampleMod.id}
          downloadVersionId={null}
          onClose={() => { closeCalled = true; }}
        />
      </AppContext.Provider>
    );
  });

  const menu = await openActionsMenu(container);
  const item = findButtonByText(menu, /下架项目/);
  assert.ok(item);

  await act(async () => {
    item.click();
    await Promise.resolve();
  });

  // 进行中：入口就是进度唯一可见的地方（菜单已经收起）。
  const trigger = findButtonByTestId(container, 'detail-actions');
  assert.ok(trigger);
  assert.equal(trigger.disabled, true, 'entry must be disabled while the request is in flight');
  assert.match(trigger.textContent, /正在下架|处理中/);
  assert.equal(findNodeByTestId(container, 'detail-actions-menu'), null, 'in-flight must not allow reopening the menu');

  await act(async () => {
    trigger.click();
  });
  assert.equal(unpublishCallCount, 1, 'must not trigger duplicate request while in-flight');
  assert.equal(findNodeByTestId(container, 'detail-actions-menu'), null);

  // 失败：入口恢复可用，菜单可以重新打开重试。
  await act(async () => {
    resolveUnpublish!(false);
  });

  assert.equal(closeCalled, false, 'modal should NOT close on failure');
  assert.equal(findButtonByTestId(container, 'detail-actions').disabled, false, 'entry must be re-enabled after failure');
  assert.match(findButtonByTestId(container, 'detail-actions').textContent, /操作/);

  const retryMenu = await openActionsMenu(container);
  assert.ok(findButtonByText(retryMenu, /下架项目/), 'failure must leave the action retryable');

  // 成功：弹层关闭。
  await act(async () => {
    findButtonByText(retryMenu, /下架项目/).click();
    await Promise.resolve();
  });
  await act(async () => {
    resolveUnpublish!(true);
  });

  assert.equal(closeCalled, true, 'modal must close on success');

  await act(async () => {
    root.unmount();
  });
});

test('stale unpublish request of mod A does not close modal when user switches to mod B', async () => {
  const { doc } = setupMockDom();
  const modA: ModSummary = { ...sampleMod, id: 'mod_a', title: '模组 A' };
  const modB: ModSummary = { ...sampleMod, id: 'mod_b', title: '模组 B' };

  let resolveUnpublishA: ((ok: boolean) => void) | null = null;
  let closeCallCount = 0;

  (globalThis as any).window.confirm = () => true;

  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [modA, modB],
    versions: [
      { ...sampleVersion, mod_id: 'mod_a', id: 'v_a' },
      { ...sampleVersion, mod_id: 'mod_b', id: 'v_b' },
    ],
    unpublishMod: async (modId: string) => {
      if (modId === 'mod_a') {
        return new Promise<boolean>((resolve) => {
          resolveUnpublishA = resolve;
        });
      }
      return true;
    },
  });

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  // 1. Open modal for Mod A
  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <ModDetailModal
          modId="mod_a"
          downloadVersionId={null}
          onClose={() => { closeCallCount++; }}
        />
      </AppContext.Provider>
    );
  });

  // 2. Admin takes Mod A down (in-flight)
  const menuA = await openActionsMenu(container);
  const itemA = findButtonByText(menuA, /下架项目/);
  assert.ok(itemA);
  await act(async () => {
    itemA.click();
    await Promise.resolve();
  });
  assert.ok(resolveUnpublishA, 'unpublishMod for A should have been called');

  // 3. User closes A and switches to Mod B
  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <ModDetailModal
          modId="mod_b"
          downloadVersionId={null}
          onClose={() => { closeCallCount++; }}
        />
      </AppContext.Provider>
    );
  });

  // Reset close counter before resolving A
  closeCallCount = 0;

  // 4. Mod A's unpublish request completes with success
  await act(async () => {
    resolveUnpublishA!(true);
  });

  // 5. Assert that onClose was NOT called (Mod B remains open!)
  assert.equal(closeCallCount, 0, 'stale request of mod A must not call onClose for mod B');

  // 6. Mod B's entry must not inherit A's in-flight state.
  const triggerB = findButtonByTestId(container, 'detail-actions');
  assert.ok(triggerB, 'mod B must still expose the actions entry');
  assert.equal(triggerB.disabled, false, 'mod B entry must not inherit mod A in-flight state');
  const menuB = await openActionsMenu(container);
  assert.ok(findButtonByText(menuB, /下架项目/), 'mod B keeps its own project-level action');

  await act(async () => {
    root.unmount();
  });
});

test('stale unpublish request does not invoke onClose after modal unmounts', async () => {
  const { doc } = setupMockDom();
  let resolveUnpublish: ((ok: boolean) => void) | null = null;
  let closeCallCount = 0;

  (globalThis as any).window.confirm = () => true;

  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [sampleMod],
    versions: [sampleVersion],
    unpublishMod: async () => {
      return new Promise<boolean>((resolve) => {
        resolveUnpublish = resolve;
      });
    },
  });

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <ModDetailModal
          modId={sampleMod.id}
          downloadVersionId={null}
          onClose={() => { closeCallCount++; }}
        />
      </AppContext.Provider>
    );
  });

  const menu = await openActionsMenu(container);
  const item = findButtonByText(menu, /下架项目/);
  assert.ok(item);
  await act(async () => {
    item.click();
    await Promise.resolve();
  });

  // Unmount modal while request is still pending
  await act(async () => {
    root.unmount();
  });

  closeCallCount = 0;

  // Resolve pending request
  await act(async () => {
    resolveUnpublish!(true);
  });

  assert.equal(closeCallCount, 0, 'unmounted modal must not invoke onClose');
});

// ---------------- Integration Tests with real AppProvider ----------------

const FullIntegrationApp: React.FC = () => {
  const { detailModalModId, setDetailModalModId, toasts, mods } = useApp();
  return (
    <div>
      <CatalogView
        onSelectMod={(id) => setDetailModalModId(id)}
        onOpenDownloadModal={() => {}}
      />
      {detailModalModId && (
        <ModDetailModal
          modId={detailModalModId}
          downloadVersionId={null}
          onClose={() => setDetailModalModId(null)}
        />
      )}
      <div id="mods-state">
        {mods.map((mod) => `${mod.id}:${mod.is_published ? 'published' : 'unpublished'}`).join(',')}
      </div>
      <div id="toast-log">
        {toasts.map((t) => `[${t.type}]: ${t.message}`).join('; ')}
      </div>
    </div>
  );
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface CatalogFetchMock {
  restore: () => void;
  calls: string[];
}

// Minimal backend used by the real AppProvider integration tests. The catalog
// endpoints must match the exact response shapes consumed by ui/catalog-api.ts:
// GET /mods returns CatalogMod items, then each mod's published version is
// fetched individually, and /versions returns { items }.
function installCatalogFetchMock(handleUnpublish: (url: string) => Response): CatalogFetchMock {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    calls.push(`${method} ${url}`);
    const path = new URL(url, 'http://localhost').pathname;

    if (path === '/api/v1/session') {
      return jsonResponse({
        user: { id: 'admin_1', username: 'admin', display_name: '管理员' },
        roles: ['admin'],
        csrf_token: 'csrf_123',
      });
    }
    if (path === '/api/v1/mods/mod_test_1/images') {
      return jsonResponse({ items: [] });
    }
    if (path === '/api/v1/mods/mod_test_1/versions/v1') {
      return jsonResponse(sampleVersion);
    }
    if (path === '/api/v1/mods/mod_test_1/versions') {
      return jsonResponse({ items: [sampleVersion] });
    }
    if (path === '/api/v1/mods') {
      return jsonResponse({ items: [sampleMod] });
    }
    if (path === '/api/v1/author/mods/mod_test_1/unpublish') {
      return handleUnpublish(url);
    }
    if (path === '/api/v1/author/mods') {
      return jsonResponse({ items: [] });
    }
    if (path.startsWith('/api/v1/review/') || path === '/api/v1/author/submissions') {
      return jsonResponse({ items: [] });
    }
    return jsonResponse({});
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

async function waitForCondition(
  check: () => boolean,
  message: string,
  timeoutMs = 2000,
  describe?: () => string,
): Promise<void> {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > timeoutMs) {
      assert.fail(describe ? `${message} | ${describe()}` : message);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}


test('integration: real AppProvider unpublishMod updates mods state, closes modal, and removes card from CatalogView on API success', async () => {
  const { doc } = setupMockDom();
  const fetchMock = installCatalogFetchMock(() => jsonResponse({ id: 'mod_test_1', unpublished: true }));

  (globalThis as any).window.confirm = () => true;

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  try {
    // Mount real AppProvider with FullIntegrationApp
    await act(async () => {
      root.render(
        <AppProvider>
          <FullIntegrationApp />
        </AppProvider>
      );
    });

    // Wait for the real catalog fetch (mods + versions) to update context state
    await waitForCondition(
      () => Boolean(findNodeByText(container, 'mod_test_1:published')),
      'AppProvider should load the published catalog',
      2000,
      () => `text=${container.textContent}; calls=${fetchMock.calls.join(' | ')}`,
    );
    const modTitleNode = findNodeByText(container, '测试模组标题');
    assert.ok(modTitleNode, 'catalog should display the published mod card');

    // Click on the card to open ModDetailModal
    await act(async () => {
      modTitleNode.click();
      await Promise.resolve();
    });

    // ModDetailModal 打开后，「下架项目」在「操作」菜单里
    const actionsMenu = await openActionsMenu(container);
    assert.ok(actionsMenu, 'admin must be able to open the actions menu in the detail modal');
    const unpublishBtn = findButtonByText(actionsMenu, /下架项目/);
    assert.ok(unpublishBtn, 'admin must see "下架项目" inside the actions menu');

    // Click "下架项目" and execute real AppProvider.unpublishMod flow
    await act(async () => {
      unpublishBtn.click();
    });

    // 1. Verify real network request was sent
    assert.ok(
      fetchMock.calls.includes('POST /api/v1/author/mods/mod_test_1/unpublish'),
      `unpublish request must be sent, got: ${fetchMock.calls.join(' | ')}`,
    );

    // 2. Verify real context state flipped to unpublished
    await waitForCondition(
      () => Boolean(findNodeByText(container, 'mod_test_1:unpublished')),
      'AppProvider.mods must mark the mod as unpublished',
    );

    // 3. Verify modal closed
    assert.equal(findButtonByTestId(container, 'detail-actions'), null, 'detail modal must be closed after successful unpublish');

    // 4. Verify success toast was displayed by real AppProvider
    assert.ok(
      findNodeByText(container, /模组已下架，目录里不再显示；版本、ZIP 和详情图都还在/),
      'success toast must be shown',
    );

    // 5. Verify CatalogView immediately removed the card (filtered by is_published)
    assert.equal(findNodeByText(container, '测试模组标题'), null, 'card must disappear from CatalogView after unpublish');
  } finally {
    await act(async () => {
      root.unmount();
    });
    fetchMock.restore();
  }
});

test('integration: real AppProvider unpublishMod preserves is_published, keeps modal and CatalogView card, and shows toast on API error', async () => {
  const { doc } = setupMockDom();
  const fetchMock = installCatalogFetchMock(() =>
    jsonResponse({ code: 'storage_error', message: '磁盘故障，持久化被拒绝' }, 500),
  );

  (globalThis as any).window.confirm = () => true;

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  try {
    await act(async () => {
      root.render(
        <AppProvider>
          <FullIntegrationApp />
        </AppProvider>
      );
    });

    await waitForCondition(
      () => Boolean(findNodeByText(container, 'mod_test_1:published')),
      'AppProvider should load the published catalog',
      2000,
      () => `text=${container.textContent}; calls=${fetchMock.calls.join(' | ')}`,
    );
    const modTitleNode = findNodeByText(container, '测试模组标题');
    assert.ok(modTitleNode, 'catalog should display the published mod card');

    await act(async () => {
      modTitleNode.click();
      await Promise.resolve();
    });

    const actionsMenu = await openActionsMenu(container);
    const unpublishBtn = findButtonByText(actionsMenu, /下架项目/);
    assert.ok(unpublishBtn);

    // Click "下架项目", trigger API error 500
    await act(async () => {
      unpublishBtn.click();
    });

    // 1. Verify error toast was displayed and carried the server error code
    await waitForCondition(
      () => Boolean(findNodeByText(container, /模组下架失败/)),
      'error toast must be shown',
    );
    const toastNode = findNodeByText(container, /模组下架失败/);
    assert.ok(toastNode);
    assert.match(toastNode.textContent, /storage_error/);

    // 2. Verify real context state was NOT changed to unpublished
    assert.ok(
      findNodeByText(container, 'mod_test_1:published'),
      'AppProvider.mods must keep is_published true when unpublish fails',
    );
    assert.equal(findNodeByText(container, 'mod_test_1:unpublished'), null);

    // 3. Verify modal is NOT closed and the entry is usable again
    const actionsEntry = findButtonByTestId(container, 'detail-actions');
    assert.ok(actionsEntry, 'detail modal must remain open on failure');
    await waitForCondition(
      () => {
        const current = findButtonByTestId(container, 'detail-actions');
        return Boolean(current) && current.disabled === false;
      },
      'entry must be re-enabled after failure',
    );
    const retryMenu = await openActionsMenu(container);
    assert.ok(findButtonByText(retryMenu, /下架项目/), 'the action must stay retryable after a failure');

    // 4. Verify CatalogView still displays the card (state is_published was NOT changed to false)
    assert.ok(findNodeByText(container, '测试模组标题'), 'card must still be present in catalog when unpublish fails');
  } finally {
    await act(async () => {
      root.unmount();
    });
    fetchMock.restore();
  }
});

// ---------------- Catalog load failure is a state of its own ----------------

test('CatalogView: a failed catalog load shows a retry state, never the empty-result state', async () => {
  const { doc } = setupMockDom();

  let reloadCount = 0;
  const ctx = createMockContext({
    mods: [],
    versions: [],
    catalogError: 'fetch failed',
    reloadCatalog: async () => {
      reloadCount += 1;
    },
  });

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <CatalogView onSelectMod={() => {}} onOpenDownloadModal={() => {}} />
      </AppContext.Provider>,
    );
  });

  try {
    assert.ok(findNodeByText(container, /目录加载失败/), 'load failure state must be rendered');
    assert.ok(
      findNodeByText(container, /fetch failed/),
      'the failure state must carry the real error detail, not a generic network guess',
    );
    assert.equal(
      findNodeByText(container, /未找到匹配的模组/),
      null,
      // 自定义提示语里不能出现未转义的 `"`：整条提示一旦含引号，
      // Node 的断言库会去解析/申请一段提示缓冲区，直接抛 `Array buffer allocation failed`，
      // 把一个「断言失败」伪装成内存错误，掩盖真正的原因。
      'a failed load must not degrade into the no-results state',
    );

    const retryBtn = findButtonByText(container, /重新加载目录/);
    assert.ok(retryBtn, 'the failure state must offer a retry entry');
    await act(async () => {
      retryBtn.click();
    });
    assert.equal(reloadCount, 1, 'retry must call reloadCatalog');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

test('CatalogView: the refresh button reloads the catalog instead of faking a spinner', async () => {
  const { doc } = setupMockDom();

  let reloadCount = 0;
  const ctx = createMockContext({
    mods: [sampleMod],
    versions: [sampleVersion],
    catalogError: null,
    reloadCatalog: async () => {
      reloadCount += 1;
    },
  });

  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  await act(async () => {
    root.render(
      <AppContext.Provider value={ctx}>
        <CatalogView onSelectMod={() => {}} onOpenDownloadModal={() => {}} />
      </AppContext.Provider>,
    );
  });

  try {
    assert.equal(findNodeByText(container, /目录加载失败/), null, 'idle catalog must not show the failure state');
    const refreshBtn = findButtonByText(container, /刷新/);
    assert.ok(refreshBtn, 'populated catalog must expose a refresh entry');
    await act(async () => {
      refreshBtn.click();
    });
    assert.equal(reloadCount, 1, 'refresh must actually reload the catalog');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

// A version with no platform_assets ships one archive every platform installs, so
// the modal must present it as all-platform compatible: no platform picker, and a
// download that is ready without a choice.
test('a version without platform assets is offered as all-platform compatible', () => {
  const ctx = createMockContext({ mods: [sampleMod], versions: [sampleVersion] });

  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );

  assert.match(markup, /全平台通用/);
  assert.match(markup, />下载<\/button>/);
  assert.doesNotMatch(markup, /获取下载描述符/);
  assert.doesNotMatch(markup, /请先选择平台/);
});

// Two builds means the reader must choose: the modal cannot download anything
// until a platform is picked, because there is no default build to fall back on.
test('a version with two platform builds waits for the reader to pick one', () => {
  const splitVersion = {
    ...sampleVersion,
    size_bytes: 0,
    sha256: '',
    platform_assets: [
      { platform: 'windows' as const, size_bytes: 2048, sha256: 'a'.repeat(64) },
      { platform: 'android' as const, size_bytes: 4096, sha256: 'b'.repeat(64) },
    ],
  };
  const ctx = createMockContext({ mods: [sampleMod], versions: [splitVersion] });

  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );

  assert.match(markup, /请先选择平台/);
  assert.doesNotMatch(markup, /全平台通用/);
});


test('详情页头部提供分享与「在客户端打开」两个入口', () => {
  const ctx = createMockContext({ mods: [sampleMod], versions: [sampleVersion] });

  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );

  // 用户要求：分享只在详情页出现，且产物是可直接粘贴到浏览器的链接。
  assert.match(markup, /分享/);
  assert.match(markup, /在客户端打开/);
});

test('目录加载完仍找不到该 mod 时说明原因，而不是给一个空白弹窗', () => {
  const ctx = createMockContext({ mods: [], versions: [], catalogLoading: false });

  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId="mod_missing" downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );

  assert.match(markup, /这个模组不在当前目录里/);
  assert.match(markup, /mod_missing/);
  assert.match(markup, /返回目录/);
});

test('分享链接直开：从「目录里没有它」过渡到完整详情不能改变 Hook 数量', async () => {
  // 直开 /mod/<id> 时弹层先渲染缺失态，目录到手后再渲染完整态。两次渲染的 Hook
  // 数量一旦不同，React 会抛 #310 让整页白屏——菜单状态曾经写在提前返回之后，
  // 线上就是这样崩的。
  const ctx = createMockContext({
    currentUser: { id: 'admin_1', username: 'admin', display_name: '管理员', roles: ['admin'] },
    mods: [],
    versions: [],
    catalogLoading: false,
  });

  const { doc } = setupMockDom();
  const container = doc.createElement('div');
  doc.documentElement.appendChild(container);
  const root = createRoot(container as any);

  const renderWith = (nextCtx: any) =>
    act(async () => {
      root.render(
        <AppContext.Provider value={nextCtx}>
          <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
        </AppContext.Provider>,
      );
    });

  try {
    // 1. 缺失态：目录里还没有这个模组。
    await renderWith(ctx);
    assert.ok(findNodeByText(container, /这个模组不在当前目录里/), '第一次渲染应显示缺失态');

    // 2. 目录到手：同一个弹层换成完整详情，这里不能因为 Hook 数量变化而抛错。
    await renderWith({ ...ctx, mods: [sampleMod], versions: [sampleVersion] });
    assert.ok(findButtonByTestId(container, 'detail-actions'), '完整详情的「操作」入口必须渲染出来');

    const menu = await openActionsMenu(container);
    assert.ok(findButtonByText(menu, /下架项目/), '菜单内容仍然可用');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

test('目录还在加载时不提前宣告「不在目录里」', () => {
  const ctx = createMockContext({ mods: [], versions: [], catalogLoading: true });

  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId="mod_pending" downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );

  assert.doesNotMatch(markup, /这个模组不在当前目录里/);
});

test('目录加载失败时说的是「没查到」，不能说成「这个模组已下架」', () => {
  // 请求失败是我们没拿到目录，不是这个 mod 不在了。混为一谈等于把自己的故障
  // 栽给模组，用户还会以为自己手上的链接坏了。
  const ctx = createMockContext({
    mods: [],
    versions: [],
    catalogLoading: false,
    catalogError: 'network error',
  });

  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId="mod_unreachable" downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>
  );

  assert.match(markup, /目录没能加载出来/);
  assert.match(markup, /network error/);
  assert.doesNotMatch(markup, /已下架或已被删除/);
  assert.doesNotMatch(markup, /不在当前目录里/);
});
