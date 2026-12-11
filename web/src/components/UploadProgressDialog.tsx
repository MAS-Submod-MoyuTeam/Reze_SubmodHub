import React from 'react';
import { Upload } from 'lucide-react';
import { AnimatePresence, m } from './Motion';
import { overlayVariants, panelVariants } from '../../../ui/motion-presets';
import { useI18n } from '../i18n';
import { formatBytes } from './formatBytes';
import type { ArchiveUploadPhase } from '../../../ui/archive-upload';

/**
 * What the author sees while a ZIP is on its way.
 *
 * The dialog is a pure view over server-confirmed numbers: the byte count is
 * what the server stored, the percentage is derived from it, and the speed/eta
 * are measured over the last few seconds. A failed transfer keeps the staged
 * bytes on the server, so the recovery action is "continue", not "start over" —
 * and cancelling says so explicitly, because that one does throw the bytes away.
 */
export interface UploadProgressView {
  phase: ArchiveUploadPhase;
  uploaded: number;
  total: number;
  percent: number;
  bytesPerSecond: number;
  etaMs: number | null;
  resuming: boolean;
  resumePercent: number;
  filename: string;
  /** Server error code of a failed attempt; empty while the transfer runs. */
  error: string;
  /** The server's own explanation for that code, when it sent one. */
  detail: string;
}

interface Props {
  view: UploadProgressView | null;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

const NETWORK_CODES = new Set(['upload_interrupted', 'upload_unreachable']);

/**
 * The bar advances by the bytes actually sent, so the number has to be able to
 * say "46.3" — rounding it to whole percent throws away exactly the precision
 * this dialog exists to show. Whole values keep their old look.
 */
function percentText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export const UploadProgressDialog: React.FC<Props> = ({ view, onCancel, onRetry, onDismiss }) => {
  const { t } = useI18n();

  const etaLabel = !view || view.error || view.phase !== 'uploading'
    ? ''
    : view.etaMs === null
      ? t('author.uploadEtaUnknown')
      : view.etaMs < 60000
        ? t('author.uploadEtaSeconds', { seconds: Math.max(1, Math.round(view.etaMs / 1000)) })
        : t('author.uploadEtaMinutes', { minutes: Math.floor(view.etaMs / 60000), seconds: Math.round((view.etaMs % 60000) / 1000) });
  const failureText = view?.error
    ? (NETWORK_CODES.has(view.error)
      ? t('author.uploadFailedNetwork')
      : view.detail
        ? t('author.uploadFailedDetail', { code: view.error, detail: view.detail })
        : t('author.uploadFailed', { error: view.error }))
    : '';
  // "Continue upload" only helps when the bytes were the problem. A rejected
  // archive is the author's file, so retrying the same bytes just burns time —
  // that failure needs an explanation and a fresh package, not a retry button.
  const retryable = Boolean(view?.error) && (NETWORK_CODES.has(view!.error) || /^http_5\d\d$/.test(view!.error));

  const speedLabel = view && view.bytesPerSecond > 0
    ? t('author.uploadSpeed', { speed: formatBytes(view.bytesPerSecond) })
    : t('author.uploadSpeedUnknown');

  return (
    <AnimatePresence>
      {view && (
        <m.div
          variants={overlayVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
        >
          <m.div
            variants={panelVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            role="dialog"
            aria-modal="true"
            aria-label={t('author.uploadingScan')}
            className="bg-neutral-900 rounded-lg p-6 max-w-sm w-full space-y-4 text-center shadow-xl"
          >
            <Upload className="w-8 h-8 text-emerald-400 mx-auto animate-bounce" />
            <div>
              <h3 className="text-sm font-semibold text-neutral-100">{t('author.uploadingScan')}</h3>
              <p
                aria-live="polite"
                className={`text-xs mt-1 break-words ${view.error ? 'text-rose-400' : 'text-neutral-400'}`}
              >
                {view.error
                  ? failureText
                  : view.phase === 'verifying'
                    ? t('author.uploadVerifying')
                    : view.phase === 'preparing'
                      ? t('author.uploadPreparing')
                      : t('author.uploadProgressLine', { uploaded: formatBytes(view.uploaded), total: formatBytes(view.total) })}
              </p>
              {view.filename && (
                <p className="text-[11px] font-mono text-neutral-500 mt-1 truncate">{view.filename}</p>
              )}
              {view.phase === 'verifying' && !view.error && (
                <p className="text-[11px] text-neutral-500 mt-1">{t('author.uploadingScanHint')}</p>
              )}
            </div>
            <div
              role="progressbar"
              aria-label={t('author.uploadingScan')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={view.error ? undefined : view.percent}
              className="w-full bg-neutral-800 rounded-full h-2 overflow-hidden"
            >
              <div
                className={`h-full transition-all duration-300 ${view.error ? 'bg-amber-500' : view.phase === 'verifying' ? 'bg-emerald-600 animate-pulse' : 'bg-emerald-600'}`}
                style={{ width: `${view.percent}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-neutral-400 tabular-nums">
              <span className="font-semibold text-neutral-100 tabular-nums">{percentText(view.percent)}%</span>
              {view.phase === 'uploading' && !view.error && (
                <>
                  <span>{speedLabel}</span>
                  <span>{etaLabel}</span>
                </>
              )}
            </div>
            {view.resuming && view.resumePercent > 0 && !view.error && (
              <p className="text-[11px] text-emerald-400">
                {t('author.uploadResumed', { percent: percentText(view.resumePercent) })}
              </p>
            )}
            {view.error && !retryable && (
              <p className="text-[11px] text-neutral-400">{t('author.uploadNotRetryable')}</p>
            )}
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                onClick={view.error ? onDismiss : onCancel}
                className="min-h-8 rounded px-3 text-xs font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {view.error ? t('author.close') : t('author.uploadCancel')}
              </button>
              {view.error && retryable && (
                <button
                  onClick={onRetry}
                  className="min-h-8 rounded px-3 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  {t('author.uploadRetry')}
                </button>
              )}
            </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
};
