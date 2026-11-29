import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 图标契约。
 *
 * 这条不能靠组件测试覆盖：favicon 是浏览器从 `<head>` 里自己取的资源，页面跑起来
 * 一切正常，只有标签页上那一小块是空的。曾经确实坏在这里——`favicon.svg` 用
 * `<image href="app-icon.png">` 指向外部位图，而浏览器把 SVG 当独立文档渲染，
 * 不加载外部资源，于是图标恒为空白，其它地方怎么看都没事。
 *
 * 所以这里锁两件事：图标文件必须自包含，且 `<head>` 必须同时给出 SVG 与 ICO。
 */

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '../public');

const readPublic = (name: string) => readFileSync(join(publicDir, name), 'utf8');

const headOf = (indexPath: string) =>
  readFileSync(indexPath, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .slice(0, 4000);

test('favicon.svg 自包含：不引用任何外部文件', () => {
  const svg = readPublic('favicon.svg');
  // `<image href="data:...">` 可以；`href="app-icon.png"` 不行。
  const hrefs = [...svg.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(hrefs.length > 0, 'favicon.svg 里应该有内嵌图像');
  for (const href of hrefs) {
    assert.match(href, /^data:/, `favicon.svg 仍在引用外部资源：${href}`);
  }
});

test('favicon.ico 是真正的 ICO（浏览器拿不到它会退回默认地球图标）', () => {
  const ico = readFileSync(join(publicDir, 'favicon.ico'));
  // ICONDIR: reserved(2)=0, type(2)=1, count(2)>=1
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.ok(ico.readUInt16LE(4) >= 1, 'ICO 里至少要有一张图');
});

test('app-icon.png / apple-touch-icon.png 是真 PNG 且尺寸够用', () => {
  for (const [name, minSide] of [['app-icon.png', 32], ['apple-touch-icon.png', 180]] as const) {
    const png = readFileSync(join(publicDir, name));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${name} 不是 PNG`);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    assert.ok(width >= minSide && height >= minSide, `${name} 太小：${width}x${height}`);
  }
});

test('index.html 同时声明 SVG 与 ICO 图标', () => {
  const head = headOf(join(here, '../index.html'));
  assert.match(head, /rel="icon"[^>]+image\/svg\+xml[^>]+href="\/favicon\.svg"/);
  assert.match(head, /rel="icon"[^>]+image\/x-icon[^>]+href="\/favicon\.ico"/);
  assert.match(head, /rel="apple-touch-icon"/);
});