/**
 * 界面文案覆盖（Linguist 式）的纯逻辑。
 *
 * 基线字典在代码里（`messages/*.ts`），覆盖文档在服务端。本模块只做三件与
 * React 无关的事，方便直接测：
 *
 *   1. 把任意上游值收敛成安全的覆盖文档；
 *   2. 判定一条覆盖的占位符是否仍与基线一致（`{name}` 少一个就渲染出半句话）；
 *   3. 把「键 × 语言」铺成管理页要显示的行，并支持搜索/筛选。
 */

import { DEFAULT_LANG, SUPPORTED_LANGS, type Lang } from './types';

/** `all` 伪语言：这一条覆盖对所有语言生效，具体语言优先于它。 */
export const OVERRIDE_ALL = 'all';

/** 一条覆盖：语言 → 替换文本。没出现的语言表示「退回基线」。 */
export type OverrideValues = Record<string, string | undefined>;
export type OverrideMap = Record<string, OverrideValues>;

/** 基线字典：语言 → 键 → 原文。 */
export type BaselineDictionary = Record<string, Record<string, string>>;

/** 把任意上游值收敛成覆盖文档，永不抛错。 */
export function parseOverrideMap(raw: unknown): OverrideMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: OverrideMap = {};
  for (const [key, values] of Object.entries(raw as Record<string, unknown>)) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    const entry: OverrideValues = {};
    for (const [lang, text] of Object.entries(values as Record<string, unknown>)) {
      if (typeof text !== 'string') continue;
      const trimmed = text.trim();
      if (trimmed) entry[lang] = trimmed;
    }
    if (Object.keys(entry).length > 0) out[key] = entry;
  }
  return out;
}

/**
 * 当前语言最终生效的覆盖文本；没有覆盖时返回 `null`（调用方据此回退到字典）。
 *
 * 具体语言优先于 `all`：只有在某语言没有自己的覆盖时，`all` 才补位。
 */
export function overrideTextFor(overrides: OverrideMap | null | undefined, key: string, lang: string): string | null {
  const values = overrides?.[key];
  if (!values) return null;
  // 空白当没有：服务端存的是修剪过的值，但运行时不保证一定是解析过的对象，
  // 让这里也挡住纯空白，界面就不会因为一条空覆盖变成空白文案。
  const exact = values[lang]?.trim();
  if (exact) return exact;
  const all = values[OVERRIDE_ALL]?.trim();
  return all ? all : null;
}

/** 模板里的占位符集合，按字典序去重；`{{` 这样的转义不算占位符。 */
export function collectPlaceholders(template: string): string[] {
  const names = new Set<string>();
  for (const match of template.matchAll(/\{\{|\}\}|\{([^{}\s]+)\}/g)) {
    if (match[0] === '{{' || match[0] === '}}') continue;
    if (match[1]) names.add(match[1]);
  }
  return [...names].sort();
}

export interface PlaceholderProblem {
  /** 基线里有、覆盖文本里丢掉的占位符：渲染出的句子会缺内容。 */
  missing: string[];
  /** 覆盖文本里多出来的占位符：渲染时会原样显示成 `{name}`。 */
  extra: string[];
}

/**
 * 比对覆盖文本与基线模板的占位符。
 *
 * 返回 `null` 表示一致；不一致时给出缺的与多的两组名字，界面按语言提示。
 * 空覆盖文本（等于退回基线）不需要检查。
 */
export function placeholderMismatch(baseline: string | undefined, candidate: string | undefined): PlaceholderProblem | null {
  if (!candidate?.trim()) return null;
  const expected = collectPlaceholders(baseline ?? '');
  const actual = collectPlaceholders(candidate);
  const missing = expected.filter((name) => !actual.includes(name));
  const extra = actual.filter((name) => !expected.includes(name));
  if (missing.length === 0 && extra.length === 0) return null;
  return { missing, extra };
}

/** 管理页里一行：一个键的基线、覆盖与问题。 */
export interface OverrideRow {
  key: string;
  /** 基线原文（按语言）。只有受支持语言，缺项为 undefined。 */
  baseline: Partial<Record<Lang, string>>;
  /** 覆盖值（按语言，含 `all`）。 */
  values: OverrideValues;
  /** 各语言上的占位符问题；只有出问题的语言才在这里出现。 */
  problems: Partial<Record<Lang | typeof OVERRIDE_ALL, PlaceholderProblem>>;
  /** 是否已经有任何语言的覆盖。 */
  overridden: boolean;
}

