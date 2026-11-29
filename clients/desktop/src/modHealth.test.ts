import assert from 'node:assert/strict';
import test from 'node:test';

import { compareVersions, resolveHasUpdate, summarizeIntegrity, type IntegrityTotals } from './modHealth';
import { translate } from './/i18n/translate';

const tZh = (key: string, vars?: Record<string, string | number>) => translate('zh', key, vars);


test('compareVersions compares numeric segments and pads missing ones', () => {
  assert.equal(compareVersions('1.2.0', '1.2.0'), 0);
  assert.equal(compareVersions('1.2.0', '1.3.0'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('2.0', '2.0.0'), 0);
  assert.equal(compareVersions('v1.2.3', '1.2.4'), -1);
  assert.equal(compareVersions('1.2.3-beta.1', '1.2.3'), 0);
  assert.equal(compareVersions('nightly', '1.0.0'), null);
});

test('resolveHasUpdate only claims an update when the catalog version is genuinely newer', () => {
  const base = { installedVersionId: 'ver_1', installedVersion: '1.2.0' };

  assert.equal(resolveHasUpdate({ ...base, latestVersionId: 'ver_2', latestVersion: '1.3.0' }), true);
  assert.equal(resolveHasUpdate({ ...base, latestVersionId: 'ver_1', latestVersion: '1.2.0' }), false);
  assert.equal(resolveHasUpdate({ ...base, latestVersionId: 'ver_2', latestVersion: '1.1.0' }), false);
  // 标识不同但版本号相同（重新上传同版本）：不算更新。
  assert.equal(resolveHasUpdate({ ...base, latestVersionId: 'ver_9', latestVersion: '1.2.0' }), false);
});

test('resolveHasUpdate stays false when there is nothing provable', () => {
  const installed = { installedVersionId: 'ver_1', installedVersion: '1.2.0' };

  // 目录里没有这个模组 / 没有可发布的版本。
  assert.equal(resolveHasUpdate({ ...installed }), false);
  assert.equal(resolveHasUpdate({ ...installed, latestVersionId: 'ver_2', latestVersion: '' }), false);
  // 本地版本未知：未收纳、散落项。
  assert.equal(resolveHasUpdate({ installedVersionId: '', installedVersion: '未收纳', latestVersionId: 'ver_2', latestVersion: '1.3.0' }), false);
  assert.equal(resolveHasUpdate({ installedVersionId: '', installedVersion: '', latestVersionId: 'ver_2', latestVersion: '1.3.0' }), false);
  // 版本号都不可解析时，只能靠标识是否相同下结论。
  assert.equal(resolveHasUpdate({ installedVersionId: 'a', installedVersion: 'nightly', latestVersionId: 'b', latestVersion: 'canary' }), true);
  assert.equal(resolveHasUpdate({ installedVersionId: 'a', installedVersion: 'nightly', latestVersionId: 'a', latestVersion: 'canary' }), false);
});

function totals(overrides: Partial<IntegrityTotals> = {}): IntegrityTotals {
  return {
    modCount: 2,
    checkedFiles: 12,
    driftedFiles: 0,
    overriddenFiles: 0,
    unmanagedFiles: 0,
    unreadableMods: [],
    ...overrides,
  };
}

test('summarizeIntegrity reports a clean ledger without inventing numbers', () => {
  const summary = summarizeIntegrity(totals(), tZh);
  assert.equal(summary.tone, 'info');
  assert.match(summary.text, /已安装文件 12 个，全部和安装记录一致/);
});

test('summarizeIntegrity separates drift, layered overrides, and files without a ledger', () => {
  const summary = summarizeIntegrity(totals({ driftedFiles: 3, overriddenFiles: 2, unmanagedFiles: 7 }), tZh);
  assert.equal(summary.tone, 'warn');
  assert.match(summary.text, /已安装文件 12 个，其中 3 个和安装记录对不上/);
  assert.match(summary.text, /2 个文件被其他模组覆盖（分层结果，不算外部改动）/);
  // 没有账本的散落文件不能被算进「与账本一致」。
  assert.match(summary.text, /7 个散落文件没有安装记录，没参与比对/);
  assert.doesNotMatch(summary.text, /全部和安装记录一致/);
});

test('summarizeIntegrity refuses to claim an all-clear when nothing was checked', () => {
  const empty = summarizeIntegrity(totals({ modCount: 0 }), tZh);
  assert.equal(empty.tone, 'warn');
  assert.match(empty.text, /还没有校验：当前没有已安装的模组/);

  const noLedger = summarizeIntegrity(totals({ checkedFiles: 0, unmanagedFiles: 4 }), tZh);
  assert.equal(noLedger.tone, 'warn');
  assert.match(noLedger.text, /没有已安装的文件可以比对/);

  const unreadable = summarizeIntegrity(totals({ unreadableMods: ['A', 'B'] }), tZh);
  assert.equal(unreadable.tone, 'warn');
  assert.match(unreadable.text, /2 个模组的文件清单读不出来/);
});
