import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

/**
 * 强制更新守卫的契约。
 *
 * 这段代码住在 `index.html` 的内联脚本里，是唯一能在 React 之前拦住旧客户端的
 * 地方——所以它不能用 React 测试跑，只能把 HTML 里的那段脚本原样取出来、在 jsdom
 * 里执行一遍。这也正是它存在的理由：当旧客户端的前端整棵崩掉时，这段脚本仍然要
 * 把窗口画出来。
 *
 * 反向契约同样重要：读不到版本、接口不通、格式不认识，一律放行。兜底窗口拦的是
 * 「已知不兼容」的版本，不能因为自己的失败把所有用户锁在外面。
 */

const here = dirname(fileURLToPath(import.meta.url));
const indexHTML = () => readFileSync(join(here, '..', 'index.html'), 'utf8');

interface Policy {
  server_version?: string;
  min_client_version?: string;
  enforced?: boolean;
  release_url?: string;
}

interface BootOptions {
  /** 构建时替换进 meta 的版本；null 表示占位符没被替换（构建失误）。 */
  clientVersion?: string | null;
  policy?: Policy;
  /** 覆盖 fetch 行为：抛错、非 2xx、或返回给定策略。 */
  fail?: boolean;
  notFound?: boolean;
  language?: string;
}

function guardSource(html: string): string {
  const dom = new JSDOM(html);
  const script = dom.window.document.getElementById('submodhub-boot-guard');
  assert.ok(script, 'index.html 里必须有 id=submodhub-boot-guard 的内联守卫');
  const source = script.textContent || '';
  assert.ok(source.includes('/api/v1/client-policy'), '守卫必须读取公开的强制更新策略');
  dom.window.close();
  return source;
}

async function boot(options: BootOptions = {}) {
  const stamped = options.clientVersion === null
    ? '%CLIENT_VERSION%'
    : options.clientVersion ?? '0.10.17';
  const html = indexHTML().replaceAll('%CLIENT_VERSION%', stamped);
  const dom = new JSDOM(html, { url: 'https://client.invalid/', runScripts: 'outside-only' });
  const warnings: string[] = [];
  const window = dom.window as unknown as {
    fetch: unknown;
    console: unknown;
    navigator: Navigator;
    document: Document;
    location: Location;
    __SUBMODHUB_BOOT__?: { ready: Promise<{ blocked: boolean; clientVersion: string; policy: Policy | null }> };
  };

  Object.defineProperty(window.navigator, 'language', { value: options.language ?? 'en-US', configurable: true });
  Object.defineProperty(window.navigator, 'languages', { value: [options.language ?? 'en-US'], configurable: true });
  window.console = {
    warn: (...args: unknown[]) => warnings.push(args.map(String).join(' ')),
    error: (...args: unknown[]) => warnings.push(args.map(String).join(' ')),
    log: () => {},
    info: () => {},
    debug: () => {},
  };
  window.fetch = async () => {
    if (options.fail) throw new TypeError('network down');
    if (options.notFound) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => options.policy ?? {} };
  };

  window.document.body.innerHTML = '<div id="root"></div>';
  dom.window.eval(guardSource(indexHTML()));
  const state = await window.__SUBMODHUB_BOOT__!.ready;
  const overlay = window.document.getElementById('forced-update');
  return { window, state, overlay, warnings, close: () => dom.window.close() };
}

test('index.html 为构建留下了版本占位符（守卫靠它知道自己是哪个版本）', () => {
  const html = indexHTML();
  assert.match(html, /<meta name="submodhub-client-version" content="%CLIENT_VERSION%" \/>/);
});

