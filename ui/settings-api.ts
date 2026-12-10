import { normalizeTagGroups, toTagGroupWire, type TagGroup } from './tags-api.js';

export type DownloadNodeType = 'github_relay' | 'cloudreve';
export interface DownloadNodeInput {
 id: string; name: string; type: DownloadNodeType; enabled: boolean; weight: number;
 capabilities: string[]; base_url?: string; api_base_url?: string; username?: string;
 directory?: string; allowed_download_origins?: string[]; password: string;
}
export interface DownloadNode extends Omit<DownloadNodeInput, 'password' | 'type'> {
 type: DownloadNodeType | 'builtin'; credential_configured: boolean; revision: number;
 status: string; error_code?: string; last_checked_at?: string;
 mirror_states?: Partial<Record<'pending' | 'uploading' | 'ready' | 'failed', number>>;
 app_asset_states?: Partial<Record<'pending' | 'uploading' | 'ready' | 'failed', number>>;
}
export interface DownloadNodeSettings {
 items: DownloadNode[]; revision: number; builtin_fallback: boolean; master_key_configured: boolean;
}
export interface DownloadNodeTestResult { ok: boolean; error_code: string; elapsed_ms: number; scope: string; creates_temporary_files: boolean }
const nodeURL = (base: string, id?: string) => `${base.replace(/\/$/, '')}/admin/download-nodes${id ? `/${encodeURIComponent(id)}` : ''}`;
export async function fetchDownloadNodes(base = '/api/v1', fetcher: typeof fetch = fetch): Promise<DownloadNodeSettings> {
 return handleResponse<DownloadNodeSettings>(await fetcher(nodeURL(base), {headers:{Accept:'application/json'}}));
}
export async function saveDownloadNode(input: DownloadNodeInput, revision: number, csrf: string, editing: boolean, base = '/api/v1', fetcher: typeof fetch = fetch): Promise<DownloadNodeSettings> {
 const node: DownloadNodeInput = {id:input.id,name:input.name,type:input.type,enabled:input.enabled,weight:input.weight,capabilities:input.capabilities,password:input.password};
 if(input.type === 'github_relay') node.base_url=input.base_url;
 else {node.api_base_url=input.api_base_url;node.username=input.username;node.directory=input.directory;node.allowed_download_origins=input.allowed_download_origins?.map(origin=>origin.trim()).filter(Boolean);}
 return handleResponse<DownloadNodeSettings>(await fetcher(nodeURL(base, editing ? input.id : undefined), {method:editing?'PUT':'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({revision,node})}));
}
export async function deleteDownloadNode(id: string, revision: number, csrf: string, base = '/api/v1', fetcher: typeof fetch = fetch): Promise<DownloadNodeSettings> {
 return handleResponse<DownloadNodeSettings>(await fetcher(nodeURL(base,id),{method:'DELETE',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({revision})}));
}
export async function retryDownloadMirrors(id: string, revision: number, csrf: string, base = '/api/v1', fetcher: typeof fetch = fetch): Promise<{retried: number}> {
 return handleResponse<{retried: number}>(await fetcher(`${nodeURL(base,id)}/retry-mirrors`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({revision})}));
}
export async function testDownloadNode(id: string, revision: number, csrf: string, base = '/api/v1', fetcher: typeof fetch = fetch): Promise<DownloadNodeTestResult> {
 return handleResponse<DownloadNodeTestResult>(await fetcher(`${nodeURL(base,id)}/test`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({revision})}));
}

/**
 * GitHub 自己在这一小时内计入该令牌的用量，取自最近一次 API 响应的配额头。
 *
 * 与 `requests_last_hour` 是两回事：这里也包含其他共用同一把令牌的服务，
 * 而且不含 GitHub 不收费的条件请求（304）。代理摘掉配额头时整个字段缺失。
 */
export interface GitHubTokenRateLimit {
  /** 该令牌每小时上限（配置令牌后为 5000）。 */
  limit: number;
  /** 本小时窗口内已计入的请求数。 */
  used: number;
  /** 配额窗口重置时间；GitHub 未返回重置头时缺失。 */
  reset_at?: string;
  /** 这份数字来自哪一次响应，用来判断它是否已经过时。 */
  observed_at: string;
}

export interface GitHubTokenUsage {
  /**
   * 本服务近 60 分钟发给 GitHub API 的请求数（含 304 条件请求）。
   * 进程重启或更换令牌后从 0 重新开始。
   */
  requests_last_hour: number;
  rate_limit?: GitHubTokenRateLimit | null;
}

export interface SiteSettings {
  github_proxy_template: string;
  /** 是否已保存 GitHub API 令牌；响应永远不回显令牌本身。 */
  github_token_configured: boolean;
  /** 令牌是否加密落盘（取决于部署是否配置了 master key）。 */
  github_token_encrypted: boolean;
  /** 已保存令牌的末四位，便于确认当前装的是哪一把。 */
  github_token_hint?: string;
  /**
   * 当前令牌的用量。只有装了令牌才有这个字段：匿名请求花的是共享 IP 配额，
   * 不属于任何一把令牌。
   */
  github_token_usage?: GitHubTokenUsage | null;
  /** 实际生效的刷新窗口（Go duration，如 "4h30m0s"）；"0s" 表示已关闭自动刷新。 */
  github_sync_max_age: string;
  /** True when the deployment environment pins the refresh window. */
  github_sync_max_age_locked: boolean;
  /**
   * 客户端强制更新阈值（规范化的 x.y.z）；空字符串表示关闭。
   *
   * 客户端启动时先读公开的 `/api/v1/client-policy`，低于这个版本就停在强制更新窗口，
   * 不再渲染界面——所以这里存的是「最低可用版本」，不是「最新版本」。
   */
  min_client_version: string;
  /**
   * 建议更新的「指定版本」下限；空字符串表示不按指定版本判断。
   *
   * 它不会阻止任何操作：命中时客户端只是把自更新窗口弹出来并加一条说明。
   * 非空时落后阈值（`suggest_lag_*`）不参与判断。
   */
  suggest_client_version: string;
  /** 落后服务端多少个「大版本」开始建议；0 表示该维度不判断。 */
  suggest_lag_major: number;
  /** 落后服务端多少个「小版本」开始建议；0 表示该维度不判断。 */
  suggest_lag_minor: number;
  /** 落后服务端多少个「补丁版本」开始建议；0 表示该维度不判断。 */
  suggest_lag_patch: number;
  /** 实际生效的标签目录（未配置时为服务端默认值）。 */
  tag_catalog: TagGroup[];
  master_key_configured: boolean;
  revision: number;
}

export interface ProxyTestItemResult {
  ok: boolean;
  elapsed_ms: number;
  error_code?: string;
}

export interface ProxyTestResponse {
  api: ProxyTestItemResult;
  asset: ProxyTestItemResult;
}

async function handleResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  if (!res.ok) {
    const code = data?.code || `http_${res.status}`;
    const msg = data?.message || res.statusText || 'request failed';
    throw new Error(`${code}: ${msg}`);
  }
  return data as T;
}

