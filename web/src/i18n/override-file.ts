/**
 * 译文覆盖的导出/导入文件。
 *
 * 为什么要单独一个格式，而不是复用整份设置备份：
 *
 * - 翻译是「把文件交给别人」的活。settings 备份里有代理模板、节点、令牌标记，
 *   发给翻译没意义，还会让人误以为改坏了别的东西。
 * - 文件带上 `baseline`，翻译不必回管理页对着屏幕一句句比对；导入时只读 `values`，
 *   `baseline` 是给人看的上下文，服务器也不认识它。
 * - 语义只有一条：**文件里出现的键就按文件来（空值 = 删掉这条覆盖，退回基线），
 *   没出现的键保持原样**。这样既能整份搬运，也能只导入一个子集。
 *
 * 这里只做形状与类型判断；写入仍然走 `PATCH /admin/i18n`，长度、预算、键名规范
 * 和原子性都由服务端那一份校验负责，前端不复刻。
 */
import type { I18nEdit } from '../../../ui/i18n-api';
import { SUPPORTED_LANGS, type Lang } from './types';
import {
  OVERRIDE_ALL,
  cleanOverrideValues,
  overrideValuesEqual,
  type OverrideMap,
  type OverrideRow,
  type OverrideValues,
} from './overrides';

export const I18N_FILE_FORMAT = 'submodhub-i18n-overrides';
export const I18N_FILE_VERSION = 1;
/** 与整份设置备份同一个量级：再大就不是「界面文案覆盖」了，先让人看一眼。 */
export const I18N_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** 允许出现在文件里的语言键：受支持语言 + `all` 伪语言。 */
const FILE_LOCALES: readonly string[] = [...SUPPORTED_LANGS, OVERRIDE_ALL];

/**
 * 键名形状与服务端 `i18nKeyPattern` 保持一致（`internal/httpapi/i18n_admin.go`）。
 * 真实字典里有 `content.state.ready_for_review` 这种带下划线的键，客户端如果拿
 * 更严的规则去卡，导自己的文件都会被拒。
 */
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
const KEY_MAX_RUNES = 120;

export interface OverrideFileEntry {
  key: string;
  /** 给人看的基线原文，导入时忽略。 */
  baseline: Record<string, string>;
  /** 覆盖值；`{}` 表示这条键没有覆盖。 */
  values: OverrideValues;
}

export interface OverrideFile {
  format: typeof I18N_FILE_FORMAT;
  version: number;
  exported_at: string;
  locales: string[];
  entries: OverrideFileEntry[];
}

export type OverrideFileIssue =
  | 'too_large'
  | 'invalid_json'
  | 'unsupported_format'
  | 'empty_file'
  | 'invalid_entry'
  | 'unknown_locale';

export type OverrideFileParse =
  | { ok: true; entries: Map<string, OverrideValues>; unknownKeys: string[] }
  | { ok: false; issue: OverrideFileIssue; detail: string };

/**
 * 导出整张表（含所有键，而不只是被覆盖的那些）。
 *
 * 只导出被改过的键，翻译拿到文件就看不到「还有哪些没翻」；而全表导出后原样导入
 * 也是幂等的，所以没必要为「只导出改动」再分一个模式。
 */
export function buildOverrideFile(rows: readonly OverrideRow[], exportedAt: string): OverrideFile {
  return {
    format: I18N_FILE_FORMAT,
    version: I18N_FILE_VERSION,
    exported_at: exportedAt,
    locales: [...SUPPORTED_LANGS],
    entries: rows.map((row) => ({
      key: row.key,
      baseline: Object.fromEntries(SUPPORTED_LANGS.map((lang: Lang) => [lang, row.baseline[lang] ?? ''])),
      values: cleanOverrideValues(row.values),
    })),
  };
}

