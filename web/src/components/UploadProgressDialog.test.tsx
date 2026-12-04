import React, { act } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { UploadProgressDialog, type UploadProgressView } from './UploadProgressDialog';
import { MotionProvider } from './Motion';
import { LangProvider } from '../i18n';

/**
 * 上传弹窗是「具体进度」的可见契约：百分比、已传/总量、速度、剩余时间都必须
 * 来自服务端确认的字节数，并且失败后给的是「继续上传」而不是从头再来。
 * 这里钉住渲染与按钮接线；真实网络下的进度推进由 ui/archive-upload.test.ts 覆盖。
 */
MotionGlobalConfig.skipAnimations = true;

const base: UploadProgressView = {
  phase: 'uploading',
  uploaded: 1024 * 1024,
  total: 2 * 1024 * 1024,
  percent: 50,
  bytesPerSecond: 1024 * 1024,
  etaMs: 1000,
  resuming: false,
  resumePercent: 0,
  filename: 'MyMod.zip',
  error: '',
  detail: '',
};

function mount() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    window: globals.window,
    document: globals.document,
    IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
  };
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.IS_REACT_ACT_ENVIRONMENT = true;

  const root = createRoot(dom.window.document.getElementById('root')!);
  const calls = { cancel: 0, retry: 0, dismiss: 0 };

  return {
    document: dom.window.document,
    calls,
    async paint(view: UploadProgressView | null) {
      await act(async () => {
        root.render(
          <MotionProvider>
            <LangProvider initialLang="zh">
              <UploadProgressDialog
                view={view}
                onCancel={() => { calls.cancel += 1; }}
                onRetry={() => { calls.retry += 1; }}
                onDismiss={() => { calls.dismiss += 1; }}
              />
            </LangProvider>
          </MotionProvider>,
        );
      });
    },
    async click(label: string) {
      const button = [...dom.window.document.querySelectorAll('button')]
        .find((element) => (element.textContent || '').trim() === label);
      assert.ok(button, `找不到按钮「${label}」`);
      await act(async () => {
        button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      });
    },
    async dispose() {
      await act(async () => { root.unmount(); });
      dom.window.close();
      globals.window = saved.window;
      globals.document = saved.document;
      globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

test('上传中显示百分比、已传/总量、速度与剩余时间', async () => {
  const app = mount();
  try {
    await app.paint(base);
    const text = app.document.body.textContent || '';
    assert.match(text, /正在上传 ZIP 并检查文件/);
    assert.match(text, /已上传 1\.0 MB \/ 2\.0 MB/);
    assert.match(text, /50%/);
    assert.match(text, /1\.0 MB\/秒/);
    assert.match(text, /1 秒/);
    // 进度条必须带无障碍值，而不是只有一个色块。
    const bar = app.document.querySelector('[role="progressbar"]');
    assert.ok(bar, '缺少 progressbar 角色');
    assert.equal(bar.getAttribute('aria-valuenow'), '50');
    assert.equal(bar.getAttribute('aria-valuemax'), '100');
    // 上传中只提供「取消上传」，没有重试按钮。
    const labels = [...app.document.querySelectorAll('button')].map((element) => (element.textContent || '').trim());
    assert.deepEqual(labels, ['取消上传']);
    await app.click('取消上传');
    assert.equal(app.calls.cancel, 1);
  } finally {
    await app.dispose();
  }
});

test('断点续传时说明从哪个百分比继续', async () => {
  const app = mount();
  try {
    await app.paint({ ...base, uploaded: 3 * 1024 * 1024, percent: 75, resuming: true, resumePercent: 25 });
    assert.match(app.document.body.textContent || '', /已从 25% 继续/);
  } finally {
    await app.dispose();
  }
});

test('扫描阶段换成扫描文案，不再报速度和剩余时间', async () => {
  const app = mount();
  try {
    await app.paint({ ...base, phase: 'verifying', uploaded: base.total, percent: 100 });
    const text = app.document.body.textContent || '';
    assert.match(text, /文件已送达，正在扫描内容/);
    assert.doesNotMatch(text, /1\.0 MB\/秒/);
    assert.equal(app.document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'), '100');
  } finally {
    await app.dispose();
  }
});

test('失败后给出可执行的下一步：继续上传或关闭', async () => {
  const app = mount();
  try {
    await app.paint({ ...base, error: 'upload_interrupted', bytesPerSecond: 0, etaMs: null });
    const text = app.document.body.textContent || '';
    assert.match(text, /连接中断，已上传的部分还在服务器上/);
    await app.click('继续上传');
    assert.equal(app.calls.retry, 1);
    await app.click('关闭');
    assert.equal(app.calls.dismiss, 1);
    // 失败状态不提供「取消上传」：那会丢掉已经传上去的字节，与用户预期相反。
    const labels = [...app.document.querySelectorAll('button')].map((element) => (element.textContent || '').trim());
    assert.deepEqual(labels, ['关闭', '继续上传']);
  } finally {
    await app.dispose();
  }
});

test('服务端拒绝时把错误码原样说清楚', async () => {
  const app = mount();
  try {
    await app.paint({ ...base, error: 'archive_too_large' });
    assert.match(app.document.body.textContent || '', /上传失败：archive_too_large/);
  } finally {
    await app.dispose();
  }
});

test('小数百分比原样显示，不被四舍五入成整百分比', async () => {
  const app = mount();
  try {
    await app.paint({ ...base, uploaded: 1234567, percent: 46.3 });
    assert.match(app.document.body.textContent || '', /46\.3%/);
    assert.equal(app.document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'), '46.3');
  } finally {
    await app.dispose();
  }
});

test('服务端给了原因就把原因说出来，不吞成一句"没被接受"', async () => {
  const app = mount();
  try {
    await app.paint({
      ...base,
      error: 'invalid_archive',
      detail: 'archive rejected: archive has no installable MAS path; 1 unsupported entries: docs/readme.txt',
    });
    const text = app.document.body.textContent || '';
    assert.match(text, /上传失败：invalid_archive/);
    assert.match(text, /archive has no installable MAS path/);
  } finally {
    await app.dispose();
  }
});

test('被拒绝的归档不给"继续上传"：重传同一份文件不会有不同结果', async () => {
  const app = mount();
  try {
    await app.paint({ ...base, error: 'invalid_archive', detail: 'archive has no installable MAS path' });
    const labels = [...app.document.querySelectorAll('button')].map((element) => (element.textContent || '').trim());
    assert.deepEqual(labels, ['关闭']);
    assert.match(app.document.body.textContent || '', /改好包再传一次/);
  } finally {
    await app.dispose();
  }
});