test('低于最低可用版本时画出不可跳过的更新窗口', async () => {
  const policy = {
    server_version: '0.10.20',
    min_client_version: '0.10.20',
    enforced: true,
    release_url: 'https://github.com/example/repo/releases/latest',
  };
  const result = await boot({ clientVersion: '0.10.17', policy, language: 'zh-CN' });
  try {
    assert.equal(result.state.blocked, true);
    assert.ok(result.overlay, '窗口没有画出来');
    assert.equal(result.overlay!.getAttribute('role'), 'alert');
    assert.match(result.overlay!.textContent || '', /需要更新客户端/);

    // 两个版本号都要出现：运维看到「当前 0.10.17 / 要求 0.10.20」才知道该升到哪。
    const versionText = [...result.overlay!.querySelectorAll('dd')].map((node) => node.textContent);
    assert.deepEqual(versionText, ['v0.10.17', 'v0.10.20']);

    const link = result.overlay!.querySelector('a.fu-primary') as HTMLAnchorElement;
    assert.equal(link.href, policy.release_url);
    // 页面自己不该开始渲染：窗口是替身，不是覆盖在半个界面上。
    assert.equal(result.window.document.getElementById('root')!.childElementCount, 0);
  } finally {
    result.close();
  }
});

test('窗口跟着浏览器语言走：英文环境下是英文文案', async () => {
  const result = await boot({
    clientVersion: '0.10.17',
    policy: { min_client_version: '0.10.20', enforced: true, release_url: 'https://example.test/dl' },
    language: 'en-US',
  });
  try {
    assert.equal(result.state.blocked, true);
    assert.match(result.overlay!.textContent || '', /Update required/);
    assert.match(result.overlay!.textContent || '', /Open download page/);
  } finally {
    result.close();
  }
});

test('版本相等或更高时放行', async () => {
  for (const clientVersion of ['0.10.20', '0.10.21', '0.11.0', 'v0.10.20']) {
    const result = await boot({
      clientVersion,
      policy: { min_client_version: '0.10.20', enforced: true, release_url: 'https://example.test/dl' },
    });
    try {
      assert.equal(result.state.blocked, false, `${clientVersion} 不该被拦下`);
      assert.equal(result.overlay, null);
    } finally {
      result.close();
    }
  }
});

test('比较按数字而不是字符串：0.10.9 低于 0.10.10', async () => {
  const result = await boot({
    clientVersion: '0.10.9',
    policy: { min_client_version: '0.10.10', enforced: true, release_url: 'https://example.test/dl' },
  });
  try {
    assert.equal(result.state.blocked, true);
  } finally {
    result.close();
  }
});

test('未启用（空阈值或 enforced=false）时放行', async () => {
  const cases: Policy[] = [
    { min_client_version: '', enforced: false },
    { min_client_version: '   ', enforced: true },
    { enforced: false, release_url: 'https://example.test/dl' },
  ];
  for (const policy of cases) {
    const result = await boot({ clientVersion: '0.0.1', policy });
    try {
      assert.equal(result.state.blocked, false, `策略 ${JSON.stringify(policy)} 不该拦人`);
      assert.equal(result.overlay, null);
    } finally {
      result.close();
    }
  }
});

test('接口不通或返回非 2xx 时放行（兜底窗口不拿网络问题当理由）', async () => {
  for (const options of [{ fail: true }, { notFound: true }]) {
    const result = await boot({ clientVersion: '0.0.1', ...options });
    try {
      assert.equal(result.state.blocked, false);
      assert.equal(result.overlay, null);
    } finally {
      result.close();
    }
  }
});

test('版本占位符没被构建替换时放行，并留下可排查的警告', async () => {
  const result = await boot({
    clientVersion: null,
    policy: { min_client_version: '0.10.20', enforced: true, release_url: 'https://example.test/dl' },
  });
  try {
    assert.equal(result.state.blocked, false);
    assert.equal(result.overlay, null);
    assert.ok(
      result.warnings.some((line) => line.includes('强制更新')),
      `缺少可比较版本时应当警告，实际：${result.warnings.join(' | ')}`
    );
  } finally {
    result.close();
  }
});
