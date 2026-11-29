import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * 桌面端入口的图标契约。
 *
 * 站点的 `web/src/favicon.test.ts` 守同一件事，但两端各自持有一份资源副本。
 * 只重新生成一端就会留下「网页图标正常、客户端图标空白」的错位，而且这类问题
 * 在应用窗口里根本看不出来（Wails 的窗口图标来自 build/appicon.png，不是这里）。
 * 所以两端都要有守卫，至少保证 SVG 仍然自包含。
 */

const read = (relPath: string) => readFileSync(new URL(relPath, import.meta.url), 'utf8');

test('favicon.svg 自包含：不引用任何外部文件', () => {
  const svg = read('../public/favicon.svg');
  const hrefs = [...svg.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(hrefs.length > 0, 'favicon.svg 里应该有内嵌图像');
  for (const href of hrefs) {
    assert.match(href, /^data:/, `favicon.svg 仍在引用外部资源：${href}`);
  }
});

test('index.html 同时声明 SVG 与 ICO 图标', () => {
  const html = read('../index.html').replace(/<!--[\s\S]*?-->/g, '');
  assert.match(html, /rel="icon"[^>]+image\/svg\+xml[^>]+href="\/favicon\.svg"/);
  assert.match(html, /rel="icon"[^>]+image\/x-icon[^>]+href="\/favicon\.ico"/);
});

test('favicon.ico 是真正的 ICO 文件', () => {
  const ico = readFileSync(new URL('../public/favicon.ico', import.meta.url));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.ok(ico.readUInt16LE(4) >= 1, 'ICO 里至少要有一张图');
});