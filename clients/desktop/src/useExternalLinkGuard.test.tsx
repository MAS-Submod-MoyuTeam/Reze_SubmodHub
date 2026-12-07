import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useExternalLinkGuard } from './useExternalLinkGuard';
import type { ExternalTarget } from './externalLink';

/**
 * 拦外部链接靠的是挂在 document 上的捕获监听，只有真 DOM 能证明确实生效：
 * 链接散布在详情、发行说明等各种浮层里，逐个组件挂 onClick 一定会漏。
 */
const Harness: React.FC<{ onExternal: (target: ExternalTarget) => void }> = ({ onExternal }) => {
  useExternalLinkGuard(onExternal);
  return (
    <div>
      <a id="external" href="https://github.com/reze/submodhub">
        外部链接
      </a>
      <a id="in-app" href="#versions">
        站内锚点
      </a>
      <p id="plain">普通文本</p>
    </div>
  );
};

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

const click = (target: Element) => {
  const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  target.dispatchEvent(event);
  return event;
};

test('useExternalLinkGuard: 外部链接被拦下，并把目标交给调用方', async () => {
  const seen: ExternalTarget[] = [];
  await act(async () => {
    root.render(<Harness onExternal={(target) => seen.push(target)} />);
  });

  const event = click(container.querySelector('#external')!);

  assert.equal(event.defaultPrevented, true, '导航必须被阻止，否则整个应用会被外站替换');
  assert.deepEqual(seen, [{ url: 'https://github.com/reze/submodhub', host: 'github.com' }]);
});

test('useExternalLinkGuard: 站内锚点与普通文本不打扰', async () => {
  let calls = 0;
  await act(async () => {
    root.render(<Harness onExternal={() => { calls += 1; }} />);
  });

  const anchorEvent = click(container.querySelector('#in-app')!);
  const plainEvent = click(container.querySelector('#plain')!);

  assert.equal(anchorEvent.defaultPrevented, false);
  assert.equal(plainEvent.defaultPrevented, false);
  assert.equal(calls, 0);
});