/**
 * 管理设置里的 `tag_catalog` 与公开目录共用同一份 wire 形状（snake_case）。
 *
 * 不归一化就用：管理页编辑的 `display_name` / `login_required` 会读成 undefined，
 * 保存时又按 camelCase 回传，被服务端的 `DisallowUnknownFields` 整份拒绝——错误
 * 却只报成 `revision required`。读写两侧都走 `ui/tags-api.ts` 的同一份映射。
 */
function normalizeSiteSettings(data: SiteSettings): SiteSettings {
  return {
    ...data,
    tag_catalog: Array.isArray(data?.tag_catalog) ? normalizeTagGroups(data.tag_catalog) : [],
  };
}

export async function fetchSettings(
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<SiteSettings> {
  const url = `${base.replace(/\/$/, '')}/admin/settings`;
  const res = await fetcher(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  return normalizeSiteSettings(await handleResponse<SiteSettings>(res));
}

/** PATCH 载荷：省略的字段保持原值，`github_token: ""` 表示清除令牌。 */
export interface SiteSettingsPatch {
  github_proxy_template?: string;
  github_token?: string;
  /** 传空字符串恢复默认 60 分钟；传 "0" 关闭自动刷新。 */
  github_sync_max_age?: string;
  /** 客户端强制更新阈值；传空字符串关闭强制更新。 */
  min_client_version?: string;
  /** 建议更新的指定版本；传空字符串表示不按指定版本判断。 */
  suggest_client_version?: string;
  /** 落后阈值（0 = 该维度不判断）；与 `suggest_client_version` 同时存在时后者优先。 */
  suggest_lag_major?: number;
  suggest_lag_minor?: number;
  suggest_lag_patch?: number;
  /** 整份替换标签目录；至少一个主标签，名称全局唯一。 */
  tag_catalog?: TagGroup[];
}

export async function updateSettings(
  patch: SiteSettingsPatch,
  revision: number,
  csrfToken: string,
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<SiteSettings> {
  const url = `${base.replace(/\/$/, '')}/admin/settings`;
  // 目录必须按 wire 形状回写：前端用 camelCase（`loginRequired`）表达，服务端
  // `DisallowUnknownFields` 只认 `login_required`。
  const body: Record<string, unknown> = { ...patch, revision };
  if (patch.tag_catalog) body.tag_catalog = toTagGroupWire(patch.tag_catalog);
  const res = await fetcher(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify(body),
  });
  return normalizeSiteSettings(await handleResponse<SiteSettings>(res));
}

/** 导出文档的格式标识与版本；不匹配的文档服务端会直接拒绝。 */
export const SETTINGS_TRANSFER_FORMAT = 'submodhub-settings';
export const SETTINGS_TRANSFER_VERSION = 1;
/** 服务端导入接口的请求体上限（256 KiB）；导出文件远小于它。 */
export const SETTINGS_TRANSFER_MAX_BYTES = 256 * 1024;

/** 导入导出文档里的一个下载节点。凭据只有 `credential_configured`，没有密码。 */
export interface SettingsTransferNode {
  id: string;
  name?: string;
  type?: string;
  enabled?: boolean;
  weight?: number;
  capabilities?: string[];
  base_url?: string;
  api_base_url?: string;
  username?: string;
  directory?: string;
  allowed_download_origins?: string[];
  credential_configured?: boolean;
  /** 仅导入时有效：非空表示给这个节点换一把新密码。 */
  password?: string;
}

export interface SettingsTransferDocument {
  format: string;
  version: number;
  exported_at?: string;
  settings: {
    github_proxy_template?: string;
    /** 存储值：空串表示用内置默认窗口。 */
    github_sync_max_age?: string;
    /** 客户端强制更新阈值；空串表示关闭。缺省表示「保持服务端现值」。 */
    min_client_version?: string;
    /** 建议更新的指定版本；空串表示不按指定版本判断。 */
    suggest_client_version?: string;
    /** 建议更新的落后阈值；缺省表示保持服务端现值，0 表示该维度不判断。 */
    suggest_lag_major?: number;
    suggest_lag_minor?: number;
    suggest_lag_patch?: number;
    tag_catalog?: TagGroup[];
    /** 仅导入时有效：非空表示替换令牌，`""` 表示清除。 */
    github_token?: string;
  };
  /** 缺省或 null 表示节点列表原样不动；空数组表示清空。 */
  download_nodes?: SettingsTransferNode[] | null;
}

/** 导出结果：已经取回的字节 + 服务端建议的文件名。 */
export interface SettingsTransferFile {
  blob: Blob;
  filename: string;
}

/**
 * 取回整份设置文档。
 *
 * 服务端把文件名放在 `Content-Disposition` 里（带时间戳），所以这里按 header
 * 解析，解析不到才退回一个固定名字；响应体不是 2xx 时把错误码抛给调用方。
 */
export async function exportSettings(
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<SettingsTransferFile> {
  const url = `${base.replace(/\/$/, '')}/admin/settings/export`;
  const res = await fetcher(url, { method: 'GET', headers: { Accept: 'application/json' } });
  if (!res.ok) await handleResponse<never>(res);
  const disposition = res.headers?.get('content-disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || 'submodhub-settings.json';
  return { blob: await res.blob(), filename };
}

/**
 * 导入整份设置：**整份替换**，不是补丁。
 *
 * 成功时返回最新的 `site_settings`，管理页直接用它刷新，不必再拉一次。
 */
export async function importSettings(
  document: unknown,
  csrfToken: string,
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<SiteSettings> {
  const url = `${base.replace(/\/$/, '')}/admin/settings/import`;
  const res = await fetcher(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify(document),
  });
  return normalizeSiteSettings(await handleResponse<SiteSettings>(res));
}

export async function testGitHubProxy(
  template: string,
  csrfToken: string,
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<ProxyTestResponse> {
  const url = `${base.replace(/\/$/, '')}/admin/settings/github-proxy/test`;
  const res = await fetcher(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      github_proxy_template: template,
    }),
  });
  return handleResponse<ProxyTestResponse>(res);
}
