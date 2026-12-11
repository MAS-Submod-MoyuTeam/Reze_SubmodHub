import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  FileJson,
  FileUp,
  Info,
  Languages,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  TriangleAlert,
  Wand2,
} from 'lucide-react';
import { readSession } from '../../../ui/auth-api';
import { fetchAdminI18n, saveI18nEdits, type I18nAdminState, type I18nEdit } from '../../../ui/i18n-api';
import { boundedFetcher, isRequestTimeout, requestTimeoutSeconds } from '../requestDeadline';
import {
  I18N_FILE_MAX_BYTES,
  LANG_LABELS,
  OVERRIDE_ALL,
  SUPPORTED_LANGS,
  buildOverrideFile,
  buildRows,
  cleanOverrideValues,
  diffOverrideImport,
  filterRows,
  messages,
  namespacesOf,
  overrideFileName,
  overrideStats,
  parseOverrideFile,
  overrideValuesEqual,
  rowProblems,
  useI18n,
  type OverrideFileIssue,
  type OverrideFilter,
  type OverrideImportDiff,
  type OverrideMap,
  type OverrideValues,
  type PlaceholderProblem,
} from '../i18n';
import { Pagination } from './Pagination';
import { triggerArchiveSave } from './reviewArchive';

interface Props {
  apiBase: string;
  /** 页面当前的设置修订号；保存时带上它，冲突交给管理页统一处理。 */
  revision: number;
  onSaved: (state: I18nAdminState) => void;
  onConflict: () => void;
  onToast: (type: 'success' | 'error', message: string) => void;
}

/** 字典里出现过的全部键（两种语言的并集，单边缺键时也不让管理页漏掉一条）。 */
function allDictionaryKeys(): string[] {
  const keys = new Set<string>();
  for (const lang of SUPPORTED_LANGS) {
    for (const key of Object.keys(messages[lang] ?? {})) keys.add(key);
  }
  return [...keys].sort((a, b) => a.localeCompare(b));
}

/**
 * `all` 字段的提示：同一句文案要对每种语言的基线都成立，所以取第一个出问题的
 * 语言展示即可，逐语言的细节留在各自语言的输入框上。
 */
function allProblemOf(
  problems: Partial<Record<string, PlaceholderProblem>>,
  value: string | undefined,
): PlaceholderProblem | undefined {
  if (!value?.trim()) return undefined;
  return SUPPORTED_LANGS.map((code) => problems[code]).find(Boolean);
}

/** 一个语言输入框：有草稿时显示草稿，没有时显示基线占位。 */
const OverrideField: React.FC<{
  label: string;
  baseline?: string;
  value: string;
  problem?: PlaceholderProblem;
  onChange: (next: string) => void;
}> = ({ label, baseline, value, problem, onChange }) => {
  const { t } = useI18n();
  return (
    <label className="block space-y-1">
      <span className="flex items-center justify-between gap-2 text-[11px] font-semibold text-neutral-200">
        <span>{label}</span>
        {value.trim() ? null : (
          <span className="font-normal text-neutral-500">
            {baseline ? t('admin.i18nBaselineLabel') : t('admin.i18nBaselineMissing')}
          </span>
        )}
      </span>
      <textarea
        rows={2}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={baseline || label}
        aria-invalid={problem ? true : undefined}
        spellCheck={false}
        className={`w-full resize-y rounded-lg border bg-neutral-950/40 px-2.5 py-2 text-xs leading-relaxed text-neutral-100 transition-all focus:bg-neutral-900 focus:outline-hidden focus:ring-2 ${
          problem
            ? 'border-rose-700 focus:border-rose-500 focus:ring-rose-400/15'
            : 'border-neutral-700 focus:border-emerald-600 focus:ring-emerald-400/15'
        }`}
      />
      {problem ? (
        <span className="flex flex-wrap gap-x-2 text-[11px] text-rose-400">
          {problem.missing.length > 0 ? (
            <span>
              {t('admin.i18nMissingPlaceholders', { names: problem.missing.map((name) => `{${name}}`).join(' ') })}
            </span>
          ) : null}
          {problem.extra.length > 0 ? (
            <span>
              {t('admin.i18nExtraPlaceholders', { names: problem.extra.map((name) => `{${name}}`).join(' ') })}
            </span>
          ) : null}
        </span>
      ) : null}
    </label>
  );
};

