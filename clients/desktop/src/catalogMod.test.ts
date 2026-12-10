import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchLinkedMod, toModSummary } from './catalogMod';
import type { CatalogEntry } from '../../../ui/catalog-api';

const entry: CatalogEntry = {
  mod: {
    id: 'mod_link',
    title: 'Linked',
    summary: { zh: '从链接打开' },
    tags: ['限制'],
    latest_version_id: 'v_link',
    author: undefined,
    supported_platforms: ['windows', 'android'],
    downloads_count: 7,
  },
  version: { id: 'v_link', mod_id: 'mod_link', version: '1.2.3', state: 'published', size_bytes: 9, sha256: 'b'.repeat(64) },
};

test('目录条目映射成详情用的 ModSummary：版本字段只认最新版本', () => {
  const mod = toModSummary(entry, '未知作者');
  assert.equal(mod.id, 'mod_link');
  assert.equal(mod.latest_version_id, 'v_link');
  assert.equal(mod.latest_version, '1.2.3');
  assert.equal(mod.size_bytes, 9);
  assert.equal(mod.sha256, 'b'.repeat(64));
  // 服务端没给作者时用调用方给的兜底文案，而不是留空字符串。
  assert.deepEqual(mod.author, { id: '', display_name: '未知作者' });
  assert.deepEqual(mod.description, { zh: '从链接打开' }, 'description 缺省时回落到 summary');
});

test('目录里没有的模组按 id 拉取，取不到就返回 null', async () => {
  const urls: string[] = [];
  const fetcher = async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith('/mods/mod_link')) {
      return Response.json({ id: 'mod_link', title: 'Linked', summary: { zh: '从链接打开' }, latest_version_id: 'v_link', tags: ['限制'] });
    }
    if (url.endsWith('/mods/mod_link/versions/v_link')) {
      return Response.json({ id: 'v_link', mod_id: 'mod_link', version: '1.2.3', state: 'published', size_bytes: 9, sha256: 'b'.repeat(64) });
    }
    return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
  };

  const mod = await fetchLinkedMod('mod_link', 'https://api.example/api/v1', '未知作者', fetcher as typeof fetch);
  assert.equal(mod?.id, 'mod_link');
  assert.deepEqual(urls, [
    'https://api.example/api/v1/mods/mod_link',
    'https://api.example/api/v1/mods/mod_link/versions/v_link',
  ]);

  // 服务端说没有就是没有：调用方据此提示「链接已失效」，不伪造一个只有 id 的对象。
  assert.equal(await fetchLinkedMod('mod_gone', 'https://api.example/api/v1', '未知作者', fetcher as typeof fetch), null);
});
