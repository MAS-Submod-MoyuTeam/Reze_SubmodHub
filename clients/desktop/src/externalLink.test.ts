import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExternalTarget, resolveExternalClick } from './externalLink';

test('parseExternalTarget: 识别 http(s) 并把主机与端口分开显示', () => {
  assert.deepEqual(parseExternalTarget('https://github.com/a/b'), {
    url: 'https://github.com/a/b',
    host: 'github.com',
  });
  assert.deepEqual(parseExternalTarget('http://127.0.0.1:8080/modlist'), {
    url: 'http://127.0.0.1:8080/modlist',
    host: '127.0.0.1:8080',
  });
  // 大小写与空白由 URL 规范化，展示用主机名不带作者写的大小写。
  assert.deepEqual(parseExternalTarget('  https://Example.COM/Path  '), {
    url: 'https://example.com/Path',
    host: 'example.com',
  });
});

test('parseExternalTarget: 非外部网站一律不认', () => {
  // javascript:/mailto: 进了内嵌浏览器只会白屏，相对路径是应用自己的资源。
  assert.equal(parseExternalTarget('javascript:alert(1)'), null);
  assert.equal(parseExternalTarget('mailto:someone@example.com'), null);
  assert.equal(parseExternalTarget('/modlist'), null);
  assert.equal(parseExternalTarget('#section'), null);
  assert.equal(parseExternalTarget('   '), null);
  assert.equal(parseExternalTarget(''), null);
  assert.equal(parseExternalTarget(null), null);
  assert.equal(parseExternalTarget(undefined), null);
});

test('resolveExternalClick: 只有带 href 的普通左键才拦', () => {
  const anchor = (href: string) => ({
    closest: (selector: string) => (selector === 'a[href]' ? { getAttribute: (name: string) => (name === 'href' ? href : null) } : null),
  });

  const target = (href: string) => anchor(href) as unknown as EventTarget;

  assert.deepEqual(resolveExternalClick({ button: 0, target: target('https://example.com/x') }), {
    url: 'https://example.com/x',
    host: 'example.com',
  });
  // 中键/右键在 WebView 里没有「新标签页」语义，不拦就等于把整个应用替换掉。
  assert.equal(resolveExternalClick({ button: 1, target: target('https://example.com/x') }), null);
  // 已经被别的处理函数吃掉的点击不再重复处理。
  assert.equal(resolveExternalClick({ button: 0, defaultPrevented: true, target: target('https://example.com/x') }), null);
  // 点在普通文本（没有 <a>）上。
  assert.equal(resolveExternalClick({ button: 0, target: { closest: () => null } as unknown as EventTarget }), null);
  assert.equal(resolveExternalClick({ button: 0, target: null }), null);
});
