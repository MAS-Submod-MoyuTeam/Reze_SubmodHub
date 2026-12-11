import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiBase } from '../apiBase';
import { useApp } from '../context/AppContext';
import { fetchAppRelease, type AppRelease, type AppReleaseAsset } from '../../../ui/app-release-api';
import { formatBytes } from './formatBytes';
import { AnimatePresence, m } from './Motion';
import { overlayVariants, panelVariants } from '../../../ui/motion-presets';
import {
  deliveryLabelKey,
  detectDevicePlatform,
  githubDownloadURL,
  listClientDownloads,
  pickSameReleaseAsset,
  platformLabel,
  resolveDownloadRoute,
  shortHash,
  type ClientDownloadOption,
  type DownloadPlatform,
} from './clientDownload';
import { useI18n, type TFunction } from '../i18n';
import { useBodyScrollLock } from './useBodyScrollLock';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  Laptop,
  Loader2,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react';

/** 超过该快照年龄，主 API 可能已经看不到新版本（与客户端自更新的判定一致）。 */
export const SNAPSHOT_STALE_SECONDS = 30 * 60;

/** 错误原文只用于排障提示，不该把整段 HTML 灌进弹窗。 */
const MAX_ERROR_DETAIL = 160;

function errorMessageFor(error: unknown, t: TFunction): string {
  const raw = (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR_DETAIL);
  if (raw.includes('app_release_unavailable')) return t('clientDownload.errorUnavailable');
  return t('clientDownload.errorGeneric', { detail: raw });
}

interface ClientDownloadPanelProps {
  status: 'loading' | 'ready' | 'error';
  release: AppRelease | null;
  errorMessage?: string;
  device: DownloadPlatform;
  onDownload: (asset: AppReleaseAsset) => void;
  onRetry: () => void;
}

const PlatformIcon: React.FC<{ platform: 'windows' | 'android' }> = ({ platform }) =>
  platform === 'android' ? (
    <Smartphone className="w-4 h-4 text-emerald-400" />
  ) : (
    <Laptop className="w-4 h-4 text-neutral-200" />
  );

const AssetCard: React.FC<{
  option: ClientDownloadOption;
  device: DownloadPlatform;
  onDownload: (asset: AppReleaseAsset) => void;
}> = ({ option, device, onDownload }) => {
  const { t } = useI18n();
  const { asset, platform } = option;
  // 展示与实际跳转必须用同一份判定，避免「写着本站下载、点下去是 GitHub」。
  const route = resolveDownloadRoute(asset);
  const hosted = route.source === 'cloudreve';
  const hash = shortHash(asset.sha256);

  return (
    <div className="border border-neutral-800 rounded-lg p-3 space-y-2.5 sm:p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PlatformIcon platform={platform} />
          <span className="text-sm font-semibold text-neutral-100">{platformLabel(platform) ?? t('clientDownload.platformOther')}</span>
          {platform === device && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">
              {t('clientDownload.currentDevice')}
            </span>
          )}
        </div>
        <span className="text-[11px] font-mono text-neutral-400 tabular-nums">{formatBytes(asset.size_bytes, t('common.unknown'))}</span>
      </div>

      <div className="font-mono text-[11px] text-neutral-300 truncate" title={asset.name}>
        {asset.name}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-400">
        <span className="flex items-center gap-1">
          <FileCheck2 className="w-3.5 h-3.5" />
          {t('clientDownload.source', { source: t(deliveryLabelKey(route.source)) })}
        </span>
        {hash && <span className="font-mono" title={asset.sha256}>SHA-256 {hash}</span>}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5 max-sm:[&>*]:flex-1 max-sm:[&>*]:justify-center max-sm:[&>*]:whitespace-nowrap max-sm:[&>*]:px-2">
        <button
          onClick={() => onDownload(asset)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 max-sm:min-h-10 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
        >
          <Download className="w-3.5 h-3.5" />
          {hosted ? t('clientDownload.downloadHosted') : t('clientDownload.downloadGithub')}
        </button>
        {hosted && (
          <a
            href={githubDownloadURL(asset)}
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 max-sm:min-h-10 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 hover:bg-neutral-950 rounded transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            <ExternalLink className="w-3.5 h-3.5 text-neutral-400" />
            {t('clientDownload.githubLink')}
          </a>
        )}
      </div>

      {route.needsFreshLink && (
        <p className="text-[11px] text-neutral-400">{t('clientDownload.freshLink')}</p>
      )}
    </div>
  );
};

