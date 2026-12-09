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
  suggest_client_version?: string;
  suggest_lag_major?: number;
  suggest_lag_minor?: number;
  suggest_lag_patch?: number;
}

/** 守卫算出来的建议更新结论（供 React 侧读取）。 */
interface Suggestion {
  rule: 'version' | 'lag';
  dimension?: 'major' | 'minor' | 'patch';
  target: string;
  clientVersion: string;
  serverVersion: string;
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
    __SUBMODHUB_BOOT__?: {
      ready: Promise<{ blocked: boolean; clientVersion: string; policy: Policy | null; suggestion: Suggestion | null }>;
    };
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

test('建议更新：落后 1 个小版本就建议，但不拦人', async () => {
  const result = await boot({
    clientVersion: '0.10.17',
    policy: {
      server_version: '0.11.0',
      enforced: false,
      min_client_version: '',
      suggest_lag_major: 1,
      suggest_lag_minor: 1,
      suggest_lag_patch: 10,
    },
  });
  try {
    assert.equal(result.state.blocked, false, '建议更新绝不能拦人');
    assert.equal(result.overlay, null);
    assert.equal(result.state.suggestion?.rule, 'lag');
    assert.equal(result.state.suggestion?.dimension, 'minor');
    assert.equal(result.state.suggestion?.target, '0.11.0');
    assert.equal(result.state.suggestion?.clientVersion, '0.10.17');
    assert.equal(result.state.suggestion?.serverVersion, '0.11.0');
  } finally {
    result.close();
  }
});

test('建议更新：补丁落后到阈值才建议', async () => {
  const policy = {
    server_version: '0.10.20',
    min_client_version: '',
    enforced: false,
    suggest_lag_major: 1,
    suggest_lag_minor: 1,
    suggest_lag_patch: 10,
  };
  // 0.10.20 与 0.10.10 差 10 个补丁：正好到线。
  const atLine = await boot({ clientVersion: '0.10.10', policy });
  try {
    assert.equal(atLine.state.suggestion?.dimension, 'patch');
  } finally {
    atLine.close();
  }
  // 差 9 个补丁：还不到线，不打扰。
  const below = await boot({ clientVersion: '0.10.11', policy });
  try {
    assert.equal(below.state.blocked, false);
    assert.equal(below.state.suggestion, null);
  } finally {
    below.close();
  }
});

test('建议更新：指定版本优先，且满足后不再提示', async () => {
  const policy = {
    server_version: '0.10.20',
    min_client_version: '',
    enforced: false,
    suggest_client_version: '0.11.0',
    // 落后阈值也在配置里，但既然指定了版本就不再参与判断。
    suggest_lag_major: 1,
    suggest_lag_minor: 1,
    suggest_lag_patch: 1,
  };
  const behind = await boot({ clientVersion: '0.10.17', policy });
  try {
    assert.equal(behind.state.suggestion?.rule, 'version');
    assert.equal(behind.state.suggestion?.target, '0.11.0');
  } finally {
    behind.close();
  }

  const satisfied = await boot({ clientVersion: '0.11.0', policy });
  try {
    assert.equal(satisfied.state.suggestion, null);
  } finally {
    satisfied.close();
  }
});

test('建议更新：指定版本高于客户端但落后阈值未触发时，不再退回落后规则', async () => {
  // 指定版本已经满足（0.10.18 <= 客户端 0.10.19），而补丁只落后 1 个：不该因为
  // 「落后阈值恰好也很小」反而提示。指定版本存在时它说了算。
  const result = await boot({
    clientVersion: '0.10.19',
    policy: {
      server_version: '0.10.20',
      enforced: false,
      min_client_version: '',
      suggest_client_version: '0.10.18',
      suggest_lag_major: 1,
      suggest_lag_minor: 1,
      suggest_lag_patch: 1,
    },
  });
  try {
    assert.equal(result.state.suggestion, null);
  } finally {
    result.close();
  }
});

test('建议更新：被强制更新拦下时不再给建议', async () => {
  const result = await boot({
    clientVersion: '0.10.17',
    policy: {
      server_version: '0.10.20',
      min_client_version: '0.11.0',
      enforced: true,
      release_url: 'https://example.test/dl',
      suggest_lag_major: 1,
      suggest_lag_minor: 1,
      suggest_lag_patch: 1,
    },
  });
  try {
    assert.equal(result.state.blocked, true);
    assert.equal(result.state.suggestion, null);
  } finally {
    result.close();
  }
});

test('建议更新：阈值全为 0 等于关闭', async () => {
  const result = await boot({
    clientVersion: '0.1.0',
    policy: { server_version: '0.10.20', enforced: false, min_client_version: '' },
  });
  try {
    assert.equal(result.state.blocked, false);
    assert.equal(result.state.suggestion, null);
  } finally {
    result.close();
  }
});
