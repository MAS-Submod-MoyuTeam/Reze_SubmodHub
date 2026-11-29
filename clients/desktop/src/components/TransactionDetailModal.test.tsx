import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  describeRecoveryAvailability,
  StateBadge,
  TransactionDetailModal,
  buildDiagnostics,
} from './TransactionDetailModal';
import type { Operation } from '../types/client';
import { translate } from '../i18n/translate';

function makeOperation(override?: Partial<Operation>): Operation {
  return {
    operation_id: 'op_detail_1',
    installation_id: 'inst_1',
    mod_id: 'submod_detail_1',
    mod_title: 'Detail Test Submod',
    version_id: 'ver_1',
    version_str: '1.2.0',
    kind: 'install',
    state: 'committed',
    phase: 'committed',
    progress: {
      stage: '操作已成功提交',
      processed_files: 8,
      total_files: 8,
      bytes_processed: 0,
      total_bytes: 0,
      percent: 100,
    },
    backup_id: 'snapshot_op_detail_1',
    created_at: '2026-10-23T16:00:00Z',
    updated_at: '2026-10-23T16:00:10Z',
    can_rollback: false,
    ...override,
  };
}


// 文案来自字典：这里用中文 t 校验，其余调用的语义不变。
const tZh = (key: string, vars?: Record<string, string | number>) => translate('zh', key, vars);
const describeRecoveryAvailabilityWith = (op: Parameters<typeof describeRecoveryAvailability>[0]) =>
  describeRecoveryAvailability(op, tZh);

function renderDetail(op: Operation): string {
  return renderToStaticMarkup(
    <TransactionDetailModal op={op} onClose={() => {}} onRecoverOperation={() => {}} />
  );
}

test('describeRecoveryAvailability: a failed status query is "unknown", not "material missing"', () => {
  assert.deepEqual(describeRecoveryAvailabilityWith(makeOperation({ state: 'query_failed', can_rollback: false })), {
    label: '结果未知：查不到服务器状态',
    tone: 'unknown',
  });
});

test('StateBadge: only the states the backend can send have bespoke badges', () => {
  for (const state of ['planned', 'recoverable', 'committed', 'rolled_back', 'needs_manual_recovery', 'query_failed'] as const) {
    const html = renderToStaticMarkup(<StateBadge state={state} />);
    assert.match(html, new RegExp(`${state}[（(]`), `expected a labelled badge for ${state}`);
  }

  // Retired vocabulary (downloading / scanning / backed_up / writing / blocked /
  // unknown) must no longer invent a progress or fault label.
  const retired = renderToStaticMarkup(<StateBadge state={'writing' as Operation['state']} />);
  assert.match(retired, />writing</);
  assert.doesNotMatch(retired, /正在写入/);
  assert.doesNotMatch(retired, /animate-pulse/);
});

test('describeRecoveryAvailability: only missing material on a live transaction reads as a fault', () => {
  assert.deepEqual(describeRecoveryAvailabilityWith(makeOperation({ state: 'recoverable', can_rollback: true })), {
    label: '恢复材料齐全，可以安全回滚',
    tone: 'ready',
  });
  assert.deepEqual(describeRecoveryAvailabilityWith(makeOperation({ state: 'committed', can_rollback: false })), {
    label: '事务已提交：没有要回滚的内容',
    tone: 'finished',
  });
  assert.deepEqual(describeRecoveryAvailabilityWith(makeOperation({ state: 'rolled_back', can_rollback: false })), {
    label: '事务已回滚，没有待处理的改动',
    tone: 'finished',
  });
  assert.deepEqual(
    describeRecoveryAvailabilityWith(makeOperation({ state: 'needs_manual_recovery', can_rollback: false })),
    { label: '恢复材料缺失，需要手动处理', tone: 'blocked' }
  );
});

test('TransactionDetailModal: a finished transaction never claims a missing recovery material', () => {
  const html = renderDetail(makeOperation({ state: 'committed', can_rollback: false }));

  assert.match(html, /role="dialog"/);
  assert.match(html, /事务已提交：没有要回滚的内容/);
  assert.doesNotMatch(html, /恢复材料缺失/);
  // Committed transactions have no rollback action to offer.
  assert.doesNotMatch(html, /安全回滚/);
});

test('TransactionDetailModal: conflict path and hashes render only when the backend supplies them', () => {
  const conflict = renderDetail(
    makeOperation({
      state: 'needs_manual_recovery',
      can_rollback: true,
      conflict_path: 'game/submods/ExtraPlus/extraplus.rpy',
      expected_hash: 'a'.repeat(64),
      actual_hash: 'b'.repeat(64),
      error: { code: 'external_change', message: '目标文件已被外部修改' },
    })
  );

  assert.match(conflict, /冲突文件路径/);
  assert.match(conflict, /game\/submods\/ExtraPlus\/extraplus\.rpy/);
  assert.match(conflict, /安装记录里的 SHA-256/);
  assert.match(conflict, /磁盘上的 SHA-256/);
  assert.match(conflict, /恢复材料齐全，可以安全回滚/);
  assert.match(conflict, /重新校验并安全回滚/);

  const healthy = renderDetail(makeOperation({ state: 'committed', can_rollback: false }));

  // Regression: conflict_path used to mirror the journal's LastPath, so every
  // committed operation advertised a conflict that never happened.
  assert.doesNotMatch(healthy, /冲突文件路径/);
  assert.doesNotMatch(healthy, /安装记录里的 SHA-256/);
  assert.doesNotMatch(healthy, /磁盘上的 SHA-256/);
});

test('TransactionDetailModal: no byte counters, because the backend never fills them', () => {
  const html = renderDetail(
    makeOperation({
      progress: {
        stage: '正在应用文件变更 (3/8)',
        processed_files: 3,
        total_files: 8,
        bytes_processed: 0,
        total_bytes: 0,
        percent: 37,
      },
    })
  );

  assert.doesNotMatch(html, /字节/);
  assert.doesNotMatch(html, /NaN/);
  // File-level progress is still the real signal and must stay visible.
  assert.ok(
    html.includes(tZh('txDetail.progressSummary', { processed: 3, total: 8, percent: 37 })),
    'file-level progress must stay visible',
  );
});

test('TransactionDetailModal: the JSON disclosure and the copy payload are the same document', () => {
  const op = makeOperation({ state: 'needs_manual_recovery', can_rollback: true, conflict_path: 'a/b.rpy' });
  const html = renderDetail(op);
  const payload = buildDiagnostics(op);

  assert.ok(html.includes(tZh('txDetail.copyDiagnostics')));
  assert.deepEqual(JSON.parse(payload).operation, JSON.parse(JSON.stringify(op)));
  // The disclosure prints the whole payload (exported_at included), not just the operation.
  assert.ok(html.includes('&quot;exported_at&quot;'), 'expected the exported_at wrapper in the disclosure');
  assert.ok(html.includes('&quot;conflict_path&quot;'), 'expected operation fields in the disclosure');
});