/**
 * 某一语言用于占位符比对的基线：优先该语言自己的原文，没有则退回默认语言。
 * 覆盖文本是照着一种语言的句子改的，占位符以那句为准。
 */
export function baselineTemplateFor(baseline: Partial<Record<Lang, string>>, lang: Lang): string {
  return baseline[lang] ?? baseline[DEFAULT_LANG] ?? '';
}

/** 计算一行上的占位符问题。`all` 要同时对每种语言的基线成立。 */
export function rowProblems(baseline: Partial<Record<Lang, string>>, values: OverrideValues): OverrideRow['problems'] {
  const problems: OverrideRow['problems'] = {};
  if (values[OVERRIDE_ALL]) {
    for (const lang of SUPPORTED_LANGS) {
      if (values[lang]) continue;
      const problem = placeholderMismatch(baselineTemplateFor(baseline, lang), values[OVERRIDE_ALL]);
      if (problem) problems[lang] = problem;
    }
  }
  for (const lang of SUPPORTED_LANGS) {
    const candidate = values[lang];
    if (!candidate) continue;
    const problem = placeholderMismatch(baselineTemplateFor(baseline, lang), candidate);
    if (problem) problems[lang] = problem;
  }
  return problems;
}

/** 把字典键铺成管理页的行。 */
export function buildRows(keys: readonly string[], baseline: BaselineDictionary, overrides: OverrideMap): OverrideRow[] {
  return keys.map((key) => {
    const base: Partial<Record<Lang, string>> = {};
    for (const lang of SUPPORTED_LANGS) {
      const text = baseline[lang]?.[key];
      if (text) base[lang] = text;
    }
    const values = overrides[key] ?? {};
    return {
      key,
      baseline: base,
      values,
      problems: rowProblems(base, values),
      overridden: Object.keys(values).length > 0,
    };
  });
}

export type OverrideFilter = 'all' | 'overridden' | 'problems';

export interface RowQuery {
  /** 命中键名或任一语言（基线/覆盖）的文本，忽略大小写。 */
  text?: string;
  /** 命名空间（键的第一段）；空表示全部。 */
  namespace?: string;
  filter?: OverrideFilter;
}

/** 搜索与筛选。文本命中包含基线原文，因为管理员常常只记得那句话。 */
export function filterRows(rows: readonly OverrideRow[], query: RowQuery): OverrideRow[] {
  const needle = query.text?.trim().toLowerCase() ?? '';
  return rows.filter((row) => {
    if (query.namespace && !row.key.startsWith(`${query.namespace}.`)) return false;
    if (query.filter === 'overridden' && !row.overridden) return false;
    if (query.filter === 'problems' && Object.keys(row.problems).length === 0) return false;
    if (!needle) return true;
    if (row.key.toLowerCase().includes(needle)) return true;
    for (const lang of SUPPORTED_LANGS) {
      if (row.baseline[lang]?.toLowerCase().includes(needle)) return true;
    }
    for (const text of Object.values(row.values)) {
      if (text?.toLowerCase().includes(needle)) return true;
    }
    return false;
  });
}

/** 字典里出现过的命名空间，按字母序；第一段就是命名空间。 */
export function namespacesOf(keys: readonly string[]): string[] {
  const names = new Set<string>();
  for (const key of keys) {
    const [namespace] = key.split('.');
    if (namespace) names.add(namespace);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

export interface OverrideStats {
  total: number;
  overridden: number;
  problems: number;
}

export function overrideStats(rows: readonly OverrideRow[]): OverrideStats {
  let overridden = 0;
  let problems = 0;
  for (const row of rows) {
    if (row.overridden) overridden += 1;
    if (Object.keys(row.problems).length > 0) problems += 1;
  }
  return { total: rows.length, overridden, problems };
}

/**
 * 把界面上的草稿收敛成请求里的 `values`：去空白、丢空串、丢掉不认识的键。
 * 全部为空时返回空对象，语义是「删掉这条覆盖」。
 */
export function cleanOverrideValues(values: OverrideValues): Record<string, string> {
  const out: Record<string, string> = {};
  for (const lang of [...SUPPORTED_LANGS, OVERRIDE_ALL] as string[]) {
    const text = values[lang]?.trim();
    if (text) out[lang] = text;
  }
  return out;
}

/** 两次草稿是否等价，用于「未保存修改」判定与只在有改动时保存。 */
export function overrideValuesEqual(a: OverrideValues, b: OverrideValues): boolean {
  const left = cleanOverrideValues(a);
  const right = cleanOverrideValues(b);
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((lang) => left[lang] === right[lang]);
}