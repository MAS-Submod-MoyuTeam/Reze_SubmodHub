import { fetchDownloadNodes, saveDownloadNode, deleteDownloadNode, testDownloadNode } from './settings-api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { exportSettings, fetchSettings, importSettings, updateSettings, testGitHubProxy, type SiteSettings, type ProxyTestResponse } from './settings-api.js';
import type { TagGroup } from './tags-api.js';

test('download node writes use explicit fields and keep blank secret semantics', async () => {
 const calls: Array<{url: string; init?: RequestInit}> = [];
 const fetcher: typeof fetch = async (input, init) => {
 calls.push({url:String(input),init}); return Response.json({items:[],revision:2,builtin_fallback:true,master_key_configured:true});
 };
 const node = {id:'relay',name:'Relay',type:'github_relay' as const,enabled:true,weight:1,capabilities:['github'],base_url:'https://relay.example',password:'',credential_ciphertext:'must-not-send',credential_configured:true};
 await saveDownloadNode(node,1,'csrf',true,'/api/v1',fetcher);
 const sent=JSON.parse(String(calls[0].init?.body)); assert.equal(sent.node.password,'');assert.equal(sent.node.credential_ciphertext,undefined);assert.equal(sent.node.credential_configured,undefined);assert.equal(calls[0].init?.method,'PUT');assert.equal(new Headers(calls[0].init?.headers).get('X-CSRF-Token'),'csrf');
 await fetchDownloadNodes('/api/v1',fetcher);
 await deleteDownloadNode('relay',2,'csrf','/api/v1',fetcher);
 await testDownloadNode('relay',2,'csrf','/api/v1',fetcher);
 assert.equal(calls[2].init?.method,'DELETE');assert.equal(calls[3].url,'/api/v1/admin/download-nodes/relay/test');
});

test('normalizes blank lines in storage origins only when saving', async()=>{
 const fetcher:typeof fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body));assert.deepEqual(body.node.allowed_download_origins,['https://cdn.example']);return Response.json({items:[],revision:1});};
 await saveDownloadNode({id:'n',name:'n',type:'cloudreve',enabled:true,weight:1,capabilities:['cloudreve'],password:'',allowed_download_origins:['  https://cdn.example  ','','  ']},0,'csrf',true,'/api/v1',fetcher);
});

