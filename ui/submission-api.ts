import type { ServerScanReport } from '../web/src/context/scanReport';
import type { LocalizedText } from './localized-text';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

// A platform rule mirrors the server's per-platform discovery: one regex (or the
// source-code fallback) per platform, matched against every release.
export interface ApiGitHubPlatformRule { platform: 'windows' | 'android' | 'macos'; regex?: string; source_code?: boolean }
// One platform's file of a version. asset_name/download_url are only set for
// GitHub-sourced versions; uploaded files carry the hash and size instead.
export interface ApiPlatformAsset { platform: 'windows' | 'android' | 'macos'; asset_name?: string; size_bytes: number; sha256?: string }
export interface ApiMod { id: string; title: string; summary: LocalizedText; description?: LocalizedText; category: 'submod' | 'spritepack'; author: { id: string; display_name: string }; tags?: string[]; supported_platforms?: string[]; mas_version_range?: string; latest_version_id?: string; created_at?: string; unpublished?: boolean; source_type?: 'local' | 'github_releases'; github_owner?: string; github_repo?: string; github_asset_regex?: string; github_source_code?: boolean; github_platform_assets?: ApiGitHubPlatformRule[]; github_last_sync_at?: string; github_last_sync_error?: string; github_last_release_id?: number; github_backoff_until?: string }
export interface ApiVersion { id: string; mod_id: string; version: string; state: string; release_notes: string; size_bytes: number; sha256: string; platform_assets?: ApiPlatformAsset[]; dependencies: unknown[]; created_at?: string; scan_report_id?: string; deprecated?: boolean; deprecation_reason?: string; image_paths?: string[] }
export interface ApiSubmission { id: string; mod_id: string; version_id: string; author_id: string; state: string; mark_latest?: boolean; reason?: string; reviewer_id?: string; created_at?: string; decided_at?: string; published_at?: string; version_snapshot?: ApiVersion; scan_report_snapshot?: ServerScanReport }
export interface ApiPage<T> { items: T[]; total: number; page: number; page_size: number }
// Author mod windows are keyset based: `cursor` reproduces the returned window
// (null on the first one), `next_cursor`/`prev_cursor` step one window at a time.
// `start` is the 0-based index of the first row and is for display only.
export interface ApiCursorPage<T> { items: T[]; total: number; page_size: number; start: number; cursor: string | null; next_cursor: string | null; prev_cursor: string | null }
export interface ReviewPageQuery { page: number; pageSize: number; state?: string }
export interface AuthorModQuery { pageSize: number; cursor?: string; focusModId?: string }
export interface ApiReviewSubmission { id: string; mod_id: string; version_id: string; author_id: string; state: string; created_at: string; mod_title: string; author_name: string; version_str: string; category: 'submod' | 'spritepack' }
// One changed file of a reviewed build. `size`/`previous_size` are orientation
// only — the server decides "modified" by hash, so an unchanged size cannot hide
// a rewritten payload.
export interface ApiReviewFileChange { source: string; target: string; class: string; size: number; previous_size?: number; previous_sha256?: string }
// The change set of one report against the mod's previous build, keyed like
// `scan_reports`. `baseline_version_id` is absent for a first release, and
// `baseline_report_missing` says the previous build exists but this server no
// longer holds the report that would explain the difference — distinct from an
// empty diff, which means nothing changed.
export interface ApiReviewFileDiff { platform?: string; baseline_version_id?: string; baseline_version?: string; baseline_report_missing?: boolean; added: ApiReviewFileChange[]; removed: ApiReviewFileChange[]; modified: ApiReviewFileChange[] }
// One rendered line of a unified diff: the gutters that apply are the only ones
// set, exactly like git leaves the other side blank.
export interface ApiReviewDiffLine { kind: 'context' | 'added' | 'removed'; old_line?: number; new_line?: number; text: string }
export interface ApiReviewDiffHunk { header: string; old_start: number; old_lines: number; new_start: number; new_lines: number; rows: ApiReviewDiffLine[] }
// What one file's content became. `status` is the honest answer the page renders:
// `text` carries hunks, `binary`/`too_large` mean the change is only visible as a
// hash/size move, and `unavailable` means one side's bytes are gone — which is not
// the same claim as "no change". `added`/`removed` count the whole comparison even
// when `truncated` cut the body.
export interface ApiReviewFileContentDiff { target: string; class: string; change: 'added' | 'removed' | 'modified'; status: 'text' | 'identical' | 'binary' | 'too_large' | 'unavailable'; added: number; removed: number; truncated?: boolean; whole_file?: boolean; hunks: ApiReviewDiffHunk[] }
export interface ApiReviewDetail { submission: ApiSubmission; mod: ApiMod; version: ApiVersion; scan_report?: ServerScanReport; scan_reports?: Record<string, ServerScanReport>; file_diffs?: Record<string, ApiReviewFileDiff>; baseline_version?: ApiVersion; archive_availability: ReviewArchiveAvailability }
// Which builds of the submission this server can actually hand over. A deleted
// version keeps its submission but no bytes, and a rejection freezes the reviewed
// build into a path-less snapshot, so `shared` and `platforms` are both derived
// from files the server still stores.
export interface ReviewArchiveAvailability { shared: boolean; platforms: Array<'windows' | 'android' | 'macos'> }
export interface ApiReviewAudit { id: string; timestamp: string; actor_id: string; actor_name: string; actor_role: string; action: string; target_type: string; target_id: string; target_label: string; reason: string; details?: Record<string, unknown> }

