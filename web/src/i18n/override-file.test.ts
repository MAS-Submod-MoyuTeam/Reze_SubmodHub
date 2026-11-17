/**
 * 导出/导入文件的形状与语义。
 *
 * 这里钉的是三条最容易在界面上看不出来的事：
 * 1. 导出再导入必须幂等（否则「备份一下」会凭空多出改动）；
 * 2. 空值是删除、空白等于没填，导入不会把空串写进覆盖；
 * 3. 语言写错、条目形状不对要整份拒绝，而键名不认识只跳过——键随版本变化，
 *    语言是我们自己的契约。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  I18N_FILE_FORMAT,
  I18N_FILE_VERSION,
  buildOverrideFile,
  diffOverrideImport,
  overrideFileName,
  parseOverrideFile,
} from './override-file';
import { buildRows, type OverrideMap } from './overrides';
import { messages } from './dictionary';

const KEYS = ['admin.tabI18n', 'catalog.title'] as const;

const dictionary = {
  zh: { 'admin.tabI18n': '多语言', 'catalog.title': '模组库' },
  en: { 'admin.tabI18n': 'Languages', 'catalog.title': 'Library' },
};

test('导出的文件能原样导入，且不产生任何改动', () => {
  const overrides: OverrideMap = {
    'admin.tabI18n': { all: 'Langs' },
    'catalog.title': { zh: '模组目录', en: 'Catalog' },
  };
  const rows = buildRows(KEYS, dictionary, overrides);
  const file = buildOverrideFile(rows, '2026-11-17T05:00:00.000Z');

  assert.equal(file.format, I18N_FILE_FORMAT);
  assert.equal(file.version, I18N_FILE_VERSION);
  assert.equal(file.locales.length, 2);
  assert.equal(file.entries.length, 2);
  // 基线随文件走，翻译不必回管理页对照
  assert.equal(file.entries[0].baseline.zh, '多语言');
  assert.deepEqual(file.entries[0].values, { all: 'Langs' });

  const parsed = parseOverrideFile(JSON.stringify(file), KEYS);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const diff = diffOverrideImport(parsed.entries, overrides);
  assert.equal(diff.edits.length, 0);
  assert.equal(diff.unchanged, 2);
});

test('没有覆盖的键导出成空对象，导入时不会误删别人的覆盖', () => {
  const rows = buildRows(KEYS, dictionary, {});
  const file = buildOverrideFile(rows, '2026-11-17T05:00:00.000Z');
  assert.deepEqual(file.entries[0].values, {});

  const parsed = parseOverrideFile(JSON.stringify(file), KEYS);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  // 服务端此刻有两条覆盖：空值必须被判定为「删除」，而不是「一致」
  const diff = diffOverrideImport(parsed.entries, {
    'admin.tabI18n': { zh: '多语言' },
    'catalog.title': { en: 'Library' },
  });
  assert.equal(diff.removed, 2);
  assert.equal(diff.updated, 0);
  assert.deepEqual(diff.edits, [
    { key: 'admin.tabI18n', values: {} },
    { key: 'catalog.title', values: {} },
  ]);
});

test('新增、改写、删除、一致各自计数', () => {
  const entries = new Map<string, Record<string, string>>([
    ['a.b', { zh: '新' }],
    ['a.c', { zh: '改了' }],
    ['a.d', {}],
    ['a.e', { zh: '一样' }],
  ]);
  const diff = diffOverrideImport(entries, {
    'a.c': { zh: '旧的' },
    'a.d': { zh: '待删' },
    'a.e': { zh: '一样' },
  });
  assert.equal(diff.added, 1);
  assert.equal(diff.updated, 1);
  assert.equal(diff.removed, 1);
  assert.equal(diff.unchanged, 1);
  assert.equal(diff.edits.length, 3);
});

test('空白值等于没填：不会被当成覆盖写进去', () => {
  const text = JSON.stringify({
    format: I18N_FILE_FORMAT,
    version: I18N_FILE_VERSION,
    exported_at: '2026-11-17T05:00:00.000Z',
    locales: ['zh', 'en'],
    entries: [{ key: 'admin.tabI18n', baseline: {}, values: { zh: '  ', en: ' Languages ' } }],
  });
  const parsed = parseOverrideFile(text, KEYS);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.entries.get('admin.tabI18n'), { en: 'Languages' });
});

test('字典里没有的键跳过并回报，不影响其余条目', () => {
  const text = JSON.stringify({
    format: I18N_FILE_FORMAT,
    version: I18N_FILE_VERSION,
    exported_at: '2026-11-17T05:00:00.000Z',
    locales: ['zh', 'en'],
    entries: [
      { key: 'admin.tabI18n', baseline: {}, values: { zh: '多语言' } },
      { key: 'gone.key', baseline: {}, values: { zh: '已经删掉的键' } },
    ],
  });
  const parsed = parseOverrideFile(text, KEYS);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.entries.size, 1);
  assert.deepEqual(parsed.unknownKeys, ['gone.key']);
});

test('格式不对的文件整份拒绝，并给出拒绝原因', () => {
  const cases: [string, string][] = [
    ['not json at all', 'invalid_json'],
    [JSON.stringify({ format: 'something-else', version: 1, entries: [] }), 'unsupported_format'],
    [JSON.stringify({ format: I18N_FILE_FORMAT, version: 99, entries: [] }), 'unsupported_format'],
    [JSON.stringify({ format: I18N_FILE_FORMAT, version: I18N_FILE_VERSION, entries: [] }), 'empty_file'],
    [
      JSON.stringify({ format: I18N_FILE_FORMAT, version: I18N_FILE_VERSION, entries: [{ key: 'Bad Key', values: {} }] }),
      'invalid_entry',
    ],
    [
      JSON.stringify({ format: I18N_FILE_FORMAT, version: I18N_FILE_VERSION, entries: [{ key: 'a.b', values: { ja: 'あ' } }] }),
      'unknown_locale',
    ],
    [
      JSON.stringify({ format: I18N_FILE_FORMAT, version: I18N_FILE_VERSION, entries: [{ key: 'a.b', values: { zh: 1 } }] }),
      'invalid_entry',
    ],
  ];
  for (const [text, issue] of cases) {
    const parsed = parseOverrideFile(text, KEYS);
    assert.equal(parsed.ok, false, text);
    if (parsed.ok) continue;
    assert.equal(parsed.issue, issue, text);
  }
});

test('只有不认识的键也算空文件：多半是拿错了版本', () => {
  const text = JSON.stringify({
    format: I18N_FILE_FORMAT,
    version: I18N_FILE_VERSION,
    entries: [{ key: 'gone.key', baseline: {}, values: { zh: 'x' } }],
  });
  const parsed = parseOverrideFile(text, KEYS);
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.issue, 'empty_file');
  assert.equal(parsed.detail, 'gone.key');
});

test('超过体积上限直接拒绝', () => {
  const parsed = parseOverrideFile('{}', KEYS, 3 * 1024 * 1024);
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.issue, 'too_large');
});

test('文件名带版本与时间，便于并排比对两份导出', () => {
  const name = overrideFileName('0.10.8', new Date(2026, 10, 17, 12, 55));
  assert.equal(name, 'submodhub-i18n-0.10.8-20261117-1255.json');
  assert.equal(overrideFileName('', new Date(2026, 0, 2, 3, 4)), 'submodhub-i18n-dev-20260102-0304.json');
});

test('真实字典导出的整表能通过自己的解析', () => {
  const keys = Object.keys(messages.zh);
  const rows = buildRows(keys, messages, {});
  const file = buildOverrideFile(rows, '2026-11-17T05:00:00.000Z');
  assert.equal(file.entries.length, keys.length);
  const parsed = parseOverrideFile(JSON.stringify(file), keys);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.entries.size, keys.length);
  assert.deepEqual(parsed.unknownKeys, []);
});
