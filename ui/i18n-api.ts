/**
 * 界面文案覆盖（Linguist 式）的 API 契约。
 *
 * 覆盖文档是设置文档的一部分，所以修订号与 `/admin/settings` 共用：管理员在
 * 「多语言」标签里改一条文案，和改标签目录一样会让整页的 revision 前进一格，
 * 其他卡片必须跟着换成本次响应的 revision，否则下一次保存会被判定为冲突。
 */

/** 一份覆盖文档：字典键 → 语言 → 替换文本。`all` 是伪语言，表示所有语言通用。 */
export type I18nOverrideMap = Record<string, Record<string, string>>;

export interface I18nOverridesResponse {
  revision: number;
  default_language: string;
  locales: string[];
  overrides: I18nOverrideMap;
}

/**
 * 内容侧欠账：界面文案之外，模组与标签这些服务端内容还有多少没有英文。
 * 只统计公开目录里看得到的东西，否则管理员会去追一个访客根本看不到的草稿。
 */
export interface I18nCoverage {
  mods_total: number;
  mods_missing_english_summary: number;
  tags_total: number;
  tags_missing_english_name: number;
  override_keys: number;
}

export interface I18nAdminState extends I18nOverridesResponse {
  coverage: I18nCoverage;
  /** 当前覆盖文档序列化后的字节数，以及服务端接受的预算。 */
  override_bytes: number;
  override_limit_bytes: number;
}

/**
 * 一次保存里对某个键的改动。
 *
 * `values` 里没有出现的语言表示「该语言退回基线」；整份为空表示删掉这条覆盖。
 */
export interface I18nEdit {
  key: string;
  values: Record<string, string>;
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
    const message = data?.message || res.statusText || 'request failed';
    throw new Error(`${code}: ${message}`);
  }
  return data as T;
}

const trimBase = (base: string) => base.replace(/\/$/, '');

/** 公开读取：页面加载时拿覆盖文档，无需登录。 */
export async function fetchI18nOverrides(
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<I18nOverridesResponse> {
  const res = await fetcher(`${trimBase(base)}/i18n`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
  });
  return handleResponse<I18nOverridesResponse>(res);
}

/** 管理页读取：额外带上内容覆盖统计与字节预算。 */
export async function fetchAdminI18n(
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<I18nAdminState> {
  const res = await fetcher(`${trimBase(base)}/admin/i18n`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
  });
  return handleResponse<I18nAdminState>(res);
}

/**
 * 保存一批覆盖。整批要么全部生效要么全部不生效：服务端先校验完每一条再写入，
 * 所以不用担心「前两条改好了、第三条报错」。
 */
export async function saveI18nEdits(
  edits: I18nEdit[],
  revision: number,
  csrfToken: string,
  base = '/api/v1',
  fetcher: typeof fetch = fetch
): Promise<I18nAdminState> {
  const res = await fetcher(`${trimBase(base)}/admin/i18n`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ revision, edits }),
  });
  return handleResponse<I18nAdminState>(res);
}