// The report a version owns is keyed by which file it describes: `scan_<version>`
// for the one shared archive, `scan_<version>-<platform>` for each per-platform
// build. This mirrors the server's scanReportKey; both sides must agree, so this
// is the only place a client builds the name.
export function platformScanReportId(versionId: string, platform?: string): string {
  return platform ? `scan_${versionId}-${platform}` : `scan_${versionId}`;
}

async function json<T>(response: Response): Promise<T> { if (!response.ok) { const body = await response.json().catch(() => null) as { code?: string } | null; throw new Error(body?.code || `http_${response.status}`); } return response.json() as Promise<T>; }
function endpoint(base: string, path: string) { return `${base.replace(/\/$/, '')}${path}`; }
export interface AuthorModInput { title: string; summary: LocalizedText; description?: LocalizedText; author_display_name?: string; category: 'submod' | 'spritepack'; tags?: string[]; supported_platforms?: string[]; mas_version_range?: string; source_type?: 'local' | 'github_releases'; github_owner?: string; github_repo?: string; github_asset_regex?: string; github_source_code?: boolean; github_platform_assets?: ApiGitHubPlatformRule[] }
export async function createAuthorMod(base: string, input: AuthorModInput, fetcher: typeof fetch = fetch): Promise<ApiMod> { return json(await fetcher(endpoint(base, '/author/mods'), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })); }
export async function updateAuthorMod(base: string, id: string, input: AuthorModInput, fetcher: typeof fetch = fetch): Promise<ApiMod> { return json(await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(id)}`), { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })); }
export interface ApiAuthorModItem { mod: ApiMod; is_published: boolean; has_published_version: boolean; has_archived_version: boolean; has_pending_review: boolean; candidate_version_id?: string }
export interface ApiAuthorSubmission extends ApiSubmission { mod_title: string; author_name: string; version_str: string; category: 'submod' | 'spritepack'; current_version?: ApiVersion }
export async function listAuthorWorkspace(base: string, query: AuthorModQuery, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<ApiCursorPage<ApiAuthorModItem>> {
  const params = new URLSearchParams({ page_size: String(query.pageSize) });
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.focusModId) params.set('focus_mod_id', query.focusModId);
  return json(await fetcher(endpoint(base, `/author/mods?${params}`), { credentials: 'same-origin', signal }));
}
export async function listAuthorVersions(base: string, modId: string, query: ReviewPageQuery, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<ApiPage<ApiVersion> & { scan_reports: Record<string, ServerScanReport> }> {
  const params = new URLSearchParams({ page: String(query.page), page_size: String(query.pageSize) });
  return json(await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(modId)}/versions?${params}`), { credentials: 'same-origin', signal }));
}
export async function createAuthorVersion(base: string, modID: string, version: string, releaseNotes: string, dependencies: unknown[] = [], fetcher: typeof fetch = fetch): Promise<ApiVersion> { return json(await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(modID)}/versions`), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, release_notes: releaseNotes, dependencies }) })); }
export async function submitAuthorVersion(base: string, versionID: string, markLatest = true, fetcher: typeof fetch = fetch): Promise<ApiSubmission> { return json(await fetcher(endpoint(base, `/author/versions/${encodeURIComponent(versionID)}/submit`), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mark_latest: markLatest }) })); }
export async function markPublishedVersionLatest(base: string, versionID: string, fetcher: typeof fetch = fetch): Promise<ApiMod> { return json(await fetcher(endpoint(base, `/versions/${encodeURIComponent(versionID)}/mark-latest`), { method: 'POST', credentials: 'same-origin' })); }
export interface AuthorArchiveUploadResult { version_id: string; version: string; state: string; platform?: 'windows' | 'android' | 'macos' | ''; platform_assets?: ApiPlatformAsset[]; size_bytes: number; sha256: string; dependencies?: unknown[]; scan_report?: ServerScanReport }
// `platform` uploads one platform's archive; omit it for a single archive that
// serves every platform. A version is one shape or the other, never both.
export async function uploadAuthorArchive(base: string, versionID: string, file: File | Blob, filename = 'archive.zip', platform?: 'windows' | 'android' | 'macos', fetcher: typeof fetch = fetch): Promise<AuthorArchiveUploadResult> { const body = new FormData(); body.append('archive', file, filename); const suffix = platform ? `?platform=${encodeURIComponent(platform)}` : ''; return json(await fetcher(endpoint(base, `/author/versions/${encodeURIComponent(versionID)}/archive${suffix}`), { method: 'POST', credentials: 'same-origin', body })); }
export async function uploadModImages(base: string, modID: string, files: File[], append = false, fetcher: typeof fetch = fetch): Promise<{ mod_id: string; count: number; items?: Array<{ url: string }> }> { const body = new FormData(); files.forEach((file) => body.append('images', file, file.name)); const suffix = append ? '?append=true' : ''; return json(await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(modID)}/images${suffix}`), { method: 'POST', credentials: 'same-origin', body })); }
export async function unpublishAuthorMod(base: string, modID: string, fetcher: typeof fetch = fetch): Promise<ApiMod> { return json(await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(modID)}/unpublish`), { method: 'POST', credentials: 'same-origin' })); }
export async function deleteAuthorMod(base: string, modID: string, fetcher: typeof fetch = fetch): Promise<void> { const response = await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(modID)}`), { method: 'DELETE', credentials: 'same-origin' }); if (!response.ok) { const body = await response.json().catch(() => null) as { code?: string } | null; throw new Error(body?.code || `http_${response.status}`); } }
export async function fetchModImages(base: string, modID: string, fetcher: typeof fetch = fetch): Promise<Array<{ url: string }>> { const result = await json<{ items?: Array<{ url?: string }> }>(await fetcher(endpoint(base, `/mods/${encodeURIComponent(modID)}/images`), { credentials: 'same-origin' })); return (result.items || []).filter((item): item is { url: string } => typeof item.url === 'string' && item.url.length > 0); }
export async function clearModImages(base: string, modID: string, fetcher: typeof fetch = fetch): Promise<void> { const response = await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(modID)}/images`), { method: 'DELETE', credentials: 'same-origin' }); if (!response.ok) { const body = await response.json().catch(() => null) as { code?: string } | null; throw new Error(body?.code || `http_${response.status}`); } }
export async function reorderModImages(base: string, modID: string, filenames: string[], fetcher: typeof fetch = fetch): Promise<{ mod_id: string; count: number }> { return json(await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(modID)}/images`), { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filenames }) })); }
export async function listReviewSubmissions(base: string, query: ReviewPageQuery, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<ApiPage<ApiReviewSubmission> & { pending_count: number }> {
  const params = new URLSearchParams({ page: String(query.page), page_size: String(query.pageSize) });
  if (query.state && query.state !== 'all') params.set('state', query.state);
  return json(await fetcher(endpoint(base, `/review/submissions?${params}`), { credentials: 'same-origin', signal }));
}
export async function listAuthorSubmissions(base: string, query: ReviewPageQuery, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<ApiPage<ApiAuthorSubmission>> {
  const params = new URLSearchParams({ page: String(query.page), page_size: String(query.pageSize) });
  if (query.state && query.state !== 'all') params.set('state', query.state);
  return json(await fetcher(endpoint(base, `/author/submissions?${params}`), { credentials: 'same-origin', signal }));
}
export async function listReviewAudit(base: string, query: ReviewPageQuery, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<ApiPage<ApiReviewAudit>> {
  const params = new URLSearchParams({ page: String(query.page), page_size: String(query.pageSize) });
  return json(await fetcher(endpoint(base, `/review/audit?${params}`), { credentials: 'same-origin', signal }));
}
export async function getReviewSubmission(base: string, id: string, fetcher: typeof fetch = fetch): Promise<ApiReviewDetail> { return json(await fetcher(endpoint(base, `/review/submissions/${encodeURIComponent(id)}`), { credentials: 'same-origin' })); }

// fetchReviewFileDiff reads one file's before/after content. It is a separate
// request on purpose: a submission can hold hundreds of files, and the review
// page only opens the ones a reviewer actually expands. `platform` names the
// build whose diff is wanted; a single-archive version ignores it.
export async function fetchReviewFileDiff(base: string, submissionID: string, target: string, platform?: string, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<ApiReviewFileContentDiff> {
  const params = new URLSearchParams({ target });
  if (platform) params.set('platform', platform);
  return json(await fetcher(endpoint(base, `/review/submissions/${encodeURIComponent(submissionID)}/file-diff?${params}`), { credentials: 'same-origin', signal }));
}
export interface ReviewArchiveDownload { blob: Blob; filename: string; sha256: string; size_bytes: number }
// Reviewers inspect the package a submission would publish. The public archive
// endpoint answers for published versions only, so this is the only way to read the
// bytes of a pending build. The response is checked against the size and hash the
// server recorded, because a byte-level inspection that silently accepted other
// bytes would be worse than no download at all.
export async function fetchReviewArchive(base: string, submissionID: string, platform?: 'windows' | 'android' | 'macos', fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<ReviewArchiveDownload> {
  const suffix = platform ? `?platform=${encodeURIComponent(platform)}` : '';
  const response = await fetcher(endpoint(base, `/review/submissions/${encodeURIComponent(submissionID)}/archive${suffix}`), { credentials: 'same-origin', signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: string } | null;
    throw new Error(body?.code || `http_${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > 0 && bytes.byteLength !== declared) throw new Error('download_size_mismatch');
  const expected = (response.headers.get('x-archive-sha256') || '').trim().toLowerCase();
  const digest = bytesToHex(sha256(bytes));
  if (expected && digest !== expected) throw new Error('download_hash_mismatch');
  return { blob: new Blob([bytes], { type: 'application/zip' }), filename: attachmentName(response.headers.get('content-disposition')) || `review_${submissionID}.zip`, sha256: digest, size_bytes: bytes.byteLength };
}
// The server decides what the saved file is called, so the page never has to
// reconstruct a version's spelling.
function attachmentName(header: string | null): string {
  if (!header) return '';
  const quoted = /filename\s*=\s*"([^"]+)"/i.exec(header);
  if (quoted) return quoted[1].trim();
  const bare = /filename\s*=\s*([^;]+)/i.exec(header);
  return bare ? bare[1].trim() : '';
}
export async function unpublishVersion(base: string, id: string, reason: string, fetcher: typeof fetch = fetch): Promise<ApiVersion> { return json(await fetcher(endpoint(base, `/versions/${encodeURIComponent(id)}/unpublish`), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) })); }
export async function deleteAuthorVersion(base: string, id: string, fetcher: typeof fetch = fetch): Promise<void> { const response = await fetcher(endpoint(base, `/author/versions/${encodeURIComponent(id)}`), { method: 'DELETE', credentials: 'same-origin' }); if (!response.ok) { const body = await response.json().catch(() => null) as { code?: string } | null; throw new Error(body?.code || `http_${response.status}`); } }
export async function deprecateVersion(base: string, id: string, reason: string, fetcher: typeof fetch = fetch): Promise<ApiVersion> { return json(await fetcher(endpoint(base, `/versions/${encodeURIComponent(id)}/deprecate`), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) })); }
export async function clearVersionDeprecation(base: string, id: string, fetcher: typeof fetch = fetch): Promise<ApiVersion> { return json(await fetcher(endpoint(base, `/versions/${encodeURIComponent(id)}/deprecate`), { method: 'DELETE', credentials: 'same-origin' })); }
export async function editAuthorVersion(base: string, id: string, version: string, releaseNotes: string, dependencies: unknown[] = [], fetcher: typeof fetch = fetch): Promise<ApiVersion> { return json(await fetcher(endpoint(base, `/author/versions/${encodeURIComponent(id)}/edit`), { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, release_notes: releaseNotes, dependencies }) })); }
export async function decideReview(base: string, submissionID: string, decision: 'approve' | 'reject', reason: string, fetcher: typeof fetch = fetch): Promise<ApiSubmission> { return json(await fetcher(endpoint(base, `/review/submissions/${encodeURIComponent(submissionID)}/decision`), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, reason }) })); }
export async function publishReview(base: string, submissionID: string, fetcher: typeof fetch = fetch): Promise<ApiSubmission> { return json(await fetcher(endpoint(base, `/review/submissions/${encodeURIComponent(submissionID)}/publish`), { method: 'POST', credentials: 'same-origin' })); }

export interface AuthorModSourceInput {
  source_type: 'local' | 'github_releases';
  github_owner?: string;
  github_repo?: string;
  github_asset_regex?: string;
  github_source_code?: boolean;
  github_platform_assets?: ApiGitHubPlatformRule[];
}

export interface SyncItemResult {
  release_id: number;
  tag: string;
  action: 'created' | 'skipped' | 'failed';
  reason?: string;
  version_id?: string;
  asset_name?: string;
  sha256?: string;
  size_bytes?: number;
}

export interface SyncSummary {
  mod_id: string;
  synced_at: string;
  created: number;
  skipped: number;
  failed: number;
  items: SyncItemResult[];
  last_error?: string;
}

export async function updateAuthorModSource(
  base: string,
  id: string,
  input: AuthorModSourceInput,
  fetcher: typeof fetch = fetch
): Promise<ApiMod> {
  return json(
    await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(id)}/source`), {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  );
}

export type GitHubWorkflowSnippet = {
  mod_id: string;
  path: string;
  owner: string;
  repo: string;
  rules: GitHubWorkflowRules;
  content: string;
  notify_url: string;
};

export type GitHubWorkflowRules = {
  shared?: string;
  windows?: string;
  android?: string;
  macos?: string;
  /**
   * A scope that may publish the Release source archive (zipball) instead of an
   * uploaded asset. A repository that only ships source has no file name to
   * match, so these flags are the only record of what makes a release
   * publishable; the generated workflow carries them next to the patterns.
   */
  shared_source_code?: boolean;
  windows_source_code?: boolean;
  android_source_code?: boolean;
  macos_source_code?: boolean;
};

export type GitHubWorkflowTemplate = {
  path: string;
  rules: GitHubWorkflowRules;
  content: string;
  notify_url: string;
};

// fetchAuthorWorkflowTemplate fetches the release-notification workflow with the
// author's current matchers already embedded. The draft form has no mod yet, so
// the patterns are passed in rather than read from a stored mod: what the author
// copies is exactly what the notification will send.
export async function fetchAuthorWorkflowTemplate(
  base: string,
  rules: GitHubWorkflowRules = {},
  fetcher: typeof fetch = fetch
): Promise<GitHubWorkflowTemplate> {
  const params = new URLSearchParams();
  for (const key of ['shared', 'windows', 'android', 'macos'] as const) {
    const value = rules[key]?.trim();
    if (value) params.set(key, value);
  }
  // The flags are sent as "1" because the template route reads them from the
  // query string; a source-only repository has no pattern to send instead.
  for (const key of ['shared_source_code', 'windows_source_code', 'android_source_code', 'macos_source_code'] as const) {
    if (rules[key]) params.set(key, '1');
  }
  const query = params.toString();
  const path = `/author/workflow-template${query ? `?${query}` : ''}`;
  const response = await fetcher(endpoint(base, path), {
    method: 'GET',
    credentials: 'same-origin',
  });
  return json(response);
}

// authorWorkflowSnippet fetches the copy-ready workflow the hub generates for
// one mod. The server owns the file body so the hub URL and endpoint path in it
// always match the deployment that produced it.
export async function fetchAuthorModWorkflow(
  base: string,
  id: string,
  fetcher: typeof fetch = fetch
): Promise<GitHubWorkflowSnippet> {
  const response = await fetcher(endpoint(base, `/author/mods/${encodeURIComponent(id)}/github-workflow`), {
    method: 'GET',
    credentials: 'same-origin',
  });
  return json(response);
}

export async function syncAuthorModGitHub(
  base: string,
  id: string,
  fetcher: typeof fetch = fetch
): Promise<SyncSummary> {
  const url = endpoint(base, `/author/mods/${encodeURIComponent(id)}/github-sync`);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetcher(url, { method: 'POST', credentials: 'same-origin' });
    const contentType = response.headers.get('content-type') || '';
    if (response.ok || ![502, 503, 504].includes(response.status) || contentType.includes('json')) {
      return json(response);
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  throw new Error('github_sync_gateway_unavailable');
}
