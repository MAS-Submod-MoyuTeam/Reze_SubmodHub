import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolboxView, type ToolboxApi } from './ToolboxView';
import { mountTestDom } from './testDom';
import type { Installation } from '../types/client';
import type { ToolboxInfo, ZipSubmodPreview } from '../toolbox/registry';

/**
 * 工具箱的验收面：入口在（导航里有、界面能渲染）、阻塞条件讲清楚、
 * 选完 ZIP 能把「可执行的计划」交回 App。
 *
 * 计划弹窗与事务执行属于商店那条链路，已在 planPreview / PlanPreviewModal 覆盖，
 * 这里只验证工具箱把它接上了。
 */

function installation(overrides: Partial<Installation> = {}): Installation {
  return {
    id: 'inst_1',
    label: 'MAS Portable',
    platform: 'android',
    path_hint: '/storage/emulated/0/MAS',
    permission_state: 'authorized',
    mas_version: '0.12.14',
    is_valid: true,
    is_running: false,
    disk_available_bytes: 6 * 1024 * 1024 * 1024,
    disk_total_bytes: 10 * 1024 * 1024 * 1024,
    last_validated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const toolboxInfo: ToolboxInfo = {
  platform: 'android',
  can_pick_local_archive: true,
  max_archive_bytes: 128 * 1024 * 1024,
  zip_as_submod: { id: 'zip_as_submod', reserved: false },
};

const preview = {
  plan: {},
  archive: {
    path: '/tmp/Cool Mod.zip',
    file_name: 'Cool Mod.zip',
    sha256: 'a'.repeat(64),
    size_bytes: 2048,
  },
  detection: {
    submods: null,
    name: 'Cool Mod',
    name_from_archive: true,
    files: 12,
  },
  mod_id: 'local_cool_mod',
  version_id: 'ver_local_aaaaaaaaaaaa',
  title: 'Cool Mod',
  version: '1.0.0',
  priority: 0,
  is_update: false,
} as unknown as ZipSubmodPreview;

function renderStatic(props: Partial<React.ComponentProps<typeof ToolboxView>> = {}) {
  return renderToStaticMarkup(
    <ToolboxView
      activeInstallation={installation()}
      isGameRunning={false}
      onPlanReady={() => {}}
      {...props}
    />,
  );
}

function fakeApi(overrides: Partial<ToolboxApi> = {}): ToolboxApi {
  return {
    GetToolboxInfo: async () => toolboxInfo,
    PickLocalArchive: async () => '/tmp/Cool Mod.zip',
    PreviewZipAsSubmod: async () => preview,
    ...overrides,
  };
}

test('ToolboxView: the page is the zip tool, with no card chrome around it', () => {
  const html = renderStatic();

  assert.match(html, /工具箱/);
  assert.match(html, /把任意 ZIP 当子模组装/);
  assert.match(html, /选择本地 ZIP/);
  // 工具箱不摆空槽位、也不再套一层工具卡片：一个工具就是一段内容。
  assert.doesNotMatch(html, /预留位/);
  assert.doesNotMatch(html, /可用/);
});

test('ToolboxView: an unusable instance blocks the action and says why', () => {
  const html = renderStatic({ activeInstallation: installation({ is_valid: false }) });

  assert.match(html, /先在上面的实例下拉里选一个已验证的 MAS 目录/);
  assert.match(html, /disabled/);
});

test('ToolboxView: a running game blocks the action instead of queueing it', () => {
  const html = renderStatic({ isGameRunning: true });

  assert.match(html, /MAS 正在运行，退出后再安装/);
  assert.match(html, /disabled/);
});

test('ToolboxView: picking a zip hands the preview back to the caller', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  const requests: Array<{ path?: string }> = [];
  const handed: ZipSubmodPreview[] = [];
  try {
    await dom.paint(
      <ToolboxView
        activeInstallation={installation()}
        isGameRunning={false}
        onPlanReady={(value) => handed.push(value)}
        api={fakeApi({
          PreviewZipAsSubmod: async (request) => {
            requests.push(request);
            return preview;
          },
        })}
      />,
    );

    const button = dom.document.querySelector('button');
    assert.ok(button, 'the zip button should exist');
    assert.equal(button.disabled, false);

    await act(async () => {
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {});

    assert.deepEqual(requests.map((request) => request.path), ['/tmp/Cool Mod.zip']);
    assert.equal(handed.length, 1);
    assert.equal(handed[0].mod_id, 'local_cool_mod');
  } finally {
    await dom.close();
  }
});

test('ToolboxView: an uninstallable archive reports it as such, not as a raw backend error', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  try {
    await dom.paint(
      <ToolboxView
        activeInstallation={installation()}
        isGameRunning={false}
        onPlanReady={() => {}}
        api={fakeApi({
          PreviewZipAsSubmod: async () => {
            throw new Error('archive_not_installable: 3 unsupported entries');
          },
        })}
      />,
    );

    const button = dom.document.querySelector('button');
    await act(async () => {
      button!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {});

    const alert = dom.document.querySelector('[role="alert"]');
    assert.ok(alert, 'the failure should be announced');
    assert.match(alert.textContent ?? '', /没有可安装的 MAS 路径/);
    // 失败后按钮必须回到可点状态，否则用户换一个 ZIP 就卡死了。
    assert.equal(dom.document.querySelector('button')!.disabled, false);
  } finally {
    await dom.close();
  }
});

test('ToolboxView: a cancelled file dialog is not an error', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  try {
    await dom.paint(
      <ToolboxView
        activeInstallation={installation()}
        isGameRunning={false}
        onPlanReady={() => {}}
        api={fakeApi({ PickLocalArchive: async () => '' })}
      />,
    );

    const button = dom.document.querySelector('button');
    await act(async () => {
      button!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {});

    assert.equal(dom.document.querySelector('[role="alert"]'), null);
    assert.equal(dom.document.querySelector('button')!.disabled, false);
  } finally {
    await dom.close();
  }
});

test('ToolboxView: missing capability info degrades instead of blocking the tool', async () => {
  const dom = mountTestDom('<div id="root"></div>');
  try {
    await dom.paint(
      <ToolboxView
        activeInstallation={installation()}
        isGameRunning={false}
        onPlanReady={() => {}}
        api={fakeApi({
          GetToolboxInfo: async () => {
            throw new Error('bridge_unavailable');
          },
        })}
      />,
    );

    const alert = dom.document.querySelector('[role="alert"]');
    assert.ok(alert, 'the degraded capability should be announced');
    assert.match(alert.textContent ?? '', /读不到工具箱能力信息/);
    // 能力信息读不到不等于不能用：按钮仍然可点，只是不显示大小上限。
    assert.equal(dom.document.querySelector('button')!.disabled, false);
  } finally {
    await dom.close();
  }
});
