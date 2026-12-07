import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';

// Go 侧的 `ListOperations` 返回的是切片：账本里一条事务都没有时，Go 把它序列化成
// `null`（生成的绑定也写着 `OperationDetail[] | null`）。修复已安装模组一按下去
// 就会对它直接 `.find(...)`，于是 Android 上拿到
// `Cannot read properties of null (reading 'find')`。
//
// 归一化只能有一个归属：原生绑定这一侧的契约写成 `Operation[]`，那么「null 就是
// 空列表」必须由桥接层决定，调用点各自 Array.isArray 一遍就是第二个归属。
const desktop = fileURLToPath(new URL('../', import.meta.url));

/** 挂上真实 `wails.ts`，只把原生绑定换成替身。 */
async function loadBridge(native: Record<string, unknown>) {
  const temporary = await mkdtemp(path.join(desktop, '.wails-list-operations-test-'));
  const output = path.join(temporary, 'bridge.mjs');
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./wails.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'node', packages: 'external',
    define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'wails-native-fixture', setup(builder) {
      builder.onResolve({ filter: /\/wailsNative$/ }, () => ({ path: 'native', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: [
        "export const BROWSER_MODE_ERROR = 'browser_mode_manual_path';",
        'export const loadNative = () => globalThis.__listOperationsFixture.native;',
        'export const rejectBrowserMode = () => Promise.reject(new Error(BROWSER_MODE_ERROR));',
      ].join('\n') }));
    } }],
  });
  await writeFile(output, bundle.outputFiles[0].contents);
  (globalThis as any).__listOperationsFixture = { native };
  const module = await import(pathToFileURL(output).href);
  await rm(temporary, { recursive: true, force: true });
  return module as typeof import('./wails');
}

test('ListOperations: 账本为空时 Go 返回 null，桥接层必须给出空列表', async () => {
  const bridge = await loadBridge({ ListOperations: () => Promise.resolve(null) });
  assert.deepEqual(await bridge.ListOperations(), []);
});

test('ListOperations: 后端返回数组时原样透传', async () => {
  const operations = [{ operation_id: 'op_1', state: 'recoverable' }];
  const bridge = await loadBridge({ ListOperations: () => Promise.resolve(operations) });
  assert.deepEqual(await bridge.ListOperations(), operations);
});

test('ListOperations: 绑定里没有这个方法时同样是空列表', async () => {
  const bridge = await loadBridge({});
  assert.deepEqual(await bridge.ListOperations(), []);
});