/** 纯展示部分：不取数据、不读写浏览器状态，便于直接单测。 */
export const ClientDownloadPanel: React.FC<ClientDownloadPanelProps> = ({
  status,
  release,
  errorMessage,
  device,
  onDownload,
  onRetry,
}) => {
  const { t } = useI18n();
  const options = release ? listClientDownloads(release.assets, device) : [];
  const stale = Boolean(release && release.snapshot_age_seconds > SNAPSHOT_STALE_SECONDS);

  return (
    <div className="px-4 py-4 space-y-4 sm:px-5">
      {status === 'loading' && (
        <div className="flex items-center gap-2 text-xs text-neutral-400 py-6 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" />
          {t('clientDownload.loading')}
        </div>
      )}

      {status === 'error' && (
        <div className="space-y-3">
          <div className="p-3 rounded border border-rose-800 bg-rose-950 text-rose-300 text-xs space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-rose-400" />
              {t('clientDownload.unavailable')}
            </div>
            <p className="leading-relaxed">{errorMessage || t('clientDownload.retryHint')}</p>
          </div>
          <div className="flex items-center justify-end">
            <button
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 max-sm:min-h-10 text-xs font-medium text-neutral-100 bg-neutral-800 hover:bg-neutral-700 rounded active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {t('common.retry')}
            </button>
          </div>
        </div>
      )}

      {status === 'ready' && release && (
        <>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-neutral-400">
            <span className="font-semibold text-neutral-100">v{release.version}</span>
            {release.published_at && <span>{t('clientDownload.releasedAt', { date: new Date(release.published_at).toLocaleDateString() })}</span>}
            <span>·</span>
            <span>{t('clientDownload.routeHint')}</span>
          </div>

          {stale && (
            <div className="p-2.5 rounded border border-amber-800 bg-amber-950 text-amber-300 text-[11px] leading-relaxed">
              {t('clientDownload.stale', { minutes: Math.round(release.snapshot_age_seconds / 60) })}
            </div>
          )}

          {options.length === 0 ? (
            <div className="py-6 text-center text-xs text-neutral-400 space-y-2">
              <CheckCircle2 className="w-6 h-6 text-neutral-500 mx-auto" />
              {t('clientDownload.noAssets')}
            </div>
          ) : (
            <div className="space-y-2.5">
              {options.map((option) => (
                <AssetCard key={option.asset.name} option={option} device={device} onDownload={onDownload} />
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-neutral-800 text-[11px] text-neutral-400">
            <span>{t('clientDownload.verifyHint')}</span>
            <div className="flex items-center gap-3">
              {release.checksum_url && (
                <a
                  href={release.checksum_url}
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-neutral-100 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  <FileCheck2 className="w-3.5 h-3.5" />
                  SHA256SUMS.txt
                </a>
              )}
              {release.release_url && (
                <a
                  href={release.release_url}
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-neutral-100 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {t('clientDownload.goToReleases')}
                </a>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

interface ClientDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ClientDownloadModal: React.FC<ClientDownloadModalProps> = ({ isOpen, onClose }) => {
  const { showToast } = useApp();
  const { t } = useI18n();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [release, setRelease] = useState<AppRelease | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [attempt, setAttempt] = useState(0);

  // 弹窗自己的内容区可滚，背后那层不该跟着动（Android 的滚动链）。
  useBodyScrollLock(isOpen);

  const device = useMemo(() => detectDevicePlatform(navigator.userAgent || ''), []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setStatus('loading');
    setErrorMessage('');
    fetchAppRelease(apiBase())
      .then((next) => {
        if (!active) return;
        setRelease(next);
        setStatus('ready');
      })
      .catch((error) => {
        if (!active) return;
        setRelease(null);
        setErrorMessage(errorMessageFor(error, t));
        setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [isOpen, attempt, t]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const expectedTag = release?.tag_name ?? '';
  const handleDownload = useCallback(
    async (asset: AppReleaseAsset) => {
      let route = resolveDownloadRoute(asset);

      // 节点直链只有几分钟有效期：过了就别再交付这份描述。
      // 重取只允许替换同一个 release 的直链，tag 变了就整份作废——否则会出现
      // 「说明写着 A 版本、装上的是 B 版本」，这条与客户端自更新的契约一致。
      if (route.needsFreshLink) {
        try {
          const fresh = await fetchAppRelease(apiBase());
          const next = pickSameReleaseAsset(fresh, expectedTag, asset.name);
          if (next) {
            setRelease(fresh);
            route = resolveDownloadRoute(next);
          }
        } catch {
          // 取不到新描述就按已算好的 GitHub 回落走，过期直链不会再被使用。
        }
      }

      if (!route.href) {
        showToast('error', t('clientDownload.noRoute'));
        return;
      }
      const link = document.createElement('a');
      link.href = route.href;
      link.rel = 'noopener';
      document.body.append(link);
      link.click();
      link.remove();
    },
    [expectedTag, showToast, t],
  );

  const title = release ? t('clientDownload.titleVersion', { version: release.version }) : t('clientDownload.title');

  return (
    <AnimatePresence>
      {isOpen && (
        <m.div
          variants={overlayVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/40 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="client-download-title"
        >
          <m.div
            variants={panelVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            className="bg-neutral-900 rounded-lg border border-neutral-800 shadow-xl max-w-lg w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden"
          >
        <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Download className="w-4 h-4 text-emerald-400 shrink-0" />
            <h3 id="client-download-title" className="text-sm font-semibold text-neutral-100 truncate">
              {title}
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label={t('clientDownload.close')}
            className="text-neutral-500 hover:text-neutral-300 -mr-1 p-2 rounded shrink-0 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
          <ClientDownloadPanel
            status={status}
            release={release}
            errorMessage={errorMessage}
            device={device}
            onDownload={handleDownload}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
};