/**
 * 管理页「多语言」标签：Linguist 式界面文案覆盖。
 *
 * 列出的键来自前端字典（基线），改动只把被改过的那几条存到服务端，运行时盖在
 * 基线上。因此这里既不是翻译文件编辑器，也不要求把整份字典搬进数据库：发布新增
 * 文案时，管理页会自动多出对应的行，删掉一条覆盖就退回代码里的原文。
 *
 * 保存前会挡住占位符不一致的行：`{count}` 掉了会让整句话失去主语，而这类错误在
 * 页面上只表现为一行怪文字，很难在审阅时发现。
 */
export const I18nSettings: React.FC<Props> = ({ apiBase, revision, onSaved, onConflict, onToast }) => {
  const { t, reloadOverrides } = useI18n();
  const [state, setState] = useState<I18nAdminState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [namespace, setNamespace] = useState('');
  const [filter, setFilter] = useState<OverrideFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  /** 只放被改过的键：草稿里的空对象表示「删掉这条覆盖」。 */
  const [drafts, setDrafts] = useState<OverrideMap>({});
  /** 导出/导入：文件里出现的键按文件来，没出现的键不动。 */
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pendingImport, setPendingImport] = useState<
    { filename: string; diff: OverrideImportDiff; unknownKeys: string[] } | null
  >(null);
  const [fileNotice, setFileNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  const keys = useMemo(allDictionaryKeys, []);
  const namespaces = useMemo(() => namespacesOf(keys), [keys]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      // 与站点设置同一条存储锁：读取同样要有截止时间，卡住时落到可重试的错误态。
      const data = await fetchAdminI18n(apiBase, boundedFetcher());
      setState(data);
      setDrafts({});
    } catch (err) {
      setLoadError(
        isRequestTimeout(err)
          ? t('common.requestTimeout', { seconds: String(requestTimeoutSeconds()) })
          : err instanceof Error ? err.message : 'failed_to_load_translations'
      );
    } finally {
      setLoading(false);
    }
  }, [apiBase, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const serverOverrides = useMemo<OverrideMap>(() => state?.overrides ?? {}, [state]);

  // 服务端覆盖 + 本地草稿 = 当前要渲染的覆盖。草稿优先，因此删掉一条覆盖后
  // 该行会立刻回到基线显示。
  const effectiveOverrides = useMemo<OverrideMap>(() => {
    const merged: OverrideMap = { ...serverOverrides };
    for (const [key, values] of Object.entries(drafts)) {
      const cleaned = cleanOverrideValues(values);
      if (Object.keys(cleaned).length === 0) delete merged[key];
      else merged[key] = cleaned;
    }
    return merged;
  }, [serverOverrides, drafts]);

  const rows = useMemo(() => buildRows(keys, messages, effectiveOverrides), [keys, effectiveOverrides]);
  const stats = useMemo(() => overrideStats(rows), [rows]);
  const visibleRows = useMemo(
    () => filterRows(rows, { text: query, namespace, filter }),
    [rows, query, namespace, filter],
  );

  // 筛选变了就回第一页：否则筛选后的短列表会停在一个空页上。
  useEffect(() => {
    setPage(1);
  }, [query, namespace, filter, pageSize]);

  const pageCount = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = visibleRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  /** 有待保存的编辑；空白草稿与基线相等的条目会被剔除，不产生空请求。 */
  const edits = useMemo<I18nEdit[]>(
    () =>
      Object.keys(drafts)
        .map((key) => ({ key, values: cleanOverrideValues(drafts[key]) }))
        .filter((edit) => !overrideValuesEqual(edit.values, serverOverrides[edit.key] ?? {})),
    [drafts, serverOverrides],
  );

  const baselineByKey = useMemo(() => {
    const map = new Map<string, OverrideValues>();
    for (const row of rows) map.set(row.key, row.baseline);
    return map;
  }, [rows]);

  const draftProblems = useMemo(
    () =>
      edits
        .map((edit) => ({
          key: edit.key,
          problems: rowProblems(baselineByKey.get(edit.key) ?? {}, edit.values),
        }))
        .filter((entry) => Object.keys(entry.problems).length > 0),
    [edits, baselineByKey],
  );

  const setField = (key: string, field: string, value: string) => {
    setDrafts((current) => {
      const base = current[key] ?? serverOverrides[key] ?? {};
      return { ...current, [key]: { ...base, [field]: value } };
    });
  };

  const resetRow = (key: string) => {
    setDrafts((current) => ({ ...current, [key]: {} }));
  };

  const issueText = (issue: OverrideFileIssue): string => {
    switch (issue) {
      case 'too_large':
        return t('admin.i18nIssueTooLarge');
      case 'invalid_json':
        return t('admin.i18nIssueInvalidJson');
      case 'unsupported_format':
        return t('admin.i18nIssueUnsupported');
      case 'empty_file':
        return t('admin.i18nIssueEmpty');
      case 'unknown_locale':
        return t('admin.i18nIssueUnknownLocale');
      default:
        return t('admin.i18nIssueInvalidEntry');
    }
  };

  /**
   * 导出的是**已保存**的覆盖，未保存的草稿不写进文件——否则别人拿到的是一份
   * 只存在于本页内存里的配置。
   */
  const exportFile = () => {
    if (exporting) return;
    setExporting(true);
    setFileNotice(null);
    try {
      const rows = buildRows(keys, messages, serverOverrides);
      const at = new Date();
      const file = buildOverrideFile(rows, at.toISOString());
      // `__APP_VERSION__` 由构建注入；jsdom 里没有这个全局，文件名退化到 dev。
      const filename = overrideFileName(typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '', at);
      triggerArchiveSave(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }), filename);
      onToast('success', t('admin.i18nExportSaved', { filename }));
    } catch (err) {
      onToast('error', t('admin.i18nExportFailed', { error: err instanceof Error ? err.message : 'unknown_error' }));
    } finally {
      setExporting(false);
    }
  };

  /** 选完文件先解析、比对，再把「会改多少条」摆出来，绝不直接写库。 */
  const chooseFile = async (file: File | null) => {
    setPendingImport(null);
    setFileNotice(null);
    if (!file) return;
    if (file.size > I18N_FILE_MAX_BYTES) {
      setFileNotice({ kind: 'error', text: t('admin.i18nFileRejected', { reason: t('admin.i18nIssueTooLarge') }) });
      return;
    }
    const parsed = parseOverrideFile(await file.text(), keys, file.size);
    if (!parsed.ok) {
      const reason = parsed.detail ? `${issueText(parsed.issue)} · ${parsed.detail}` : issueText(parsed.issue);
      setFileNotice({ kind: 'error', text: t('admin.i18nFileRejected', { reason }) });
      return;
    }
    const diff = diffOverrideImport(parsed.entries, serverOverrides);
    if (diff.edits.length === 0) {
      setFileNotice({ kind: 'info', text: t('admin.i18nImportNothing') });
      return;
    }
    setPendingImport({ filename: file.name, diff, unknownKeys: parsed.unknownKeys });
  };

  const confirmImport = async () => {
    if (!pendingImport || importing) return;
    setImporting(true);
    try {
      const session = await readSession(apiBase);
      const updated = await saveI18nEdits(pendingImport.diff.edits, revision, session.csrf_token, apiBase);
      setState(updated);
      setDrafts({});
      onSaved(updated);
      await reloadOverrides();
      onToast('success', t('admin.i18nImported', { count: pendingImport.diff.edits.length }));
      setPendingImport(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown_error';
      if (message.includes('conflict') || message.includes('409')) {
        onConflict();
        onToast('error', t('admin.i18nConflict'));
        void load();
      } else {
        setFileNotice({ kind: 'error', text: t('admin.i18nImportFailed', { error: message }) });
        onToast('error', t('admin.i18nImportFailed', { error: message }));
      }
    } finally {
      setImporting(false);
    }
  };

  const save = async () => {
    if (saving || edits.length === 0) return;
    if (draftProblems.length > 0) {
      onToast('error', t('admin.i18nPlaceholderBlocked', { count: draftProblems.length }));
      return;
    }
    setSaving(true);
    try {
      const session = await readSession(apiBase);
      const updated = await saveI18nEdits(edits, revision, session.csrf_token, apiBase);
      setState(updated);
      setDrafts({});
      onSaved(updated);
      // 本页立即按新译文重渲染；其他访客下次加载时生效。
      await reloadOverrides();
      onToast('success', t('admin.i18nSaved', { count: edits.length }));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown_error';
      if (message.includes('conflict') || message.includes('409')) {
        onConflict();
        onToast('error', t('admin.i18nConflict'));
        void load();
      } else {
        onToast('error', t('admin.i18nSaveFailed', { error: message }));
      }
    } finally {
      setSaving(false);
    }
  };

  const bytes = state?.override_bytes ?? 0;
  const limitBytes = state?.override_limit_bytes ?? 0;

  return (
    <section className="bg-neutral-900 border border-neutral-800/90 rounded-xl shadow-xs hover:shadow-sm transition-shadow p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-950 text-indigo-300 border border-indigo-800/80">
            <Languages className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-neutral-100">{t('admin.i18nTitle')}</h2>
            <p className="text-xs text-neutral-400">{t('admin.i18nSubtitle')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-neutral-800 text-neutral-300">
            {t('admin.i18nOverrideCount', { count: stats.overridden })}
          </span>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-neutral-800 text-neutral-300">
            {t('admin.i18nBudget', { used: Math.ceil(bytes / 1024), limit: Math.ceil(limitBytes / 1024) })}
          </span>
        </div>
      </div>

      <p className="text-xs text-neutral-300 leading-relaxed">{t('admin.i18nBody')}</p>

      {loadError ? (
        <div className="p-3.5 rounded-lg bg-rose-950 border border-rose-800 text-xs text-rose-400 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{t('admin.i18nLoadFailed', { error: loadError })}</span>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="px-2.5 py-1 rounded bg-rose-900 text-rose-300 hover:bg-rose-800 font-medium transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            {t('common.retry')}
          </button>
        </div>
      ) : loading && !state ? (
        <div className="py-16 text-center text-xs text-neutral-500 flex flex-col items-center gap-2">
          <RefreshCw className="w-5 h-5 animate-spin text-neutral-500" />
          <span>{t('admin.loading')}</span>
        </div>
      ) : (
        <>
          {/* 内容侧欠账：界面文案之外，服务端内容还有多少没有英文 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg border border-neutral-800/80 bg-neutral-950 px-3 py-2">
              <div className="text-[11px] text-neutral-400">{t('admin.i18nStatKeys')}</div>
              <div className="font-mono font-semibold text-neutral-100">{stats.total}</div>
            </div>
            <div className="rounded-lg border border-neutral-800/80 bg-neutral-950 px-3 py-2">
              <div className="text-[11px] text-neutral-400">{t('admin.i18nStatOverridden')}</div>
              <div className="font-mono font-semibold text-emerald-300">{stats.overridden}</div>
            </div>
            <div className="rounded-lg border border-neutral-800/80 bg-neutral-950 px-3 py-2">
              <div className="text-[11px] text-neutral-400">{t('admin.i18nStatMods')}</div>
              <div className="font-mono font-semibold text-neutral-100">
                {state ? `${state.coverage.mods_missing_english_summary}/${state.coverage.mods_total}` : '—'}
              </div>
            </div>
            <div className="rounded-lg border border-neutral-800/80 bg-neutral-950 px-3 py-2">
              <div className="text-[11px] text-neutral-400">{t('admin.i18nStatTags')}</div>
              <div className="font-mono font-semibold text-neutral-100">
                {state ? `${state.coverage.tags_missing_english_name}/${state.coverage.tags_total}` : '—'}
              </div>
            </div>
          </div>
          <p className="text-[11px] text-neutral-400 leading-relaxed">{t('admin.i18nCoverageHint')}</p>

          {/* 搜索 / 命名空间 / 状态筛选 */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex-1 min-w-[14rem]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 w-3.5 h-3.5 -translate-y-1/2 text-neutral-500" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('admin.i18nSearchPlaceholder')}
                aria-label={t('admin.i18nSearchPlaceholder')}
                className="w-full rounded-lg border border-neutral-700 bg-neutral-950/40 pl-8 pr-3 py-2 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15"
              />
            </label>
            <select
              value={namespace}
              onChange={(event) => setNamespace(event.target.value)}
              aria-label={t('admin.i18nNamespaceAria')}
              className="rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-2 text-xs text-neutral-200"
            >
              <option value="">{t('admin.i18nNamespaceAll')}</option>
              {namespaces.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <div
              role="group"
              aria-label={t('admin.i18nFilterAria')}
              className="flex items-center rounded-lg border border-neutral-700 bg-neutral-800/70 p-0.5 text-[11px] font-medium"
            >
              <button
                type="button"
                aria-pressed={filter === 'all'}
                onClick={() => setFilter('all')}
                className={`rounded px-2 py-1 transition-colors ${
                  filter === 'all' ? 'bg-neutral-900 text-neutral-100 shadow-2xs' : 'text-neutral-400 hover:text-neutral-100'
                } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
              >
                {t('admin.i18nFilterAll')}
              </button>
              <button
                type="button"
                aria-pressed={filter === 'overridden'}
                onClick={() => setFilter('overridden')}
                className={`rounded px-2 py-1 transition-colors ${
                  filter === 'overridden' ? 'bg-neutral-900 text-neutral-100 shadow-2xs' : 'text-neutral-400 hover:text-neutral-100'
                } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
              >
                {t('admin.i18nFilterOverridden')}
              </button>
              <button
                type="button"
                aria-pressed={filter === 'problems'}
                onClick={() => setFilter('problems')}
                className={`rounded px-2 py-1 transition-colors ${
                  filter === 'problems' ? 'bg-neutral-900 text-neutral-100 shadow-2xs' : 'text-neutral-400 hover:text-neutral-100'
                } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
              >
                {t('admin.i18nFilterProblems')}
              </button>
            </div>
          </div>

          {/* 导出 / 导入：要交给翻译的是文件，不是账号 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-800/80 bg-neutral-950/70 px-3 py-2">
            <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-neutral-400">
              <Info className="mt-0.5 w-3.5 h-3.5 shrink-0 text-neutral-500" />
              <span>{t('admin.i18nExportHint')}</span>
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={exportFile}
                disabled={exporting}
                className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-[11px] font-semibold text-neutral-200 transition-colors hover:bg-neutral-950 disabled:opacity-40 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {exporting ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-neutral-400" />
                ) : (
                  <FileJson className="w-3.5 h-3.5 text-neutral-400" />
                )}
                {exporting ? t('admin.i18nExporting') : t('admin.i18nExport')}
              </button>
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={importing}
                className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-[11px] font-semibold text-neutral-200 transition-colors hover:bg-neutral-950 disabled:opacity-40 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                <FileUp className="w-3.5 h-3.5 text-neutral-400" />
                {t('admin.i18nImport')}
              </button>
              {/* 真正可点的是上面两个按钮；hidden 的 input 不进无障碍树，同一个文件连选两次也能触发。 */}
              <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null;
                  event.target.value = '';
                  void chooseFile(file);
                }}
              />
            </div>
          </div>

          {fileNotice ? (
            <div
              role="alert"
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] leading-relaxed ${
                fileNotice.kind === 'error'
                  ? 'border-rose-800 bg-rose-950 text-rose-400'
                  : 'border-sky-800 bg-sky-950 text-sky-300'
              }`}
            >
              <AlertCircle className="mt-0.5 w-3.5 h-3.5 shrink-0" />
              <span className="min-w-0 break-words">{fileNotice.text}</span>
            </div>
          ) : null}

          {pendingImport ? (
            <div role="alert" className="space-y-3 rounded-xl border border-amber-800 bg-amber-950/80 p-4 text-xs text-amber-200">
              <div className="flex items-start gap-2.5">
                <TriangleAlert className="mt-0.5 w-5 h-5 shrink-0 text-amber-400" />
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-bold text-amber-300">{t('admin.i18nImportTitle')}</h3>
                  <p className="leading-relaxed text-neutral-300">{t('admin.i18nImportBody')}</p>
                  <p className="break-all font-mono text-[11px] text-neutral-400">{pendingImport.filename}</p>
                </div>
              </div>

              <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 pl-7 text-[11px] sm:grid-cols-2">
                <div className="flex justify-between gap-2">
                  <dt className="text-neutral-400">{t('admin.i18nImportAdded')}</dt>
                  <dd className="font-mono font-medium text-neutral-100">{pendingImport.diff.added}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-neutral-400">{t('admin.i18nImportUpdated')}</dt>
                  <dd className="font-mono font-medium text-neutral-100">{pendingImport.diff.updated}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-neutral-400">{t('admin.i18nImportRemoved')}</dt>
                  <dd className="font-mono font-medium text-neutral-100">{pendingImport.diff.removed}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-neutral-400">{t('admin.i18nImportUnchanged')}</dt>
                  <dd className="font-mono font-medium text-neutral-400">{pendingImport.diff.unchanged}</dd>
                </div>
                {pendingImport.unknownKeys.length > 0 ? (
                  <div className="flex justify-between gap-2">
                    <dt className="text-neutral-400">{t('admin.i18nImportSkipped')}</dt>
                    <dd className="font-mono font-medium text-neutral-100">{pendingImport.unknownKeys.length}</dd>
                  </div>
                ) : null}
              </dl>

              <div className="flex flex-wrap gap-2.5 pl-7 pt-1">
                <button
                  type="button"
                  onClick={() => void confirmImport()}
                  disabled={importing}
                  className="flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white shadow-2xs transition-colors hover:bg-amber-500 disabled:opacity-40 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  {importing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  {importing ? t('admin.i18nImporting') : t('admin.i18nImportConfirm')}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingImport(null)}
                  disabled={importing}
                  className="rounded-lg border border-neutral-700 bg-neutral-900 px-4 py-2 font-medium text-neutral-200 transition-colors hover:bg-neutral-950 disabled:opacity-40 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : null}


          {visibleRows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-neutral-700 bg-neutral-950/60 px-4 py-10 text-center text-xs text-neutral-400">
              {t('admin.i18nEmpty')}
            </div>
          ) : (
            <ul className="space-y-2">
              {pageRows.map((row) => {
                const draftValues: OverrideValues = drafts[row.key] ?? serverOverrides[row.key] ?? {};
                const problems = rowProblems(row.baseline, draftValues);
                return (
                  <li key={row.key} className="rounded-lg border border-neutral-800/90 bg-neutral-900 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <code className="break-all font-mono text-[11px] text-neutral-200">{row.key}</code>
                      <div className="flex items-center gap-1.5">
                        {Object.keys(problems).length > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded bg-rose-950 px-1.5 py-0.5 text-[10px] font-medium text-rose-300 border border-rose-800">
                            <ShieldAlert className="w-3 h-3" />
                            {t('admin.i18nRowProblem')}
                          </span>
                        ) : null}
                        {row.overridden || Object.keys(draftValues).length > 0 ? (
                          <button
                            type="button"
                            onClick={() => resetRow(row.key)}
                            className="inline-flex items-center gap-1 rounded border border-neutral-800 px-1.5 py-0.5 text-[10px] font-medium text-neutral-300 hover:text-rose-400 hover:border-rose-800 hover:bg-rose-950/50 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                          >
                            <RotateCcw className="w-3 h-3" />
                            {t('admin.i18nUseBaseline')}
                          </button>
                        ) : (
                          <span className="text-[10px] text-neutral-500">{t('admin.i18nUsingBaseline')}</span>
                        )}
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {SUPPORTED_LANGS.map((code) => (
                        <OverrideField
                          key={code}
                          label={LANG_LABELS[code]}
                          baseline={row.baseline[code]}
                          value={draftValues[code] ?? ''}
                          problem={problems[code]}
                          onChange={(next) => setField(row.key, code, next)}
                        />
                      ))}
                      <OverrideField
                        label={t('admin.i18nAllLanguages')}
                        value={draftValues[OVERRIDE_ALL] ?? ''}
                        problem={allProblemOf(problems, draftValues[OVERRIDE_ALL])}
                        onChange={(next) => setField(row.key, OVERRIDE_ALL, next)}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {visibleRows.length > 0 ? (
            <Pagination
              label={t('admin.i18nPagerLabel')}
              total={visibleRows.length}
              page={currentPage}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          ) : null}

          {/* 保存栏：冲突处理与其他卡片一致，先让管理员重新加载 */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-800 pt-4">
            <div className="text-[11px] text-neutral-400 flex items-center gap-1.5">
              <Wand2 className="w-3.5 h-3.5 text-neutral-500" />
              {edits.length === 0 ? t('admin.i18nNoChanges') : t('admin.i18nPendingEdits', { count: edits.length })}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDrafts({})}
                disabled={saving || edits.length === 0}
                className="px-3 py-2 rounded-lg border border-neutral-800 text-neutral-300 hover:bg-neutral-950 disabled:opacity-40 text-xs font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {t('admin.i18nDiscard')}
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving || edits.length === 0}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                {saving ? t('admin.saving') : t('admin.i18nSave', { count: edits.length })}
              </button>
            </div>
          </div>
          {draftProblems.length > 0 ? (
            <p className="text-[11px] text-rose-400 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{t('admin.i18nPlaceholderHint')}</span>
            </p>
          ) : null}
        </>
      )}
    </section>
  );
};