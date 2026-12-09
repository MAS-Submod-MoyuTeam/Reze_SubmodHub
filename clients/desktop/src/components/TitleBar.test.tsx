import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { Window } from '@wailsio/runtime';
import { TitleBar } from './TitleBar';
import type { Installation } from '../types/client';

// Vite injects __APP_VERSION__ at build time; the Node test runner does not.
(globalThis as any).__APP_VERSION__ = '0.0.0-test';

const installation: Installation = {
  id: 'inst_1',
  label: 'MAS Portable',
  platform: 'windows',
  path_hint: 'C:/Games/MAS',
  permission_state: 'authorized',
  mas_version: '0.12.14',
  is_valid: true,
  is_running: false,
  disk_available_bytes: 1024,
  last_validated_at: '2026-01-01T00:00:00Z',
};

function titleBarProps(isAndroid = false) {
  return {
    installations: [installation],
    activeInstallationId: installation.id,
    onSelectInstallation: () => {},
    isGameRunning: false,
    onOpenInstancesView: () => {},
    onLaunchGame: async () => {},
    isLaunchingGame: false,
    isTransactionActive: false,
    isAndroid,
  };
}

test('TitleBar: desktop renders a draggable custom bar with working window controls', () => {
  const html = renderToStaticMarkup(<TitleBar {...titleBarProps()} />);

  assert.match(html, /wails-drag/);
  assert.match(html, /wails-no-drag/);
  assert.match(html, /aria-label="最小化"/);
  assert.match(html, /aria-label="最大化"/);
  assert.match(html, /aria-label="关闭"/);
  // Window controls must stay reachable at narrow widths; hiding them would
  // leave a frameless window without any native fallback.
  assert.doesNotMatch(html, /hidden md:flex/);
});

test('TitleBar: Android keeps the header non-draggable and hides native window controls', () => {
  const html = renderToStaticMarkup(<TitleBar {...titleBarProps(true)} />);

  assert.doesNotMatch(html, /wails-drag/);
  assert.doesNotMatch(html, /aria-label="最小化"/);
  assert.doesNotMatch(html, /aria-label="关闭"/);
});

test('TitleBar: an idle, valid instance renders no ambient status indicators', () => {
  const html = renderToStaticMarkup(<TitleBar {...titleBarProps()} />);

  assert.doesNotMatch(html, /游戏未运行/);
  assert.doesNotMatch(html, /API v1 在线/);
  assert.doesNotMatch(html, /离线缓存/);
  assert.doesNotMatch(html, /MAS 状态未验证/);
  // The middle indicator zone is not rendered at all when there is nothing to
  // warn about, so an idle instance costs no layout slot.
  assert.doesNotMatch(html, /xl:flex items-center gap-3/);
});

let dom: JSDOM;
let reactRoot: Root | null = null;
const windowCalls: string[] = [];
const originalMethods = {
  IsMaximised: Window.IsMaximised,
  Minimise: Window.Minimise,
  ToggleMaximise: Window.ToggleMaximise,
  Close: Window.Close,
};

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
  });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).window = dom.window;
  (globalThis as any).document = dom.window.document;
  (globalThis as any).HTMLElement = dom.window.HTMLElement;
  (globalThis as any).MouseEvent = dom.window.MouseEvent;
  // Mark the environment as the native Wails shell so the title bar uses the
  // runtime window API instead of silently no-oping.
  (dom.window as any)._wails = { environment: { OS: 'windows' } };
  windowCalls.length = 0;
  (Window as any).IsMaximised = async () => false;
  (Window as any).Minimise = async () => {
    windowCalls.push('minimise');
  };
  (Window as any).ToggleMaximise = async () => {
    windowCalls.push('toggle-maximise');
  };
  (Window as any).Close = async () => {
    windowCalls.push('close');
  };
});

afterEach(async () => {
  if (reactRoot) {
    await act(async () => {
      reactRoot?.unmount();
    });
    reactRoot = null;
  }
  (Window as any).IsMaximised = originalMethods.IsMaximised;
  (Window as any).Minimise = originalMethods.Minimise;
  (Window as any).ToggleMaximise = originalMethods.ToggleMaximise;
  (Window as any).Close = originalMethods.Close;
  delete (globalThis as any).window;
  delete (globalThis as any).document;
});

test('TitleBar DOM: window control buttons dispatch native window commands', async () => {
  const container = dom.window.document.getElementById('root')!;
  reactRoot = createRoot(container);
  await act(async () => {
    reactRoot!.render(<TitleBar {...titleBarProps()} />);
  });

  const click = async (label: string) => {
    const button = container.querySelector(`button[aria-label="${label}"]`);
    assert.ok(button, `expected a ${label} button`);
    await act(async () => {
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
  };

  await click('最小化');
  await click('最大化');
  await click('关闭');

  assert.deepEqual(windowCalls, ['minimise', 'toggle-maximise', 'close']);
});

test('TitleBar DOM: double-clicking the drag area toggles maximise', async () => {
  const container = dom.window.document.getElementById('root')!;
  reactRoot = createRoot(container);
  await act(async () => {
    reactRoot!.render(<TitleBar {...titleBarProps()} />);
  });

  const header = container.querySelector('header')!;
  await act(async () => {
    header.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }));
  });

  assert.deepEqual(windowCalls, ['toggle-maximise']);
});

