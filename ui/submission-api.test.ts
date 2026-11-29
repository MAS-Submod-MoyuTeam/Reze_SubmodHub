import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { listAuthorWorkspace, fetchAuthorModWorkflow, fetchAuthorWorkflowTemplate, clearVersionDeprecation, updateAuthorMod, createAuthorMod, reorderModImages, uploadModImages, updateAuthorModSource, syncAuthorModGitHub, unpublishAuthorMod, uploadAuthorArchive, fetchReviewArchive, fetchReviewFileDiff } from './submission-api';

test('loads one authenticated author mod window without nested versions', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods?page_size=10&cursor=next-window');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ items: [{ mod: { id: 'mine' }, is_published: false }], total: 11, page_size: 10, start: 10, cursor: 'next-window', next_cursor: null, prev_cursor: 'first-window' });
  }) as typeof fetch;
  const result = await listAuthorWorkspace('/api/v1', { pageSize: 10, cursor: 'next-window' }, undefined, fetcher);
  assert.equal(result.items[0].mod.id, 'mine');
  assert.equal(result.total, 11);
  assert.equal(result.start, 10);
  assert.equal(result.prev_cursor, 'first-window');
});

test('asks the author window endpoint to focus one owned mod', async () => {
  const fetcher = (async (input: RequestInfo | URL) => {
    assert.equal(String(input), '/api/v1/author/mods?page_size=10&focus_mod_id=mod_new');
    return Response.json({ items: [], total: 0, page_size: 10, start: 0, cursor: null, next_cursor: null, prev_cursor: null });
  }) as typeof fetch;
  const result = await listAuthorWorkspace('/api/v1', { pageSize: 10, focusModId: 'mod_new' }, undefined, fetcher);
  assert.equal(result.total, 0);
});

test('clears a version deprecation with the authenticated endpoint', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/versions/ver_1/deprecate');
    assert.equal(init?.method, 'DELETE');
    assert.equal(init?.credentials, 'same-origin');
    return new Response(JSON.stringify({ id: 'ver_1', deprecated: false, deprecation_reason: '' }), { status: 200 });
  }) as typeof fetch;
  const result = await clearVersionDeprecation('/api/v1', 'ver_1', fetcher);
  assert.equal(result.deprecated, false);
});

test('updates mod metadata through the authenticated author endpoint', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_1');
    assert.equal(init?.method, 'PATCH');
    assert.equal(init?.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(String(init?.body)), { title: 'Updated', summary: 'Short', description: '## Details', category: 'submod', tags: ['dialogue'], supported_platforms: ['windows'], mas_version_range: '>=0.12.14', recommended_priority: 20 });
    return new Response(JSON.stringify({ id: 'mod_1', title: 'Updated', summary: 'Short', description: '## Details', category: 'submod', author: { id: 'u1', display_name: 'Author' } }), { status: 200 });
  }) as typeof fetch;
  const result = await updateAuthorMod('/api/v1', 'mod_1', { title: 'Updated', summary: 'Short', description: '## Details', category: 'submod', tags: ['dialogue'], supported_platforms: ['windows'], mas_version_range: '>=0.12.14', recommended_priority: 20 }, fetcher);
  assert.equal(result.description, '## Details');
});

test('persists the author-selected detail image order', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_1/images');
    assert.equal(init?.method, 'PATCH');
    assert.equal(init?.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(String(init?.body)), { filenames: ['02.jpg', '00.png', '01.webp'] });
    return new Response(JSON.stringify({ mod_id: 'mod_1', count: 3 }), { status: 200 });
  }) as typeof fetch;
  const result = await reorderModImages('/api/v1', 'mod_1', ['02.jpg', '00.png', '01.webp'], fetcher);
  assert.equal(result.count, 3);
});

test('appends detail images without replacing existing images', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_1/images?append=true');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    assert.ok(init?.body instanceof FormData);
    return new Response(JSON.stringify({ mod_id: 'mod_1', count: 2, items: [{ url: '/api/v1/images/mod_1/old.png' }, { url: '/api/v1/images/mod_1/new.png' }] }), { status: 200 });
  }) as typeof fetch;
  const result = await uploadModImages('/api/v1', 'mod_1', [new File(['new'], 'new.png')], true, fetcher);
  assert.equal(result.count, 2);
  assert.equal(result.items?.[1].url, '/api/v1/images/mod_1/new.png');
});

