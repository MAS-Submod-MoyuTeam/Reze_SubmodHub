/**
 * 覆盖层的纯逻辑：解析、查找、占位符比对、搜索筛选。
 *
 * 这些规则如果只靠界面验证，最典型的事故是「删掉一个占位符后句子照样能显示，
 * 但少了主语或数量」，所以把它们钉在纯函数层面。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OVERRIDE_ALL,
  buildRows,
  cleanOverrideValues,
  collectPlaceholders,
  filterRows,
  namespacesOf,
  overrideStats,
  overrideTextFor,
  overrideValuesEqual,
  parseOverrideMap,
  placeholderMismatch,
  rowProblems,
} from './overrides';

const baseline = {
  zh: {
    'admin.save': '保存',
    'catalog.count': '共 {count} 条',
    'catalog.range': '{from}-{to} / {total}',
  },
  en: {
    'admin.save': 'Save',
    'catalog.count': '{count} mods',
    'catalog.range': '{from}-{to} of {total}',
  },
};

test('parseOverrideMap 丢掉空值与非对象条目，保留 all 伪语言', () => {
  const parsed = parseOverrideMap({
    'admin.save': { zh: ' 保存副本 ', en: '', all: ' Store ' },
    'catalog.count': { zh: '   ' },
    'catalog.range': 'not-an-object',
    'catalog.bad': { zh: 42 },
  });
  assert.deepEqual(parsed, { 'admin.save': { zh: '保存副本', all: 'Store' } });
  assert.deepEqual(parseOverrideMap(null), {});
  assert.deepEqual(parseOverrideMap(['x']), {});
});

test('overrideTextFor 具体语言优先于 all', () => {
  const overrides = { 'admin.save': { zh: '存', all: 'Store' } };
  assert.equal(overrideTextFor(overrides, 'admin.save', 'zh'), '存');
  assert.equal(overrideTextFor(overrides, 'admin.save', 'en'), 'Store');
  assert.equal(overrideTextFor(overrides, 'admin.save', 'ja'), 'Store');
  assert.equal(overrideTextFor(overrides, 'missing', 'zh'), null);
  assert.equal(overrideTextFor(null, 'admin.save', 'zh'), null);
});

test('collectPlaceholders 只认单层花括号，忽略转义与空白', () => {
  assert.deepEqual(collectPlaceholders('共 {count} 条 {from}-{to}'), ['count', 'from', 'to']);
  assert.deepEqual(collectPlaceholders('{{literal}} {ok}'), ['ok']);
  assert.deepEqual(collectPlaceholders('{ spaced }'), []);
  assert.deepEqual(collectPlaceholders('没有占位符'), []);
});

test('placeholderMismatch 同时报告缺少与多出的占位符', () => {
  assert.equal(placeholderMismatch('共 {count} 条', '共 {count} 个'), null);
  assert.deepEqual(placeholderMismatch('共 {count} 条', '共 条'), { missing: ['count'], extra: [] });
  assert.deepEqual(placeholderMismatch('共 {count} 条', '共 {total} 条'), { missing: ['count'], extra: ['total'] });
  // 空覆盖等于退回基线，不参与比对。
  assert.equal(placeholderMismatch('共 {count} 条', '   '), null);
  assert.deepEqual(placeholderMismatch(undefined, '{count}'), { missing: [], extra: ['count'] });
});

test('all 覆盖要对每种语言的基线都成立', () => {
  // rowProblems 收的是「同一个键在各语言下的基线文本」，不是整份字典。
  const baselineWithDifferentPlaceholders = {
    zh: '{from}-{to}',
    en: '{from}-{to}-{total}',
  };
  const problems = rowProblems(baselineWithDifferentPlaceholders, { all: '{from}-{to}' });
  assert.deepEqual(problems.en, { missing: ['total'], extra: [] });
  assert.equal(problems.zh, undefined);

  // 具体语言的覆盖优先，all 只在该语言没有自己的文本时才参与判断。
  const overridden = rowProblems(baselineWithDifferentPlaceholders, { all: '{from}', en: '{from}-{to}-{total}' });
  assert.deepEqual(overridden.zh, { missing: ['to'], extra: [] });
  assert.equal(overridden.en, undefined);
});

test('buildRows 与 overrideStats 把基线、覆盖、问题铺成行', () => {
  const rows = buildRows(Object.keys(baseline.zh), baseline, {
    'catalog.count': { zh: '共 {count} 个条目' },
    'admin.save': { zh: '{oops}' },
  });
  assert.equal(rows.length, 3);
  assert.equal(overrideStats(rows).total, 3);
  assert.equal(overrideStats(rows).overridden, 2);
  assert.equal(overrideStats(rows).problems, 1);
  const save = rows.find((row) => row.key === 'admin.save');
  assert.equal(save?.baseline.en, 'Save');
  assert.deepEqual(save?.problems.zh, { missing: [], extra: ['oops'] });
});

test('filterRows 支持键名、任一语言原文、命名空间与状态筛选', () => {
  const rows = buildRows(Object.keys(baseline.zh), baseline, { 'catalog.count': { zh: '共 {count} 个条目' } });
  const keys = (query: Parameters<typeof filterRows>[1]) => filterRows(rows, query).map((row) => row.key);

  assert.deepEqual(keys({ text: '共' }), ['catalog.count']);
  assert.deepEqual(keys({ text: 'SAVE' }), ['admin.save']);
  assert.deepEqual(keys({ text: 'mods' }), ['catalog.count']);
  assert.deepEqual(keys({ namespace: 'catalog' }), ['catalog.count', 'catalog.range']);
  assert.deepEqual(keys({ filter: 'overridden' }), ['catalog.count']);
  assert.deepEqual(keys({ filter: 'problems' }), []);
  assert.equal(keys({ text: '不存在' }).length, 0);

  const broken = buildRows(Object.keys(baseline.zh), baseline, { 'admin.save': { zh: '保存{gone}' } });
  assert.deepEqual(filterRows(broken, { filter: 'problems' }).map((row) => row.key), ['admin.save']);
});

test('namespacesOf 取键的第一段并排序', () => {
  assert.deepEqual(namespacesOf(['b.x', 'a.y', 'a.z', 'b']), ['a', 'b']);
});

test('cleanOverrideValues 与 overrideValuesEqual 的空白语义一致', () => {
  assert.deepEqual(cleanOverrideValues({ zh: ' 存 ', en: '', all: '  ', ja: 'x' }), { zh: '存' });
  assert.equal(overrideValuesEqual({ zh: '存 ' }, { zh: '存' }), true);
  assert.equal(overrideValuesEqual({ zh: '存', en: 'Save' }, { zh: '存' }), false);
  // 空对象等于删除覆盖：与「本来就没有覆盖」等价。
  assert.equal(overrideValuesEqual({}, {}), true);
  assert.equal(overrideValuesEqual({ zh: '存' }, {}), false);
});

test('OVERRIDE_ALL 不会和真实语言混淆', () => {
  assert.equal(OVERRIDE_ALL, 'all');
  assert.equal(overrideTextFor({ key: { all: 'x' } }, 'key', 'all'), 'x');
});