test('fetchSettings returns settings from endpoint', async () => {
  // 服务端下发的是 wire 形状（snake_case）：设置页必须拿到 camelCase 才能编辑，
  // 否则 display_name / login_required 会被读成 undefined，保存一次就丢。
  const mockResponse = {
    github_proxy_template: 'https://proxy.example/{url}',
    github_token_configured: true,
    github_token_encrypted: true,
    github_token_hint: '1234',
    github_sync_max_age: '1h0m0s',
    github_sync_max_age_locked: false,
    tag_catalog: [
      { name: '工具', display_name: { en: 'Tools' }, children: [{ name: '绘图', display_name: { en: 'Drawing' } }] },
      { name: '限制', login_required: true },
    ],
    master_key_configured: true,
    revision: 2,
  };

  const customFetch: typeof fetch = async (input, init) => {
    assert.equal(String(input), 'http://127.0.0.1:8080/api/v1/admin/settings');
    assert.equal(init?.method ?? 'GET', 'GET');
    return new Response(JSON.stringify(mockResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await fetchSettings('http://127.0.0.1:8080/api/v1', customFetch);
  assert.deepEqual(res.tag_catalog, [
    { name: '工具', displayName: { en: 'Tools' }, children: [{ name: '绘图', displayName: { en: 'Drawing' } }] },
    { name: '限制', loginRequired: true },
  ]);
  assert.equal(res.revision, 2);
  assert.equal(res.github_token_hint, '1234');
});

test('fetchSettings throws on forbidden / unauthorized', async () => {
  const customFetch: typeof fetch = async () => {
    return new Response(JSON.stringify({ code: 'forbidden', message: 'admin required' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  await assert.rejects(
    async () => fetchSettings('http://127.0.0.1:8080/api/v1', customFetch),
    /forbidden/
  );
});

test('updateSettings sends PATCH with CSRF and revision', async () => {
  let capturedHeaders: HeadersInit | undefined;
  let capturedBody: string | undefined;

  const customFetch: typeof fetch = async (input, init) => {
    assert.equal(String(input), '/api/v1/admin/settings');
    assert.equal(init?.method, 'PATCH');
    capturedHeaders = init?.headers;
    capturedBody = String(init?.body);

    const updated: SiteSettings = {
      github_proxy_template: 'https://new-proxy.com/{url}',
      github_token_configured: false,
      github_token_encrypted: false,
      github_sync_max_age: '1h0m0s',
      github_sync_max_age_locked: false,
      tag_catalog: [],
      master_key_configured: false,
      revision: 3,
    };
    return new Response(JSON.stringify(updated), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await updateSettings(
    { github_proxy_template: 'https://new-proxy.com/{url}' },
    2,
    'my-csrf-token',
    '/api/v1',
    customFetch
  );

  assert.equal(res.revision, 3);
  assert.equal(res.github_proxy_template, 'https://new-proxy.com/{url}');
  const headers = new Headers(capturedHeaders);
  assert.equal(headers.get('X-CSRF-Token'), 'my-csrf-token');
  assert.equal(headers.get('Content-Type'), 'application/json');
  assert.deepEqual(JSON.parse(capturedBody || '{}'), {
    github_proxy_template: 'https://new-proxy.com/{url}',
    revision: 2,
  });
});

test('updateSettings throws on conflict 409', async () => {
  const customFetch: typeof fetch = async () => {
    return new Response(JSON.stringify({ code: 'settings_conflict', message: 'revision mismatch' }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  await assert.rejects(
    async () => updateSettings({ github_proxy_template: 'https://proxy.example/{url}' }, 1, 'csrf', '/api/v1', customFetch),
    /settings_conflict/
  );
});

test('updateSettings omits untouched fields and clears the token explicitly', async () => {
  const bodies: string[] = [];
  const customFetch: typeof fetch = async (_input, init) => {
    bodies.push(String(init?.body));
    return Response.json({
      github_proxy_template: '', github_token_configured: false,
      github_token_encrypted: false, master_key_configured: true, revision: 1,
    });
  };

  // A token-only patch must not send (and thus must not overwrite) the proxy.
  await updateSettings({ github_token: 'ghp_new' }, 0, 'csrf', '/api/v1', customFetch);
  assert.deepEqual(JSON.parse(bodies[0]), { github_token: 'ghp_new', revision: 0 });

  // An empty string is the documented "remove the stored token" signal.
  await updateSettings({ github_token: '' }, 1, 'csrf', '/api/v1', customFetch);
  assert.deepEqual(JSON.parse(bodies[1]), { github_token: '', revision: 1 });
});

test('testGitHubProxy sends POST and returns test results', async () => {
  const mockTestResp: ProxyTestResponse = {
    api: { ok: true, elapsed_ms: 120 },
    asset: { ok: true, elapsed_ms: 250 },
  };

  let capturedBody: string | undefined;
  const customFetch: typeof fetch = async (input, init) => {
    assert.equal(String(input), '/api/v1/admin/settings/github-proxy/test');
    assert.equal(init?.method, 'POST');
    capturedBody = String(init?.body);
    return new Response(JSON.stringify(mockTestResp), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await testGitHubProxy(
    'https://proxy.example/{url}',
    'csrf-123',
    '/api/v1',
    customFetch
  );

  assert.deepEqual(res, mockTestResp);
  assert.deepEqual(JSON.parse(capturedBody || '{}'), {
    github_proxy_template: 'https://proxy.example/{url}',
  });
});

test('updateSettings writes the whole tag catalog in the wire shape', async () => {
  let captured: string | undefined;
  const customFetch: typeof fetch = async (_input, init) => {
    captured = String(init?.body);
    return Response.json({ tag_catalog: [], revision: 4 });
  };

  // camelCase 只活在前端：服务端 DisallowUnknownFields 会把 loginRequired 当成
  // 未知字段，整个 PATCH 直接失败（错误只报 revision required）。
  const groups: TagGroup[] = [
    { name: '工具', displayName: { en: 'Tools' }, children: [{ name: '绘图' }] },
    { name: '限制', loginRequired: true, children: [{ name: '限制子项' }] },
  ];
  const res = await updateSettings({ tag_catalog: groups }, 3, 'csrf', '/api/v1', customFetch);

  assert.deepEqual(JSON.parse(captured || '{}'), {
    tag_catalog: [
      { name: '工具', display_name: { en: 'Tools' }, children: [{ name: '绘图' }] },
      { name: '限制', login_required: true, children: [{ name: '限制子项' }] },
    ],
    revision: 3,
  });
  assert.deepEqual(res.tag_catalog, []);
});
test('exportSettings returns the bytes and the filename the server chose', async () => {
  const body = JSON.stringify({ format: 'submodhub-settings', version: 1, settings: { tag_catalog: [] } });
  let calledURL = '';
  const customFetch: typeof fetch = async (input, init) => {
    calledURL = String(input);
    assert.equal(init?.method ?? 'GET', 'GET');
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': 'attachment; filename="submodhub-settings-20261112-021532.json"',
      },
    });
  };

  const file = await exportSettings('/api/v1', customFetch);
  assert.equal(calledURL, '/api/v1/admin/settings/export');
  assert.equal(file.filename, 'submodhub-settings-20261112-021532.json');
  assert.equal(await file.blob.text(), body);
});

test('exportSettings falls back to a usable filename and surfaces error codes', async () => {
  const noHeader: typeof fetch = async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  assert.equal((await exportSettings('/api/v1', noHeader)).filename, 'submodhub-settings.json');

  const forbidden: typeof fetch = async () =>
    new Response(JSON.stringify({ code: 'forbidden', message: 'admin required' }), { status: 403 });
  await assert.rejects(async () => exportSettings('/api/v1', forbidden), /forbidden/);
});

test('importSettings POSTs the whole document with CSRF and returns the new settings', async () => {
  const document = { format: 'submodhub-settings', version: 1, settings: { tag_catalog: [{ name: '工具' }] } };
  let capturedURL = '';
  let capturedHeaders: Headers | null = null;
  let capturedBody = '';
  const customFetch: typeof fetch = async (input, init) => {
    capturedURL = String(input);
    capturedHeaders = new Headers(init?.headers);
    capturedBody = String(init?.body);
    assert.equal(init?.method, 'POST');
    return Response.json({
      github_proxy_template: '',
      github_token_configured: false,
      github_token_encrypted: false,
      github_sync_max_age: '1h0m0s',
      github_sync_max_age_locked: false,
      tag_catalog: [{ name: '工具' }],
      master_key_configured: true,
      revision: 12,
    });
  };

  const updated = await importSettings(document, 'csrf-abc', '/api/v1', customFetch);
  assert.equal(capturedURL, '/api/v1/admin/settings/import');
  assert.equal(capturedHeaders!.get('X-CSRF-Token'), 'csrf-abc');
  assert.deepEqual(JSON.parse(capturedBody), document);
  assert.equal(updated.revision, 12);
});

test('importSettings surfaces the server error code verbatim', async () => {
  const rejecting = (status: number, code: string): typeof fetch => async () =>
    new Response(JSON.stringify({ code, message: code }), { status });

  await assert.rejects(
    async () => importSettings({}, 'csrf', '/api/v1', rejecting(400, 'unsupported_settings_document')),
    /unsupported_settings_document/,
  );
  await assert.rejects(
    async () => importSettings({}, 'csrf', '/api/v1', rejecting(403, 'csrf_invalid')),
    /csrf_invalid/,
  );
  await assert.rejects(
    async () => importSettings({}, 'csrf', '/api/v1', rejecting(409, 'github_sync_max_age_env_override')),
    /github_sync_max_age_env_override/,
  );
});
