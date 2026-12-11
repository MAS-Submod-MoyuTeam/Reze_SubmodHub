import React, { useEffect, useRef, useState } from 'react';
import type { ApiReviewDiffHunk, ApiReviewFileChange, ApiReviewFileContentDiff, ApiReviewFileDiff } from '../../../ui/submission-api';
import { fetchReviewFileDiff } from '../../../ui/submission-api';
import { apiBase } from '../apiBase';
import { useI18n } from '../i18n';
import { formatBytes } from './formatBytes';

// How many changed files the summary lists before folding the rest into a count.
// A reviewer needs the shape of the change (did a script appear? did a binary
// move?) more than an exhaustive list, and the full tree below already holds
// every file of the new build.
const MAX_ROWS = 40;

// A diff longer than this opens folded. Review screens cannot scroll through a
// whole rewritten script, and the folded summary still says how much moved —
// so the reviewer decides whether to open it instead of the page deciding for
// them by dumping everything.
const FOLD_ROWS = 40;

type ChangeKind = 'added' | 'removed' | 'modified';

const ROW_STYLES: Record<ChangeKind, { tag: string; row: string }> = {
  added: { tag: 'bg-emerald-900 text-emerald-300', row: 'text-emerald-300' },
  removed: { tag: 'bg-rose-900 text-rose-300', row: 'text-rose-300' },
  modified: { tag: 'bg-amber-900 text-amber-300', row: 'text-amber-300' },
};

// The three line kinds, coloured the way every diff viewer colours them: a
// reviewer reads the gutter and the tint together, not a label per line.
const LINE_STYLES: Record<string, string> = {
  added: 'bg-emerald-950 text-emerald-200',
  removed: 'bg-rose-950 text-rose-200',
  context: 'text-neutral-200',
};

const LINE_MARK: Record<string, string> = { added: '+', removed: '-', context: '\u00a0' };

type DiffEntry =
  | { state: 'loading' }
  | { state: 'error'; error: string }
  | { state: 'ready'; diff: ApiReviewFileContentDiff };

/**
 * What one build changes compared with the mod's previous build.
 *
 * The server owns the comparison, because only it knows which version is
 * published and which reports still exist. This component therefore renders four
 * distinct states instead of pretending "no rows" means "nothing changed":
 *
 * - no diff at all: the report was never compared, so say nothing;
 * - `baseline_version_id` absent: first release, there is no previous build;
 * - `baseline_report_missing`: the previous build exists but its report was
 *   retired, so the difference is unknown rather than empty;
 * - rows: the added / removed / modified install targets.
 *
 * Every row opens that file's line diff — added, modified and removed alike,
 * because a dropped script is often the change that matters most. It is fetched
 * on demand: a submission can carry hundreds of files, and the ones nobody opens
 * should cost nothing.
 */