test('creates a mod with github source configuration', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.source_type, 'github_releases');
    assert.equal(body.github_owner, 'octocat');
    assert.equal(body.github_repo, 'hello-world');
    assert.equal(body.github_asset_regex, '^MyMod.*\\.zip$');
    assert.equal(body.github_source_code, true);
    return new Response(JSON.stringify({
      id: 'mod_gh',
      title: 'GH Mod',
      summary: 'Summary',
      category: 'submod',
      author: { id: 'u1', display_name: 'Author' },
      source_type: 'github_releases',
      github_owner: 'octocat',
      github_repo: 'hello-world',
      github_asset_regex: '^MyMod.*\\.zip$',
      github_source_code: true,
    }), { status: 201 });
  }) as typeof fetch;
  const result = await createAuthorMod('/api/v1', {
    title: 'GH Mod',
    summary: 'Summary',
    category: 'submod',
    source_type: 'github_releases',
    github_owner: 'octocat',
    github_repo: 'hello-world',
    github_asset_regex: '^MyMod.*\\.zip$',
    github_source_code: true,
  }, fetcher);
  assert.equal(result.source_type, 'github_releases');
  assert.equal(result.github_owner, 'octocat');
  assert.equal(result.github_repo, 'hello-world');
});

test('updates mod source configuration through dedicated endpoint', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_test/source');
    assert.equal(init?.method, 'PATCH');
    assert.equal(init?.credentials, 'same-origin');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.source_type, 'github_releases');
    assert.equal(body.github_owner, 'octocat');
    assert.equal(body.github_repo, 'hello');
    return new Response(JSON.stringify({
      id: 'mod_test',
      source_type: 'github_releases',
      github_owner: 'octocat',
      github_repo: 'hello',
    }), { status: 200 });
  }) as typeof fetch;
  const result = await updateAuthorModSource('/api/v1', 'mod_test', {
    source_type: 'github_releases',
    github_owner: 'octocat',
    github_repo: 'hello',
  }, fetcher);
  assert.equal(result.source_type, 'github_releases');
});

test('triggers manual github release synchronization', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_test/github-sync');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    return new Response(JSON.stringify({
      mod_id: 'mod_test',
      synced_at: '2026-10-08T12:00:00Z',
      created: 1,
      skipped: 0,
      failed: 0,
      items: [{ release_id: 1, tag: 'v1.0.0', action: 'created' }],
    }), { status: 200 });
  }) as typeof fetch;
  const summary = await syncAuthorModGitHub('/api/v1', 'mod_test', fetcher);
  assert.equal(summary.created, 1);
  assert.equal(summary.items[0].tag, 'v1.0.0');
});

test('retries transient gateway errors without retrying JSON API errors', async () => {
  let attempts = 0;
  const fetcher = (async () => {
    attempts += 1;
    if (attempts < 3) return new Response('<html>gateway unavailable</html>', { status: 503, headers: { 'Content-Type': 'text/html' } });
    return new Response(JSON.stringify({ mod_id: 'mod_test', synced_at: '2026-10-08T12:00:00Z', created: 0, skipped: 1, failed: 0, items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const summary = await syncAuthorModGitHub('/api/v1', 'mod_test', fetcher);
  assert.equal(summary.skipped, 1);
  assert.equal(attempts, 3);
});

test('unpublishes author mod through authenticated endpoint', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_test/unpublish');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    return new Response(JSON.stringify({ id: 'mod_test', unpublished: true }), { status: 200 });
  }) as typeof fetch;
  const result = await unpublishAuthorMod('/api/v1', 'mod_test', fetcher);
  assert.equal(result.id, 'mod_test');
  assert.equal(result.unpublished, true);
});

test('uploads one archive per platform and without a platform for shared versions', async () => {
  const requests: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(input));
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    const body = init?.body as FormData;
    assert.ok(body instanceof FormData);
    assert.ok(body.get('archive'));
    const url = String(input);
    if (url.endsWith('?platform=android')) {
      return Response.json({
        version_id: 'ver_1',
        version: '1.2.0',
        state: 'scanning',
        platform: 'android',
        size_bytes: 20,
        sha256: 'b'.repeat(64),
        platform_assets: [{ platform: 'android', size_bytes: 20, sha256: 'b'.repeat(64) }],
      });
    }
    assert.equal(url, '/api/v1/author/versions/ver_1/archive');
    return Response.json({ version_id: 'ver_1', version: '1.2.0', state: 'scanning', size_bytes: 10, sha256: 'a'.repeat(64) });
  }) as typeof fetch;

  const shared = await uploadAuthorArchive('/api/v1', 'ver_1', new Blob(['zip']), 'MyMod.zip', undefined, fetcher);
  assert.equal(shared.platform, undefined);

  const android = await uploadAuthorArchive('/api/v1', 'ver_1', new Blob(['zip']), 'MyMod-android.zip', 'android', fetcher);
  assert.equal(android.platform, 'android');
  assert.equal(android.platform_assets?.[0].platform, 'android');
  assert.deepEqual(requests, ['/api/v1/author/versions/ver_1/archive', '/api/v1/author/versions/ver_1/archive?platform=android']);
});

