import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { ExternalLinkConfirm } from './ExternalLinkConfirm';
import type { ExternalTarget } from '../externalLink';

/**
 * 二次确认是离开应用前的最后一道闸：文案必须说清「交给系统浏览器」，
 * 目标地址整条可见，按错回车只会取消。
 */
const target: ExternalTarget = { url: 'https://github.com/reze/submodhub', host: 'github.com' };

let dom: JSDOM;
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).window = dom.window;
  (globalThis as any).document = dom.window.document;
  (globalThis as any).HTMLElement = dom.window.HTMLElement;
  container = dom.window.document.getElementById('root')!;
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
});

const findButton = (label: string) =>
  [...container.querySelectorAll('button')].find((button) => button.textContent?.includes(label)) as
    | HTMLButtonElement
    | undefined;

const render = async (onCancel: () => void, onConfirm: () => void) => {
  await act(async () => {
    root.render(<ExternalLinkConfirm target={target} onCancel={onCancel} onConfirm={onConfirm} />);
  });
};

test('ExternalLinkConfirm: 说明交给系统浏览器，并显示整条目标地址', async () => {
  await render(() => {}, () => {});

  const body = container.querySelector('#external-link-confirm-body')?.textContent || '';
  assert.match(body, /系统浏览器/);
  assert.match(body, /github\.com/);
  assert.match(container.textContent || '', /https:\/\/github\.com\/reze\/submodhub/);
  assert.ok(findButton('取消'));
  assert.ok(findButton('继续访问'));
});

test('ExternalLinkConfirm: 取消留在原地，继续访问才交出去', async () => {
  let cancelled = 0;
  let confirmed = 0;
  await render(() => { cancelled += 1; }, () => { confirmed += 1; });

  await act(async () => {
    findButton('取消')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  assert.deepEqual([cancelled, confirmed], [1, 0]);

  await act(async () => {
    findButton('继续访问')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  assert.deepEqual([cancelled, confirmed], [1, 1]);
});

test('ExternalLinkConfirm: Escape 当作取消', async () => {
  let cancelled = 0;
  let confirmed = 0;
  await render(() => { cancelled += 1; }, () => { confirmed += 1; });

  await act(async () => {
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  assert.deepEqual([cancelled, confirmed], [1, 0]);
});