async function renderTitleBar(
  overrides: Partial<Parameters<typeof TitleBar>[0]> = {},
): Promise<{ container: HTMLElement; doubleClick: (target: Element) => Promise<void> }> {
  const container = dom.window.document.getElementById('root')!;
  reactRoot = createRoot(container);
  await act(async () => {
    reactRoot!.render(<TitleBar {...titleBarProps()} {...overrides} />);
  });

  const doubleClick = async (target: Element) => {
    await act(async () => {
      target.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }));
    });
  };

  return { container, doubleClick };
}

test('TitleBar: the running-game lock badge is a passive warning, not a simulator', () => {
  const html = renderToStaticMarkup(<TitleBar {...titleBarProps()} isGameRunning />);

  assert.match(html, /MAS 进程运行中 \(写操作锁定\)/);
  // 场景模拟器已经删掉了：徽章既不该宣传「点击可模拟」，也不该看起来可点。
  // 断言只针对徽章自身的片段——整页 grep 会误伤顶栏里本来就该可交互的控件
  // （语言下拉框、启动按钮等），那些带 cursor-pointer 是正常的。
  assert.doesNotMatch(html, /点击可模拟/);
  const at = html.indexOf('MAS 进程运行中');
  const badge = html.slice(Math.max(0, at - 600), at + 40);
  assert.doesNotMatch(badge, /cursor-pointer/, '锁定徽章不该带可点击光标');
  assert.doesNotMatch(badge, /<button/, '锁定徽章不该是可点击按钮');
});

test('TitleBar: 顶栏品牌标记是项目图标，不是字母占位', () => {
  const html = renderToStaticMarkup(<TitleBar {...titleBarProps()} />);

  // 曾经这里是一个绿底白字 “R” 的方块，和窗口图标/favicon 对不上。
  const mark = html.match(/<img[^>]*brand-mark\.png[^>]*>/);
  assert.ok(mark, '顶栏左侧应该渲染项目图标');
  // 语义由紧随其后的品牌名承担，装饰性图标不进无障碍树。
  assert.match(mark![0], /alt=""/);
  assert.match(mark![0], /aria-hidden="true"/);

  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.ok(
    text.startsWith('RezeHub'),
    `顶栏文案应直接以品牌名开头，不该再有字母占位：${text.slice(0, 24)}`,
  );
});

test('TitleBar DOM: every wails-no-drag region defers to the native hit test', async () => {
  const { container, doubleClick } = await renderTitleBar();

  const noDragRegions = Array.from(container.querySelectorAll('.wails-no-drag'));
  assert.ok(noDragRegions.length > 0, 'expected wails-no-drag regions in the header');

  for (const region of noDragRegions) {
    await doubleClick(region);
    // Also exercise a nested child so bubbling from inner content is covered.
    const child = region.firstElementChild;
    if (child) await doubleClick(child);
  }

  assert.deepEqual(windowCalls, []);
});

test('TitleBar DOM: double-clicking inert drag-area content still toggles maximise', async () => {
  const { container, doubleClick } = await renderTitleBar();

  // Brand text lives in the draggable area and has no click handler, so it must
  // keep behaving like the header itself.
  const brand = container.querySelector('span.font-semibold');
  assert.ok(brand, 'expected the brand label');
  await doubleClick(brand);

  assert.deepEqual(windowCalls, ['toggle-maximise']);
});

test('TitleBar: 没有事务时启动按钮保持可用的强调色', () => {
  const html = renderToStaticMarkup(<TitleBar {...titleBarProps()} />);

  assert.match(html, /bg-emerald-700/);
  assert.doesNotMatch(html, /事务进行中 \(启动已锁定\)/);
  assert.doesNotMatch(html, /aria-label="启动游戏（事务进行中，暂不可用）"/);
});

test('TitleBar: 事务进行中时启动按钮置灰，并说明为什么点不动', () => {
  const html = renderToStaticMarkup(<TitleBar {...titleBarProps()} isTransactionActive />);

  // 置灰：中性底色取代强调色，且按钮真正 disabled。
  assert.match(html, /border-neutral-700 bg-neutral-800 text-neutral-500/);
  assert.doesNotMatch(html, /bg-emerald-700/);
  assert.match(html, /<button[^>]*disabled=""[^>]*aria-label="启动游戏（事务进行中，暂不可用）"/);
  assert.match(html, /事务进行中：事务提交或回滚完成前不能启动游戏/);
  // 不只靠颜色：标题栏里仍有一枚说明状态的徽标。
  assert.match(html, /事务进行中 \(启动已锁定\)/);
});

test('TitleBar DOM: 事务进行中的启动按钮不触发启动', async () => {
  let launches = 0;
  const { container } = await renderTitleBar({
    isTransactionActive: true,
    onLaunchGame: async () => {
      launches += 1;
    },
  });

  const button = container.querySelector<HTMLButtonElement>('button[aria-label="启动游戏（事务进行中，暂不可用）"]');
  assert.ok(button, 'expected the guarded launch button');
  assert.equal(button.disabled, true);

  await act(async () => {
    button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  });

  assert.equal(launches, 0, '事务进行中点击启动不得触发原生启动');
});
