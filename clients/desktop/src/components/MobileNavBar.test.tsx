import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MobileNavBar } from './MobileNavBar';
import { LangProvider } from '../i18n';

function render(props: React.ComponentProps<typeof MobileNavBar>) {
  return renderToStaticMarkup(
    <LangProvider initialLang="zh">
      <MobileNavBar {...props} />
    </LangProvider>,
  );
}

test('MobileNavBar: renders mobile tabs and highlights active tab', () => {
  const html = render({
    activeTab: 'catalog',
    onTabChange: () => {},
    updatesCount: 2,
    activeOperationsCount: 1,
  });

  assert.match(html, /商店/);
  assert.match(html, /已安装/);
  assert.match(html, /优先级/);
  assert.match(html, /任务/);
  assert.match(html, /grid-cols-5/);
  assert.match(html, /text-emerald-400/); // active tab highlight
  assert.match(html, />2</); // updates badge
});

// 需求：窄屏底部导航用「工具箱」替换「实例」，五个格子不变。
// 实例入口仍在标题栏的实例下拉里（「添加或重新授权」），所以不是丢失功能。
test('MobileNavBar: 工具箱替换实例页签，实例不再出现在底栏', () => {
  const html = render({ activeTab: 'catalog', onTabChange: () => {} });

  assert.match(html, /工具箱/);
  assert.doesNotMatch(html, /实例/);
  assert.equal((html.match(/<button/g) || []).length, 5);
});

test('MobileNavBar: highlights priority tab when active', () => {
  const html = render({
    activeTab: 'priority',
    onTabChange: () => {},
  });

  assert.match(html, /优先级/);
  assert.match(html, /text-emerald-400/);
});

test('MobileNavBar: 工具箱页签可高亮', () => {
  const html = render({ activeTab: 'toolbox', onTabChange: () => {} });

  assert.match(html, /工具箱/);
  assert.match(html, /text-emerald-400/);
});

test('MobileNavBar: 每个页签都有悬停、按下与键盘焦点反馈', () => {
  const html = render({ activeTab: 'catalog', onTabChange: () => {}, updatesCount: 0, activeOperationsCount: 0 });
  // 底部导航在 Android 上没有鼠标，`active:` 是唯一的即时反馈；
  // `hover:` 只在真指针设备生效（Tailwind 用 @media (hover:hover) 包住）。
  assert.match(html, /hover:/);
  assert.match(html, /active:brightness-95/);
  assert.match(html, /focus-visible:outline-2/);
  assert.match(html, /aria-current="page"/);
});