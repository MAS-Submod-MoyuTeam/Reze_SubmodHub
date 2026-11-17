/**
 * 覆盖文档的 HTTP 契约：公开读取、管理读取、批量保存。
 *
 * 这里钉两件事：保存请求必须带 CSRF 与 revision（否则服务端只会回 403/409），
 * 以及错误必须原样带上服务端 code——管理页要据此区分「冲突」与「其他失败」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAdminI18n, fetchI18nOverrides, saveI18nEdits, type I18nAdminState } from './i18n-api.js';

const state: I18nAdminState = {
  revision: 7,
  default_language: 'zh',
  locales: ['zh', 'en'],
  overrides: { 'admin.tabI18n': { zh: '多语言', all: 'Languages' } },
  coverage: {
    mods_total: 12,
    mods_missing_english_summary: 3,
    tags_total: 14,
    tags_missing_english_name: 2,
    override_keys: 1,
  },
  override_bytes: 96,
  override_limit_bytes: 262144,
};

test('公开读取走 /i18n 且允许同源凭据', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({ revision: 7, default_language: 'zh', locales: ['zh', 'en'], overrides: {} });
  };
  const result = await fetchI18nOverrides('/api/v1', fetcher);
  assert.equal(result.default_language, 'zh');
  assert.equal(calls[0].url, '/api/v1/i18n');
  assert.equal(calls[0].init?.method, 'GET');
  assert.equal(calls[0].init?.credentials, 'same-origin');
});

test('管理读取走 /admin/i18n 并带回统计与预算', async () => {
  const fetcher: typeof fetch = async (input) => {
    assert.equal(String(input), '/api/v1/admin/i18n');
    return Response.json(state);
  };
  const result = await fetchAdminI18n('/api/v1', fetcher);
  assert.equal(result.override_bytes, 96);
  assert.equal(result.coverage.mods_missing_english_summary, 3);
});

test('保存把修订号与编辑列表放进请求体，并带 CSRF', async () => {
  let sent: { url: string; init?: RequestInit } | null = null;
  const fetcher: typeof fetch = async (input, init) => {
    sent = { url: String(input), init };
    return Response.json({ ...state, revision: 8 });
  };
  const updated = await saveI18nEdits(
    [
      { key: 'admin.tabI18n', values: { zh: '多语言', all: 'Languages' } },
      { key: 'admin.save', values: {} },
    ],
    7,
    'csrf-token',
    '/api/v1',
    fetcher,
  );
  assert.equal(updated.revision, 8);
  assert.equal(sent?.url, '/api/v1/admin/i18n');
  assert.equal(sent?.init?.method, 'PATCH');
  assert.equal(new Headers(sent?.init?.headers).get('X-CSRF-Token'), 'csrf-token');
  assert.deepEqual(JSON.parse(String(sent?.init?.body)), {
    revision: 7,
    edits: [
      { key: 'admin.tabI18n', values: { zh: '多语言', all: 'Languages' } },
      { key: 'admin.save', values: {} },
    ],
  });
});

test('错误保留服务端 code，便于区分冲突与普通失败', async () => {
  const fetcher: typeof fetch = async () =>
    Response.json({ code: 'settings_conflict', message: 'settings revision conflict' }, { status: 409 });
  await assert.rejects(
    () => saveI18nEdits([{ key: 'admin.save', values: { zh: '存' } }], 1, 'csrf', '/api/v1', fetcher),
    /settings_conflict/,
  );
});

test('尾部斜杠的 base 不会拼出双斜杠', async () => {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    urls.push(String(input));
    return Response.json(state);
  };
  await fetchI18nOverrides('/api/v1/', fetcher);
  await fetchAdminI18n('/api/v1/', fetcher);
  assert.deepEqual(urls, ['/api/v1/i18n', '/api/v1/admin/i18n']);
});