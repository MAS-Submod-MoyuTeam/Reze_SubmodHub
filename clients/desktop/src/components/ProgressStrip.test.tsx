import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ExecutionProgressBar } from './ExecutionProgressBar';
import { IntegrityVerifyProgressBar } from './IntegrityVerifyProgressBar';
import type { ExecutionSession } from '../types/client';

/**
 * 顶部两条横条共用一套轨道（ProgressStrip），这里固定住三件事：
 * 1. 安装进度条的文案/百分比没有因为抽出骨架而变；
 * 2. 校验进度条真的按 done/total 推进，并且同一时间只有一个角色为 progressbar 的轨道；
 * 3. 总量还是 0 时不假装 0%，而是脉冲条。
 */

function session(overrides?: Partial<ExecutionSession> & { progress?: Partial<ExecutionSession['operation']['progress']> }): ExecutionSession {
  return {
    operation_id: 'op_1',
    installation_id: 'inst_1',
    plan_id: 'plan_1',
    kind: 'install',
    mod_title: 'Test Submod',
    mod_id: 'submod_1',
    is_finished: false,
    operation: {
      operation_id: 'op_1',
      installation_id: 'inst_1',
      mod_id: 'submod_1',
      mod_title: 'Test Submod',
      version_id: 'ver_1',
      version_str: '1.0.0',
      kind: 'install',
      state: 'applying',
      progress: {
        stage: 'progress.stage.applying',
        processed_files: 3,
        total_files: 10,
        bytes_processed: 0,
        total_bytes: 0,
        percent: 30,
        ...overrides?.progress,
      },
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
    ...overrides,
  } as ExecutionSession;
}

function progressbarMarkup(html: string): string[] {
  return html.match(/<div [^>]*role="progressbar"[^>]*>/g) ?? [];
}

test('ExecutionProgressBar still renders one track with the reported percent', () => {
  const html = renderToStaticMarkup(<ExecutionProgressBar session={session()} />);

  assert.match(html, /正在安装：Test Submod/);
  assert.equal(progressbarMarkup(html).length, 1);
  assert.match(html, /aria-valuenow="30"/);
  assert.match(html, /width:30%/);
});

test('ExecutionProgressBar shows a full bar once the operation is committed', () => {
  const html = renderToStaticMarkup(
    <ExecutionProgressBar session={session({ is_finished: true, operation: { ...session().operation, state: 'committed' } })} />,
  );

  assert.match(html, /安装成功：Test Submod/);
  assert.match(html, /aria-valuenow="100"/);
  assert.doesNotMatch(html, /animate-pulse/);
});

test('IntegrityVerifyProgressBar advances with the verified mod count', () => {
  const html = renderToStaticMarkup(
    <IntegrityVerifyProgressBar done={2} total={8} currentTitle="Example Mod" />,
  );

  assert.match(html, /正在校验文件完整性/);
  assert.match(html, /正在核对：Example Mod/);
  assert.match(html, /25% · 2\/8 个模组/);
  assert.equal(progressbarMarkup(html).length, 1);
  assert.match(html, /aria-valuenow="25"/);
  assert.match(html, /width:25%/);
});

test('IntegrityVerifyProgressBar pulses instead of claiming 0% before it knows the total', () => {
  const html = renderToStaticMarkup(<IntegrityVerifyProgressBar done={0} total={0} />);

  assert.match(html, /正在准备比对各模组的账本哈希/);
  assert.match(html, /animate-pulse/);
  assert.doesNotMatch(html, /aria-valuenow="0"/);
});
