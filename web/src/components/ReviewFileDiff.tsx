import React from 'react';
import type { ApiReviewFileChange, ApiReviewFileDiff } from '../../../ui/submission-api';
import { useI18n } from '../i18n';
import { formatBytes } from './formatBytes';

// How many changed files the summary lists before folding the rest into a count.
// A reviewer needs the shape of the change (did a script appear? did a binary
// move?) more than an exhaustive list, and the full tree below already holds
// every file of the new build.
const MAX_ROWS = 40;

type ChangeKind = 'added' | 'removed' | 'modified';

const ROW_STYLES: Record<ChangeKind, { tag: string; row: string }> = {
  added: { tag: 'bg-emerald-100 text-emerald-800', row: 'text-emerald-900' },
  removed: { tag: 'bg-rose-100 text-rose-800', row: 'text-rose-900' },
  modified: { tag: 'bg-amber-100 text-amber-800', row: 'text-amber-900' },
};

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
 */
export const ReviewFileDiffSummary: React.FC<{ diff?: ApiReviewFileDiff }> = ({ diff }) => {
  const { t } = useI18n();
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
  return (
    <div className="space-y-1.5 rounded border border-sky-200 bg-white p-2">
      <div className="text-[11px] text-neutral-500" data-diff-state={hasBaseline ? 'baseline' : 'first-release'}>
        {hasBaseline ? t('reviewer.diffBaseline', { version: baseline }) : t('reviewer.diffFirstRelease')}
      </div>
      {diff.baseline_report_missing && (
        <div className="text-[11px] font-semibold text-amber-800" data-diff-state="baseline-missing">
          {t('reviewer.diffBaselineMissing', { version: baseline })}
        </div>
      )}
      {hasBaseline && !diff.baseline_report_missing && rows.length === 0 && (
        <div className="text-[11px] text-emerald-700" data-diff-state="unchanged">
          {t('reviewer.diffNoChanges', { version: baseline })}
        </div>
      )}
      {rows.length > 0 && (
        <>
          <div className="text-[11px] text-neutral-700" data-diff-state="changed">
            {t('reviewer.diffCounts', { added: added.length, removed: removed.length, modified: modified.length })}
          </div>
          <ul className="max-h-40 overflow-auto border border-neutral-200 rounded divide-y divide-neutral-100">
            {shown.map(({ kind, file }) => (
              <li key={`${kind}:${file.target}`} className={`flex flex-wrap items-baseline gap-x-2 px-2 py-1 font-mono text-[10px] ${ROW_STYLES[kind].row}`}>
                <span className={`font-sans font-semibold px-1.5 py-0.5 rounded ${ROW_STYLES[kind].tag}`}>
                  {kind === 'added'
                    ? t('reviewer.diffTagAdded')
                    : kind === 'removed'
                      ? t('reviewer.diffTagRemoved')
                      : t('reviewer.diffTagModified')}
                </span>
                <span className="break-all">{file.target || file.source || '-'}</span>
                {kind === 'modified' ? (
                  <span className="text-neutral-500">
                    {t('reviewer.diffSizeChange', {
                      before: formatBytes(file.previous_size ?? -1, t('common.unknown')),
                      after: formatBytes(file.size, t('common.unknown')),
                    })}
                  </span>
                ) : (
                  <span className="text-neutral-500">{formatBytes(file.size, t('common.unknown'))}</span>
                )}
                {file.class && <span className="text-neutral-400">{file.class}</span>}
              </li>
            ))}
          </ul>
          {rows.length > shown.length && (
            <div className="text-[11px] text-neutral-500">{t('reviewer.diffMore', { count: rows.length - shown.length })}</div>
          )}
        </>
      )}
    </div>
  );
};