export const ReviewFileDiffSummary: React.FC<{ diff?: ApiReviewFileDiff; submissionId?: string; platform?: string }> = ({
  diff,
  submissionId,
  platform,
}) => {
  const { t } = useI18n();
  const base = apiBase();
  const [openTarget, setOpenTarget] = useState('');
  const [entries, setEntries] = useState<Record<string, DiffEntry>>({});
  // A ref, not the state, decides whether a request is already out: two quick
  // clicks on the same row would otherwise both read the stale map and fetch.
  const requested = useRef<Set<string>>(new Set());
  // The scope effect below reads the open row without re-running on every click,
  // so the current value is mirrored here.
  const openTargetRef = useRef('');
  openTargetRef.current = openTarget;

  const loadFile = (target: string) => {
    requested.current.add(target);
    setEntries((current) => ({ ...current, [target]: { state: 'loading' } }));
    fetchReviewFileDiff(base, submissionId ?? '', target, platform)
      .then((result) => setEntries((current) => ({ ...current, [target]: { state: 'ready', diff: result } })))
      .catch((error: unknown) => {
        // A failed fetch is not "no change": keep the row expandable so a retry
        // is possible, and say what went wrong.
        requested.current.delete(target);
        setEntries((current) => ({
          ...current,
          [target]: { state: 'error', error: error instanceof Error ? error.message : String(error) },
        }));
      });
  };
  const loadFileRef = useRef(loadFile);
  loadFileRef.current = loadFile;

  // A cached diff belongs to one build. Switching submission or platform makes it
  // the wrong answer to the question on screen, so the cache starts over — a
  // reviewer must never read platform A's lines under platform B's tab. A row the
  // reviewer had open re-opens against the new build: switching tabs was not a
  // request to stop reading that file.
  const scope = `${submissionId ?? ''}|${platform ?? ''}`;
  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    requested.current = new Set();
    setEntries({});
    const stillOpen = openTargetRef.current;
    if (stillOpen) loadFileRef.current(stillOpen);
  }, [scope]);

  if (!diff) return null;
  const added = diff.added ?? [];
  const removed = diff.removed ?? [];
  const modified = diff.modified ?? [];
  const rows: Array<{ kind: ChangeKind; file: ApiReviewFileChange }> = [
    ...added.map((file) => ({ kind: 'added' as ChangeKind, file })),
    ...removed.map((file) => ({ kind: 'removed' as ChangeKind, file })),
    ...modified.map((file) => ({ kind: 'modified' as ChangeKind, file })),
  ];
  const shown = rows.slice(0, MAX_ROWS);
  const baseline = diff.baseline_version || diff.baseline_version_id || '';
  const hasBaseline = Boolean(diff.baseline_version_id);

  const toggleFile = (file: ApiReviewFileChange) => {
    const target = file.target;
    if (!target || !submissionId) return;
    if (openTarget === target) {
      setOpenTarget('');
      return;
    }
    setOpenTarget(target);
    if (requested.current.has(target)) return;
    loadFile(target);
  };

  return (
    <div className="space-y-1.5 rounded border border-sky-800 bg-neutral-900 p-2">
      <div className="text-[11px] text-neutral-400" data-diff-state={hasBaseline ? 'baseline' : 'first-release'}>
        {hasBaseline ? t('reviewer.diffBaseline', { version: baseline }) : t('reviewer.diffFirstRelease')}
      </div>
      {diff.baseline_report_missing && (
        <div className="text-[11px] font-semibold text-amber-300" data-diff-state="baseline-missing">
          {t('reviewer.diffBaselineMissing', { version: baseline })}
        </div>
      )}
      {hasBaseline && !diff.baseline_report_missing && rows.length === 0 && (
        <div className="text-[11px] text-emerald-400" data-diff-state="unchanged">
          {t('reviewer.diffNoChanges', { version: baseline })}
        </div>
      )}
      {rows.length > 0 && (
        <>
          <div className="text-[11px] text-neutral-200" data-diff-state="changed">
            {t('reviewer.diffCounts', { added: added.length, removed: removed.length, modified: modified.length })}
          </div>
          <ul className="max-h-40 overflow-auto border border-neutral-800 rounded divide-y divide-neutral-800">
            {shown.map(({ kind, file }) => {
              const expandable = Boolean(submissionId) && Boolean(file.target);
              const open = expandable && openTarget === file.target;
              const entry = entries[file.target];
              return (
                <li key={`${kind}:${file.target}`} className="py-1">
                  <div
                    className={`flex flex-wrap items-baseline gap-x-2 px-2 font-mono text-[10px] ${ROW_STYLES[kind].row} ${open ? 'bg-sky-950/60' : ''}`}
                  >
                    <span className={`font-sans font-semibold px-1.5 py-0.5 rounded ${ROW_STYLES[kind].tag}`}>
                      {kind === 'added'
                        ? t('reviewer.diffTagAdded')
                        : kind === 'removed'
                          ? t('reviewer.diffTagRemoved')
                          : t('reviewer.diffTagModified')}
                    </span>
                    <span className="break-all">{file.target || file.source || '-'}</span>
                    {kind === 'modified' ? (
                      <span className="text-neutral-400">
                        {t('reviewer.diffSizeChange', {
                          before: formatBytes(file.previous_size ?? -1, t('common.unknown')),
                          after: formatBytes(file.size, t('common.unknown')),
                        })}
                      </span>
                    ) : (
                      <span className="text-neutral-400">{formatBytes(file.size, t('common.unknown'))}</span>
                    )}
                    {file.class && <span className="text-neutral-500">{file.class}</span>}
                    {expandable && (
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => toggleFile(file)}
                        className="ml-auto shrink-0 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium text-sky-300 underline decoration-dotted transition-colors hover:bg-sky-900 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                      >
                        {open ? t('reviewer.fileDiffHide') : t('reviewer.fileDiffShow')}
                      </button>
                    )}
                  </div>
                  {open && entry && (
                    <div className="px-2 pb-1 pt-1">
                      {entry.state === 'loading' && (
                        <p role="status" className="text-[10px] text-neutral-400">
                          {t('reviewer.fileDiffLoading')}
                        </p>
                      )}
                      {entry.state === 'error' && (
                        <p role="alert" className="text-[10px] text-rose-400">
                          {t('reviewer.fileDiffFailed', { error: entry.error })}{' '}
                          <button
                            type="button"
                            onClick={() => toggleFile(file)}
                            className="rounded px-1 underline transition-colors hover:bg-neutral-800 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                          >
                            {t('common.retry')}
                          </button>
                        </p>
                      )}
                      {entry.state === 'ready' && <ReviewFileDiffBody diff={entry.diff} />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {rows.length > shown.length && (
            <div className="text-[11px] text-neutral-400">{t('reviewer.diffMore', { count: rows.length - shown.length })}</div>
          )}
        </>
      )}
    </div>
  );
};

/**
 * One file's line diff, in the shape a reviewer reads on GitHub.
 *
 * A large diff opens folded, and the summary keeps the real counts: folding must
 * hide the body, never the fact that 300 lines moved.
 */
const ReviewFileDiffBody: React.FC<{ diff: ApiReviewFileContentDiff }> = ({ diff }) => {
  const { t } = useI18n();
  const hunks = diff.hunks ?? [];
  const totalRows = hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0);

  if (diff.status !== 'text') {
    const message =
      diff.status === 'identical'
        ? t('reviewer.fileDiffEmpty')
        : diff.status === 'binary'
          ? t('reviewer.fileDiffBinary')
          : diff.status === 'too_large'
            ? t('reviewer.fileDiffTooLarge')
            : t('reviewer.fileDiffUnavailable');
    return (
      <p className="text-[10px] text-neutral-400" data-diff-status={diff.status}>
        {message}
      </p>
    );
  }
  if (hunks.length === 0) {
    return (
      <p className="text-[10px] text-neutral-400" data-diff-status="identical">
        {t('reviewer.fileDiffEmpty')}
      </p>
    );
  }

  const bulky = totalRows > FOLD_ROWS || Boolean(diff.truncated) || Boolean(diff.whole_file);
  return (
    <details className="group rounded border border-neutral-800" open={!bulky}>
      <summary className="flex cursor-pointer select-none flex-wrap items-center gap-x-2 px-2 py-1 text-[10px] text-neutral-300 list-none hover:bg-neutral-950 [&::-webkit-details-marker]:hidden active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">
        <span className="font-semibold text-neutral-100">{t('reviewer.fileDiffCounts', { added: diff.added, removed: diff.removed })}</span>
        <span>{t('reviewer.fileDiffHunks', { count: hunks.length })}</span>
        <span className="ml-auto text-neutral-400">
          <span className="group-open:hidden">{t('common.expand')}</span>
          <span className="hidden group-open:inline">{t('common.collapse')}</span>
        </span>
      </summary>
      <div className="overflow-x-auto border-t border-neutral-800">
        {diff.whole_file && (
          <p className="bg-amber-950 px-2 py-1 text-[10px] text-amber-300">{t('reviewer.fileDiffWholeFile')}</p>
        )}
        {hunks.map((hunk) => (
          <ReviewFileDiffHunk key={hunk.header} hunk={hunk} />
        ))}
        {diff.truncated && (
          <p className="bg-amber-950 px-2 py-1 text-[10px] text-amber-300">{t('reviewer.fileDiffTruncated')}</p>
        )}
      </div>
    </details>
  );
};

const ReviewFileDiffHunk: React.FC<{ hunk: ApiReviewDiffHunk }> = ({ hunk }) => (
  <div>
    <div className="bg-sky-950 px-2 py-0.5 font-mono text-[10px] text-sky-300">{hunk.header}</div>
    {hunk.rows.map((row, index) => (
      <div key={`${hunk.header}:${index}`} className={`flex font-mono text-[10px] leading-[1.45] ${LINE_STYLES[row.kind] ?? ''}`}>
        <span className="w-9 shrink-0 select-none px-1 text-right tabular-nums text-neutral-500">{row.old_line ?? ''}</span>
        <span className="w-9 shrink-0 select-none px-1 text-right tabular-nums text-neutral-500">{row.new_line ?? ''}</span>
        <span className="w-3 shrink-0 select-none text-center text-neutral-400">{LINE_MARK[row.kind] ?? ' '}</span>
        <span className="whitespace-pre px-1">{row.text || '\u00a0'}</span>
      </div>
    ))}
  </div>
);