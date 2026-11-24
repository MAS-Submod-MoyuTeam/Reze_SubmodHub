import { test } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { InstalledView } from './InstalledView';
import { mountTestDom } from './testDom';
import type { Spritepack } from '../wails';

const basePack: Spritepack = {
  file: 'pack.json',
  name: 'Test Pack',
  author: '',
  kind: '服装',
  group: '',
  giftname: 'testgift',
  complete: true,
  missing: [],
  preview_url: '',
};

function view(spritepacks: Spritepack[], onDeleteSpritepack: (file: string) => Promise<void>) {
  return (
    <InstalledView
      installedMods={[]}
      spritepacks={spritepacks}
      hasValidInstance
      modsStatus="success"
      modsError={null}
      isModsInitialLoading={false}
      isModsRefreshing={false}
      spritepacksStatus="success"
      spritepacksError={null}
      isSpritepacksInitialLoading={false}
      isSpritepacksRefreshing={false}
      isVerifying={false}
      initialSubTab="spritepacks"
      onRefreshInstalled={() => {}}
      onRefreshSpritepacks={() => {}}
      onCreateSpriteGift={async () => 'gift_file'}
      onDeleteSpritepack={onDeleteSpritepack}
      onStartUninstallPlan={() => {}}
      onStartRepairPlan={() => {}}
      onStartUpdatePlan={() => {}}
      onOpenAdoptModal={() => {}}
      onInspectFiles={() => {}}
      onCheckAllUpdates={() => {}}
      onVerifyIntegrity={() => {}}
    />
  );
}

test('InstalledView shows gift state only when the save gives a definite answer', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  try {
    await dom.paint(view([
      { ...basePack, file: 'unlocked.json', gift_unlocked: true },
      { ...basePack, file: 'pending.json', name: 'Pending Pack', gift_unlocked: false },
      { ...basePack, file: 'unknown.json', name: 'Unknown Pack' },
    ], async () => {}));
    const text = dom.document.getElementById('root')!.textContent || '';
    assert.match(text, /已赠送（已解锁）/);
    assert.match(text, /未赠送/);
    assert.equal(dom.document.querySelectorAll('[role="status"]').length, 2);
  } finally {
    await dom.close();
  }
});

test('InstalledView delete dialog can cancel or confirm the operation', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  const removed: string[] = [];
  try {
    await dom.paint(view([basePack], async (file) => { removed.push(file); }));
    const removeButton = dom.document.querySelector<HTMLButtonElement>('button[aria-label="删除 Test Pack"]');
    assert.ok(removeButton);
    await act(async () => removeButton.click());
    const dialog = dom.document.querySelector('[role="alertdialog"]');
    assert.ok(dialog, 'delete action should open an in-app alert dialog');
    const cancel = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === '取消');
    assert.ok(cancel);
    await act(async () => cancel.click());
    assert.deepEqual(removed, []);

    await act(async () => removeButton.click());
    const confirm = [...dom.document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((button) => button.textContent?.trim() === '确认删除');
    assert.ok(confirm);
    await act(async () => confirm.click());
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(removed, ['pack.json']);
  } finally {
    await dom.close();
  }
});

test('InstalledView delete dialog closes on Escape without deleting', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  const removed: string[] = [];
  try {
    await dom.paint(view([basePack], async (file) => { removed.push(file); }));
    const removeButton = dom.document.querySelector<HTMLButtonElement>('button[aria-label="删除 Test Pack"]');
    assert.ok(removeButton);
    await act(async () => removeButton.click());
    assert.ok(dom.document.querySelector('[role="alertdialog"]'));

    await act(async () => {
      dom.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    assert.equal(dom.document.querySelector('[role="alertdialog"]'), null, 'Escape should close the dialog');
    assert.deepEqual(removed, [], 'Escape must not delete anything');
  } finally {
    await dom.close();
  }
});

// The failure toast lives under the dialog's z-index, so a failure that only
// reports itself through the toast is invisible. The dialog stays open and says
// why.
test('InstalledView delete dialog keeps the reason when deletion fails', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  try {
    await dom.paint(view([basePack], async () => { throw new Error('access denied'); }));
    const removeButton = dom.document.querySelector<HTMLButtonElement>('button[aria-label="删除 Test Pack"]');
    assert.ok(removeButton);
    await act(async () => removeButton.click());
    const confirm = [...dom.document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((button) => button.textContent?.trim() === '确认删除');
    assert.ok(confirm);
    await act(async () => confirm.click());
    await new Promise((resolve) => setTimeout(resolve, 0));

    const dialog = dom.document.querySelector('[role="alertdialog"]');
    assert.ok(dialog, 'a failed delete must not close the dialog');
    const alert = dialog.querySelector('[role="alert"]');
    assert.ok(alert, 'the failure reason should be rendered inside the dialog');
    assert.match(alert.textContent || '', /access denied/);
  } finally {
    await dom.close();
  }
});

// 缩略图按 URL 取（`preview_url` → 本地资源通道），不再随扫描结果内联 base64。
// 内联几十张原图会把 Android 端桥接层的字符串转义撑爆（见 spritethumbs.go）。
test('InstalledView loads sprite previews from a URL instead of inlined data', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  try {
    await dom.paint(view([
      { ...basePack, file: 'with-preview.json', name: 'With Preview', preview_url: '/__spritethumb__/acs-demo.png' },
      { ...basePack, file: 'no-preview.json', name: 'No Preview' },
    ], async () => {}));
    const image = dom.document.querySelector<HTMLImageElement>('img[alt="With Preview"]');
    assert.ok(image, 'a pack with preview_url should render an <img>');
    assert.equal(image.getAttribute('src'), 'http://localhost/__spritethumb__/acs-demo.png');
    assert.equal(dom.document.querySelector('img[alt="No Preview"]'), null, 'a pack without preview_url keeps the placeholder');
    assert.match(dom.document.getElementById('root')!.textContent || '', /无预览/);
  } finally {
    await dom.close();
  }
});