/** `submodhub-i18n-0.10.8-20261117-1255.json`：版本 + 时间，方便并排比对两份文件。 */
export function overrideFileName(version: string, at: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `submodhub-i18n-${version || 'dev'}-${stamp}.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 解析导入文件。`knownKeys` 是当前字典的键集合：文件里多出来的键（来自更新的
 * 版本，或者拼错了）会被跳过并回报，而不是让整份导入失败——否则一次版本回退就
 * 会让人完全没法导入。
 */
export function parseOverrideFile(
  text: string,
  knownKeys: ReadonlySet<string> | readonly string[],
  sizeBytes?: number,
): OverrideFileParse {
  if (typeof sizeBytes === 'number' && sizeBytes > I18N_FILE_MAX_BYTES) {
    return { ok: false, issue: 'too_large', detail: `${sizeBytes}` };
  }
  if (text.length > I18N_FILE_MAX_BYTES) {
    return { ok: false, issue: 'too_large', detail: `${text.length}` };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, issue: 'invalid_json', detail: '' };
  }
  if (!isRecord(raw) || raw.format !== I18N_FILE_FORMAT) {
    return { ok: false, issue: 'unsupported_format', detail: isRecord(raw) ? String(raw.format ?? '') : '' };
  }
  if (raw.version !== I18N_FILE_VERSION) {
    return { ok: false, issue: 'unsupported_format', detail: `version ${String(raw.version ?? '')}` };
  }
  const list = raw.entries;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, issue: 'empty_file', detail: '' };
  }

  const known = Array.isArray(knownKeys) ? new Set(knownKeys) : (knownKeys as ReadonlySet<string>);
  const entries = new Map<string, OverrideValues>();
  const unknownKeys: string[] = [];

  for (const entry of list) {
    if (!isRecord(entry)) return { ok: false, issue: 'invalid_entry', detail: '' };
    const key = entry.key;
    if (typeof key !== 'string' || !KEY_PATTERN.test(key) || [...key].length > KEY_MAX_RUNES) {
      return { ok: false, issue: 'invalid_entry', detail: String(key ?? '') };
    }
    const values = entry.values ?? {};
    if (!isRecord(values)) return { ok: false, issue: 'invalid_entry', detail: key };
    const clean: Record<string, string> = {};
    for (const [locale, value] of Object.entries(values)) {
      if (!FILE_LOCALES.includes(locale)) {
        return { ok: false, issue: 'unknown_locale', detail: locale };
      }
      if (typeof value !== 'string') return { ok: false, issue: 'invalid_entry', detail: key };
      clean[locale] = value;
    }
    if (!known.has(key)) {
      unknownKeys.push(key);
      continue;
    }
    // 后出现的条目覆盖前面的：JSON 里同一个键写两遍时，以最后一条为准。
    entries.set(key, cleanOverrideValues(clean));
  }

  if (entries.size === 0) {
    // 一条都不认识的键也算「空文件」：多半是拿错了版本导出的文件。
    return { ok: false, issue: 'empty_file', detail: unknownKeys.join(', ') };
  }
  return { ok: true, entries, unknownKeys };
}

export interface OverrideImportDiff {
  /** 真正需要提交的编辑；与当前状态完全一致的键不会出现在这里。 */
  edits: I18nEdit[];
  /** 之前没有覆盖、文件里给了文本。 */
  added: number;
  /** 之前有覆盖、文件里改成了另一段文本。 */
  updated: number;
  /** 之前有覆盖、文件里留空（= 退回基线）。 */
  removed: number;
  /** 文件与当前状态一致。 */
  unchanged: number;
}

/** 把导入条目与当前覆盖比对，得出「会新增/更新/删除多少条」。 */
export function diffOverrideImport(
  entries: Map<string, OverrideValues> | Record<string, OverrideValues>,
  current: OverrideMap,
): OverrideImportDiff {
  const diff: OverrideImportDiff = { edits: [], added: 0, updated: 0, removed: 0, unchanged: 0 };
  const pairs = entries instanceof Map ? [...entries.entries()] : Object.entries(entries);
  for (const [key, rawValues] of pairs) {
    const after = cleanOverrideValues(rawValues);
    const before = current[key] ?? {};
    if (overrideValuesEqual(after, before)) {
      diff.unchanged += 1;
      continue;
    }
    diff.edits.push({ key, values: after });
    if (Object.keys(after).length === 0) diff.removed += 1;
    else if (Object.keys(before).length === 0) diff.added += 1;
    else diff.updated += 1;
  }
  return diff;
}
