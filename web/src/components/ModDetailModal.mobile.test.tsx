import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MotionGlobalConfig } from 'motion/react';

import { AppContext } from '../context/AppContext';
import { ModDetailModal } from './ModDetailModal';
import { useBodyScrollLock } from './useBodyScrollLock';
import { createMockContext, sampleMod, sampleVersion } from '../test/appContextMock';

/**
 * 详情弹层在 Android 竖屏上的适配契约。
 *
 * 这里测三件在真实手机上一眼能看出来、但在大屏浏览器里会被「差不多还行」掩盖的事：
 * 1. 窄屏时弹层要整屏（`100dvh` + 安全区内边距），而不是 90vh 的居中卡片；
 * 2. 弹层打开时背景文档必须被冻结，否则手指在弹层里滚到底会把目录翻走；
 * 3. 多层弹层叠加关闭时不能提前解锁（引用计数）。
 *
 * 具体视觉仍由真机/浏览器截图验收，这里锁的是「结构不会悄悄退回原样」。
 */
MotionGlobalConfig.skipAnimations = true;

const here = dirname(fileURLToPath(import.meta.url));

/** 取弹层面板（含 `max-sm:h-[100dvh]` 的那个 div）的 class。 */
function panelClass(markup: string): string {
  const match = markup.match(/class="([^"]*max-sm:h-\[100dvh\][^"]*)"/);
  assert.ok(match, '详情弹层面板必须带窄屏整屏类 max-sm:h-[100dvh]');
  return match![1];
}

test('窄屏弹层整屏铺满，并给状态栏与手势条让位', () => {
  const ctx = createMockContext({ mods: [sampleMod], versions: [sampleVersion] });
  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>,
  );
  const cls = panelClass(markup);

  assert.match(cls, /max-sm:h-\[100dvh\]/, '窄屏用 dvh，地址栏收放时不会露出空白');
  assert.match(cls, /max-sm:pt-\[env\(safe-area-inset-top/, '顶部必须让开状态栏');
  assert.match(cls, /max-sm:pb-\[env\(safe-area-inset-bottom/, '底部必须让开手势条');
  assert.match(cls, /max-sm:rounded-none/, '整屏时不该保留圆角');
  // 宽屏仍是居中卡片：安全区与整屏只属于窄屏分支。
  assert.match(cls, /sm:max-w-3xl/);
  assert.match(cls, /sm:rounded-lg/);
});

test('弹层正文是唯一滚动区，并阻止滚动链传给背景', () => {
  const ctx = createMockContext({ mods: [sampleMod], versions: [sampleVersion] });
  const markup = renderToStaticMarkup(
    <AppContext.Provider value={ctx}>
      <ModDetailModal modId={sampleMod.id} downloadVersionId={null} onClose={() => {}} />
    </AppContext.Provider>,
  );
  assert.match(markup, /min-h-0 flex-1 overflow-y-auto overscroll-y-contain/, '正文必须自带 overscroll 容器');
  assert.match(markup, /aria-modal="true"/, '弹层必须声明为模态对话框');
});

function mountLock(active: boolean) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = { window: globals.window, document: globals.document, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(dom.window.document.getElementById('root')!);

  const Harness: React.FC<{ open: boolean }> = ({ open }) => {
    useBodyScrollLock(open);
    return <div>harness</div>;
  };

  return {
    document: dom.window.document,
    async paint(next: boolean) {
      await act(async () => {
        root.render(<Harness open={next} />);
      });
    },
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      globals.window = saved.window;
      globals.document = saved.document;
      globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

test('弹层打开时冻结文档滚动，关闭后恢复', async () => {
  const view = mountLock(false);
  try {
    const root = view.document.documentElement;
    await view.paint(true);
    assert.equal(root.style.overflow, 'hidden', '打开时必须锁住文档滚动');
    await view.paint(false);
    assert.notEqual(root.style.overflow, 'hidden', '关闭后必须恢复，否则整页再也滚不动');
  } finally {
    await view.close();
  }
});

/**
 * 详情页可以再叠一层「下载客户端」弹窗：先关外层时，记忆式恢复会把文档解锁，
 * 而里层还开着——背景又能滚了。这里锁的是引用计数语义。
 */
test('多层弹层叠加时，只有全部关闭才解锁', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = { window: globals.window, document: globals.document, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(dom.window.document.getElementById('root')!);

  const Layer: React.FC<{ open: boolean }> = ({ open }) => {
    useBodyScrollLock(open);
    return null;
  };
  const Harness: React.FC<{ outer: boolean; inner: boolean }> = ({ outer, inner }) => (
    <>
      <Layer open={outer} />
      <Layer open={inner} />
    </>
  );

  try {
    const html = dom.window.document.documentElement;
    await act(async () => { root.render(<Harness outer inner />); });
    assert.equal(html.style.overflow, 'hidden');

    // 先关外层（inner 仍在）：文档必须继续锁着。
    await act(async () => { root.render(<Harness outer={false} inner />); });
    assert.equal(html.style.overflow, 'hidden', '里层还开着时不能解锁');

    await act(async () => { root.render(<Harness outer={false} inner={false} />); });
    assert.notEqual(html.style.overflow, 'hidden', '两层都关掉后必须解锁');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    globals.window = saved.window;
    globals.document = saved.document;
    globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
  }
});

test('Web 端把 Plus Jakarta Sans 接到 Tailwind 的 font-sans（否则 index.html 白拉字体）', () => {
  // 字体 token 现在归共享主题包所有，`index.css` 只负责引入它。
  const css = readFileSync(join(here, '../index.css'), 'utf8');
  assert.match(css, /theme\/theme\.css/, 'index.css 必须引入共享主题包');
  const themeCss = readFileSync(join(here, '../../../theme/theme.css'), 'utf8');
  assert.match(themeCss, /@theme\s*\{[\s\S]*--font-sans:\s*'Plus Jakarta Sans'/, '主题里必须声明 --font-sans');
  assert.match(themeCss, /--font-mono:\s*'JetBrains Mono'/, '主题里必须声明 --font-mono');
});