test('sends per-platform release rules and clears them with an empty list', async () => {
  const bodies: unknown[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_test/source');
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ id: 'mod_test', source_type: 'github_releases' });
  }) as typeof fetch;

  await updateAuthorModSource('/api/v1', 'mod_test', {
    source_type: 'github_releases',
    github_owner: 'octocat',
    github_repo: 'hello',
    github_platform_assets: [
      { platform: 'windows', regex: 'MyMod-windows\\.zip$' },
      { platform: 'android', regex: 'MyMod-android\\.zip$' },
    ],
  }, fetcher);
  // An empty list is the explicit "back to one shared regex" instruction; it must
  // survive JSON serialisation instead of being dropped as absent.
  await updateAuthorModSource('/api/v1', 'mod_test', {
    source_type: 'github_releases',
    github_owner: 'octocat',
    github_repo: 'hello',
    github_platform_assets: [],
  }, fetcher);

  assert.deepEqual((bodies[0] as { github_platform_assets?: unknown }).github_platform_assets, [
    { platform: 'windows', regex: 'MyMod-windows\\.zip$' },
    { platform: 'android', regex: 'MyMod-android\\.zip$' },
  ]);
  assert.deepEqual((bodies[1] as { github_platform_assets?: unknown }).github_platform_assets, []);
});


test('downloads the archive a reviewer is inspecting and verifies the recorded hash', async () => {
  const bytes = new TextEncoder().encode('PK-review-archive');
  const digest = bytesToHex(sha256(bytes));
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/review/submissions/sub_1/archive?platform=android');
    assert.equal(init?.credentials, 'same-origin');
    return new Response(bytes, { status: 200, headers: { 'X-Archive-SHA256': digest, 'Content-Disposition': 'attachment; filename="m1_1.0.0_android.zip"' } });
  }) as typeof fetch;
  const result = await fetchReviewArchive('/api/v1', 'sub_1', 'android', fetcher);
  assert.equal(result.filename, 'm1_1.0.0_android.zip');
  assert.equal(result.sha256, digest);
  assert.equal(result.size_bytes, bytes.byteLength);
  assert.equal(result.blob.size, bytes.byteLength);
});

test('accepts a single-archive version without naming a platform', async () => {
  const bytes = new TextEncoder().encode('PK-review-archive');
  const fetcher = (async (input: RequestInfo | URL) => {
    assert.equal(String(input), '/api/v1/review/submissions/sub_1/archive');
    return new Response(bytes, { status: 200 });
  }) as typeof fetch;
  const result = await fetchReviewArchive('/api/v1', 'sub_1', undefined, fetcher);
  assert.equal(result.filename, 'review_sub_1.zip');
});

test('drops a review archive that does not match the server-recorded hash', async () => {
  const fetcher = (async () => new Response(new TextEncoder().encode('PK-other'), { status: 200, headers: { 'X-Archive-SHA256': bytesToHex(sha256(new TextEncoder().encode('PK-expected'))) } })) as typeof fetch;
  await assert.rejects(fetchReviewArchive('/api/v1', 'sub_1', undefined, fetcher), /download_hash_mismatch/);
});

test('reports the server code when a submission has no stored archive', async () => {
  const fetcher = (async () => Response.json({ code: 'archive_not_found' }, { status: 404 })) as typeof fetch;
  await assert.rejects(fetchReviewArchive('/api/v1', 'sub_1', undefined, fetcher), /archive_not_found/);
});

test('fetches the generated release-notification workflow for one mod', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/v1/author/mods/mod_test/github-workflow');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({
      mod_id: 'mod_test',
      path: '.github/workflows/rezehub-notify.yml',
      owner: 'reze',
      repo: 'demo',
      content: 'name: Notify RezeHub',
      notify_url: 'https://hub.example/api/v1/github-release-notify',
    });
  }) as typeof fetch;
  const snippet = await fetchAuthorModWorkflow('/api/v1', 'mod_test', fetcher);
  assert.equal(snippet.path, '.github/workflows/rezehub-notify.yml');
  assert.equal(snippet.notify_url, 'https://hub.example/api/v1/github-release-notify');
  assert.equal(snippet.content, 'name: Notify RezeHub');
});

