import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isSuggestedUpdateDismissed,
  readSuggestedUpdate,
  rememberSuggestedUpdateDismissed,
} from './suggestedUpdate';

/**
 * 建议更新的读侧契约。
 *
 * 两个失败都要「安静地不提示」，而不是抛错打断启动：
 *   - 守卫没跑 / 结论格式不对 → 读不到就当作没有建议；
 *   - localStorage 不可用（隐私模式）→ 记不住就退化成每次启动都提示。
 */

function installWindow(state?: unknown) {
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = globals.window;
  globals.window = { __SUBMODHUB_BOOT__: { state } };
  return () => {
    globals.window = saved;
  };
}

const verdict = {
  rule: 'lag',
  dimension: 'minor',
  target: '0.11.0',
  clientVersion: '0.10.17',
  serverVersion: '0.11.0',
};

test('读得出守卫留下的建议更新结论', () => {
  const restore = installWindow({ suggestion: verdict });
  try {
    assert.deepEqual(readSuggestedUpdate(), verdict);
  } finally {
    restore();
  }
});

test('守卫没跑、被拦下、或没命中建议时都读成 null', () => {
  for (const state of [undefined, {}, { suggestion: null }, { blocked: true, suggestion: null }]) {
    const restore = installWindow(state);
    try {
      assert.equal(readSuggestedUpdate(), null, `state=${JSON.stringify(state)}`);
    } finally {
      restore();
    }
  }
});

test('结论形状不对时读成 null，而不是半截对象', () => {
  const broken = [
    { rule: 'lag', target: '' },
    { rule: 'lag' },
    { rule: 'wat', target: '0.11.0' },
    { target: '0.11.0' },
  ];
  for (const suggestion of broken) {
    const restore = installWindow({ suggestion });
    try {
      assert.equal(readSuggestedUpdate(), null, JSON.stringify(suggestion));
    } finally {
      restore();
    }
  }
});

test('关掉过的目标版本不再自动提示，换个目标又会提示', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  assert.equal(isSuggestedUpdateDismissed('0.11.0', storage), false);
  rememberSuggestedUpdateDismissed('0.11.0', storage);
  assert.equal(isSuggestedUpdateDismissed('0.11.0', storage), true);
  // 管理员把目标调高：新目标仍然要提示。
  assert.equal(isSuggestedUpdateDismissed('0.12.0', storage), false);
});

test('存储不可用时不抛错，退化成「每次都提示」', () => {
  const broken = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  };
  assert.equal(isSuggestedUpdateDismissed('0.11.0', broken), false);
  assert.doesNotThrow(() => rememberSuggestedUpdateDismissed('0.11.0', broken));
  // null 存储（没有 window.localStorage）同样只是「记不住」。
  assert.equal(isSuggestedUpdateDismissed('0.11.0', null), false);
  assert.doesNotThrow(() => rememberSuggestedUpdateDismissed('0.11.0', null));
});
