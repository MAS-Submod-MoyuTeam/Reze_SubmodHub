import React from 'react';
import { Send, Upload } from 'lucide-react';
import { Pagination } from './Pagination';
import type { ModVersion, ScanReport } from '../types/submodhub';
import { useI18n } from '../i18n';

// A spritepack mod has exactly one downloadable package, so the author only
// manages the drafts that lead up to it. This panel owns that branch on its own
// so it can be rendered and asserted without the whole author workbench.
export interface SpritepackPanelProps {
  hasPublishedVersion: boolean;
  hasPendingReview: boolean;
  uploading: boolean;
  loading: boolean;
  error?: string;
  loaded: boolean;
  versions: ModVersion[];
  scanReports: Record<string, ScanReport | undefined>;
  submittingVersionId: string | null;
  total: number;
  page: number;
  pageSize: number;
  onUpload: () => void;
  onRetry: () => void;
  onDeleteVersion: (versionId: string) => void;
  onSubmitReview: (versionId: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

const isPublishedPackage = (version: ModVersion) => version.state === 'published' || version.state === 'unpublished';

export function SpritepackPanel({
  hasPublishedVersion, hasPendingReview, uploading, loading, error, loaded, versions, scanReports,
  submittingVersionId, total, page, pageSize, onUpload, onRetry, onDeleteVersion, onSubmitReview, onPageChange, onPageSizeChange,
}: SpritepackPanelProps) {
  const { t } = useI18n();
  const drafts = versions.filter((version) => !isPublishedPackage(version));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-xs font-bold text-neutral-100 uppercase">{t('spritepack.current')}</h3>
        <button
          type="button"
          disabled={uploading || hasPendingReview}
          onClick={onUpload}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-neutral-800 hover:bg-neutral-700 rounded disabled:opacity-40 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
        >
          <Upload className="w-3.5 h-3.5" />
          {hasPublishedVersion ? t('spritepack.uploadReplace') : t('spritepack.upload')}
        </button>
      </div>
      {hasPublishedVersion && <p className="text-xs text-neutral-300">{t('spritepack.hasPublished')}</p>}
      {loading && <p role="status" className="text-xs text-neutral-400">{t('spritepack.loading')}</p>}
      {error && <p role="alert" className="text-xs text-rose-400">{t('spritepack.loadFailed', { error })} <button onClick={onRetry} className="rounded px-1 py-0.5 transition-colors underline hover:bg-neutral-800 active:bg-neutral-700 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">{t('common.retry')}</button></p>}
      {loaded && !versions.length && <p className="text-xs text-neutral-400">{t('spritepack.empty')}</p>}
      {drafts.map((version) => {
        const report = version.scan_report_id ? scanReports[version.scan_report_id] : null;
        const blockers = report?.blockers || [];
        return (
          <div key={version.id} className="border border-neutral-800 rounded-md p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-neutral-100">{t('spritepack.pending', { state: version.state })}</span>
              {version.state !== 'ready_for_review' && <button onClick={() => onDeleteVersion(version.id)} className="rounded px-1 py-0.5 transition-colors text-rose-400 hover:bg-rose-950 active:bg-rose-900 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">{t('spritepack.deleteDraft')}</button>}
            </div>
            {report?.sprite_sets && (
              <div className="space-y-2">
                <div className="font-medium text-neutral-200">{t('spritepack.detected', { sets: report.sprite_sets.length, items: report.sprite_sets.reduce((count, set) => count + set.items.length, 0) })}</div>
                <div className="max-h-48 overflow-y-auto border border-neutral-800 rounded p-2 space-y-1">
                  {report.sprite_sets.map((set) => <div key={set.id}><span className="font-medium">{set.name}</span><span className="text-neutral-400"> · {set.items.map((item) => item.display_name).join(t('spritepack.joiner'))}</span></div>)}
                </div>
              </div>
            )}
            {blockers.length > 0 && <p className="text-rose-400">{t('spritepack.blockers', { list: blockers.join(t('spritepack.joiner')) })}</p>}
            {version.state === 'uploaded' && report && (
              <button disabled={blockers.length > 0 || submittingVersionId === version.id} onClick={() => onSubmitReview(version.id)} className="px-3 py-1.5 bg-emerald-600 text-white rounded transition-colors hover:bg-emerald-500 disabled:opacity-40 flex items-center gap-1.5 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">
                <Send className="w-3.5 h-3.5" />{t('spritepack.submitReview')}
              </button>
            )}
          </div>
        );
      })}
      {loaded && <Pagination label={t('spritepack.pagerLabel')} total={total} page={page} pageSize={pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />}
    </div>
  );
}