test('fetches the workflow template with the author regexes embedded', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(
      String(input),
      '/api/v1/author/workflow-template?shared=MyMod.*.zip%24&windows=MyMod-windows'
    );
    assert.equal(init?.method, 'GET');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({
      path: '.github/workflows/rezehub-notify.yml',
      rules: { shared: 'MyMod.*\.zip$', windows: 'MyMod-windows' },
      content: 'name: Notify RezeHub',
      notify_url: 'https://hub.example/api/v1/github-release-notify',
    });
  }) as typeof fetch;
  const template = await fetchAuthorWorkflowTemplate(
    '/api/v1',
    { shared: 'MyMod.*\.zip$', windows: 'MyMod-windows' },
    fetcher
  );
  assert.equal(template.path, '.github/workflows/rezehub-notify.yml');
  assert.equal(template.rules.windows, 'MyMod-windows');
  assert.equal(template.content, 'name: Notify RezeHub');
});

test('omits blank regexes so the template query stays clean', async () => {
  const fetcher = (async (input: RequestInfo | URL) => {
    assert.equal(String(input), '/api/v1/author/workflow-template');
    return Response.json({
      path: '.github/workflows/rezehub-notify.yml',
      rules: {},
      content: 'name: Notify RezeHub',
      notify_url: 'https://hub.example/api/v1/github-release-notify',
    });
  }) as typeof fetch;
  await fetchAuthorWorkflowTemplate('/api/v1', { shared: '   ', windows: '' }, fetcher);
});

// 源码包模式没有正则，唯一的规则就是兜底标记：它必须随模板请求一起发出去，
// 否则服务端生成的文件会是一个空规则对象，通知也就看不出包从哪来。
test('sends the source-archive fallback flags with the template query', async () => {
  const fetcher = (async (input: RequestInfo | URL) => {
    assert.equal(
      String(input),
      '/api/v1/author/workflow-template?shared_source_code=1&windows_source_code=1'
    );
    return Response.json({
      path: '.github/workflows/rezehub-notify.yml',
      rules: { shared_source_code: true, windows_source_code: true },
      content: 'name: Notify RezeHub',
      notify_url: 'https://hub.example/api/v1/github-release-notify',
    });
  }) as typeof fetch;
  const template = await fetchAuthorWorkflowTemplate(
    '/api/v1',
    { shared_source_code: true, windows_source_code: true },
    fetcher
  );
  assert.equal(template.rules.shared_source_code, true);
  assert.equal(template.rules.windows_source_code, true);
});

// The line diff of one file is a separate request: a submission can hold hundreds
// of files and the ones nobody expands must cost nothing. The platform has to
// travel with it, otherwise a per-platform submission would compare the wrong
// build's bytes.
test('requests one file content diff with its platform', async () => {
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(
      String(input),
      '/api/v1/review/submissions/sub_2/file-diff?target=game%2FSubmods%2Fmod%2Fa.rpy&platform=android',
    );
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({
      target: 'game/Submods/mod/a.rpy',
      class: 'script',
      change: 'modified',
      status: 'text',
      added: 1,
      removed: 1,
      hunks: [
        {
          header: '@@ -1,2 +1,2 @@',
          old_start: 1,
          old_lines: 2,
          new_start: 1,
          new_lines: 2,
          rows: [
            { kind: 'removed', old_line: 1, text: 'a' },
            { kind: 'added', new_line: 1, text: 'b' },
          ],
        },
      ],
    });
  }) as typeof fetch;
  const diff = await fetchReviewFileDiff('/api/v1', 'sub_2', 'game/Submods/mod/a.rpy', 'android', fetcher);
  assert.equal(diff.status, 'text');
  assert.equal(diff.hunks[0].rows[1].text, 'b');
});

// Omitting the platform leaves a single-archive submission's request untouched:
// that version has one build and no platform to name.
test('omits the platform for a single-archive content diff', async () => {
  const fetcher = (async (input: RequestInfo | URL) => {
    assert.equal(String(input), '/api/v1/review/submissions/sub_2/file-diff?target=game%2Fa.rpy');
    return Response.json({ target: 'game/a.rpy', class: 'script', change: 'removed', status: 'text', added: 0, removed: 3, hunks: [] });
  }) as typeof fetch;
  const diff = await fetchReviewFileDiff('/api/v1', 'sub_2', 'game/a.rpy', undefined, fetcher);
  assert.equal(diff.change, 'removed');
});

