/**
 * 主题框架护栏：注册表解析 + Provider 把主题落到 <html data-theme>。
 *
 * 目的不是测某个具体颜色，而是锁住「预留的主题切换骨架」本身：
 * - 非法/空值必须回退默认主题，不能把 data-theme 设成脏值让整张调色板失效；
 * - 默认主题 id 必须真实存在于注册表里；
 * - Provider 挂载后 <html> 上的 data-theme 必须等于当前主题，切换后同步更新。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_THEME_ID, THEMES, isThemeId, resolveThemeId, themeMeta } from '../../theme/themes';
import { ThemeProvider, useTheme } from '../../theme';

test('注册表：默认主题在列表里，非法值回退默认', () => {
  assert.ok(THEMES.length >= 1);
  assert.ok(THEMES.some((theme) => theme.id === DEFAULT_THEME_ID));
  assert.equal(resolveThemeId('not-a-theme'), DEFAULT_THEME_ID);
  assert.equal(resolveThemeId(null), DEFAULT_THEME_ID);
  assert.equal(resolveThemeId(undefined), DEFAULT_THEME_ID);
  assert.equal(resolveThemeId(DEFAULT_THEME_ID), DEFAULT_THEME_ID);
  assert.equal(isThemeId('nope'), false);
  assert.equal(themeMeta('nope').id, DEFAULT_THEME_ID);
});

test('ThemeProvider 把当前主题写到 <html data-theme>，切换后同步', async () => {
  const dom = new JSDOM('<!doctype html><html><head><meta name="theme-color" content=""></head><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = { window: globals.window, document: globals.document, localStorage: globals.localStorage, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.localStorage = dom.window.localStorage;
  globals.IS_REACT_ACT_ENVIRONMENT = true;

  let captured: ReturnType<typeof useTheme> | null = null;
  const Probe: React.FC = () => {
    captured = useTheme();
    return null;
  };

  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(<ThemeProvider initialTheme="bogus"><Probe /></ThemeProvider>);
    });
    // 非法 initialTheme 回退默认主题。
    assert.equal(dom.window.document.documentElement.getAttribute('data-theme'), DEFAULT_THEME_ID);
    assert.equal(captured!.themeId, DEFAULT_THEME_ID);

    await act(async () => {
      captured!.setTheme(DEFAULT_THEME_ID);
    });
    assert.equal(dom.window.document.documentElement.getAttribute('data-theme'), DEFAULT_THEME_ID);
    // 持久化 + 文档级副作用（color-scheme）都就位。
    assert.equal(dom.window.localStorage.getItem('rezehub.theme'), DEFAULT_THEME_ID);
    assert.equal(dom.window.document.documentElement.style.colorScheme, themeMeta(DEFAULT_THEME_ID).scheme);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    globals.window = saved.window;
    globals.document = saved.document;
    globals.localStorage = saved.localStorage;
    globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
  }
});
