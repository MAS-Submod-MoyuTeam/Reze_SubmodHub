import React, { useEffect, useRef, useState } from 'react';
import {
  PackageCheck,
  FileQuestion,
  RefreshCw,
  Trash2,
  ShieldCheck,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FolderOpen,
  Info,
  Gift,
  ImageIcon,
  Search,
  Filter,
  ChevronDown,
  X,
  AlertCircle,
} from 'lucide-react';
import { InstalledItem } from '../types/client';
import { Spritepack } from '../wails';
import { LoadingStatus, isActionBlocked } from '../installedLoading';

import { m } from './Motion';
import { overlayVariants } from '../../../../ui/motion-presets';
import { useI18n } from '../i18n';
import { darkSegmentClass } from './segmentStyles';

/**
 * 精灵包缩略图。
 *
 * 图不在列表响应里：`preview_url` 指向客户端本地资源通道
 * （`/__spritethumb__/<name>.png`，Go 侧现做降采样），由 <img> 自己取。
 * 之前的实现把整张 PNG 内联成 base64 随扫描结果回传，几十个精灵包就是几十 MB
 * 的 JSON，Android 端在 WailsJSBridge 的字符串转义里直接 OOM。
 *
 * 取不到图（权限丢失、文件被删、非 PNG）时退回占位图，不渲染破图。
 */
function SpritepackThumb({ item, fallbackLabel }: { item: Spritepack; fallbackLabel: string }) {
  const [failed, setFailed] = useState(false);
  const origin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
  let src = '';
  if (item.preview_url && !failed) {
    try {
      src = origin ? new URL(item.preview_url, origin).href : item.preview_url;
    } catch {
      src = '';
    }
  }
  if (!src) {
    return (
      <div className="flex flex-col items-center justify-center gap-1 text-neutral-600">
        <ImageIcon className="w-6 h-6" />
        <span className="text-[10px]">{fallbackLabel}</span>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={item.name}
      className="w-full h-full object-contain drop-shadow-xs transition-transform duration-200 group-hover:scale-105"
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

interface InstalledViewProps {
  installedMods: InstalledItem[];
  spritepacks: Spritepack[];
  hasValidInstance: boolean;
  modsStatus: LoadingStatus;
  modsError: string | null;
  isModsInitialLoading: boolean;
  isModsRefreshing: boolean;
  spritepacksStatus: LoadingStatus;
  spritepacksError: string | null;
  isSpritepacksInitialLoading: boolean;
  isSpritepacksRefreshing: boolean;
  initialSubTab?: 'managed' | 'unmanaged' | 'spritepacks';
  onRefreshInstalled: () => void;
  onRefreshSpritepacks: () => void;
  onCreateSpriteGift: (file: string) => Promise<string>;
  onDeleteSpritepack: (file: string) => Promise<void>;
  /** 规划更新只传标识：真实 ModSummary 由 App 从目录里解析，避免临时拼装假字段。 */
  onStartUpdatePlan: (modId: string, title: string) => void;
  onStartUninstallPlan: (installedItem: InstalledItem) => void;
  onStartRepairPlan: (installedItem: InstalledItem) => void;
  onOpenAdoptModal: (unmanagedItem: InstalledItem) => void;
  onInspectFiles: (item: InstalledItem) => void;
  onOpenDetail?: (modId: string, title: string) => void;
  onCheckAllUpdates: () => void;
  onVerifyIntegrity: () => void;
  isVerifying: boolean;
}

/**
 * 已安装目录的展示名：优先标题，其次商店 ID，最后内部安装 ID。
 * 同一目录可能被多个安装占用（层叠覆盖），去重后按后端顺序展示。
 */
function managedOwnerLabels(item: InstalledItem): string {
  const labels = (item.managed_owners || []).map((owner) => owner.title || owner.mod_id || owner.installation_id);
  return Array.from(new Set(labels.filter((label) => !!label))).join('、');
}

export const InstalledView: React.FC<InstalledViewProps> = ({
  installedMods,
  spritepacks,
  hasValidInstance,
  modsStatus,
  modsError,
  isModsInitialLoading,
  isModsRefreshing,
  spritepacksStatus,
  spritepacksError,
  isSpritepacksInitialLoading,
  isSpritepacksRefreshing,
  onRefreshInstalled,
  onRefreshSpritepacks,
  onCreateSpriteGift,
  onDeleteSpritepack,
  onStartUpdatePlan,
  onStartUninstallPlan,
  onStartRepairPlan,
  onOpenAdoptModal,
  onInspectFiles,
  onOpenDetail,
  onCheckAllUpdates,
  onVerifyIntegrity,
  isVerifying,
  initialSubTab = 'managed',
}) => {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'managed' | 'unmanaged' | 'spritepacks'>(initialSubTab);
  const [deletingFile, setDeletingFile] = useState<string | null>(null);
  const [spritepackToDelete, setSpritepackToDelete] = useState<Spritepack | null>(null);
  const [deleteSpritepackError, setDeleteSpritepackError] = useState<string | null>(null);
  const deleteDialogRef = useRef<HTMLElement | null>(null);
  const deleteCancelRef = useRef<HTMLButtonElement | null>(null);
  const [creatingGiftFile, setCreatingGiftFile] = useState<string | null>(null);
  const [giftMessages, setGiftMessages] = useState<Record<string, string>>({});
  const [spriteSearch, setSpriteSearch] = useState('');
  const [spriteGroup, setSpriteGroup] = useState('');

  const safeSpritepacks = spritepacks || [];
  const uncategorizedGroup = t('installedView.uncategorizedGroup');
  const spriteGroups = [...new Set(safeSpritepacks.map((item) => item.group?.trim() || uncategorizedGroup))].sort((a, b) =>
    a.localeCompare(b, 'zh')
  );
  const selectedGroup = spriteGroups.includes(spriteGroup) ? spriteGroup : '';
  const spriteQuery = spriteSearch.trim().toLocaleLowerCase();
  const visibleSpritepacks = safeSpritepacks.filter((item) => {
    const group = item.group?.trim() || uncategorizedGroup;
    return (
      (!selectedGroup || group === selectedGroup) &&
      (!spriteQuery ||
        [item.name, item.author, item.file].some((value) =>
          value.toLocaleLowerCase().includes(spriteQuery)
        ))
    );
  });

  const createGift = async (file: string) => {
    setCreatingGiftFile(file);
    try {
      const message = await onCreateSpriteGift(file);
      setGiftMessages((previous) => ({ ...previous, [file]: message }));
    } finally { setCreatingGiftFile(null); }
  };

  const confirmDeleteSpritepack = async () => {
    if (!spritepackToDelete || deletingFile) return;
    const item = spritepackToDelete;
    setDeletingFile(item.file);
    setDeleteSpritepackError(null);
    try {
      await onDeleteSpritepack(item.file);
      setSpritepackToDelete(null);
    } catch (error) {
      // 删除失败时留着对话框并把原因写在这里：失败提示原本是应用底部的 toast，
      // 而对话框的层级比它高，用户只会看到按钮从「删除中…」变回「确认删除」。
      setDeleteSpritepackError(t('installedView.deleteFailed', { error: String(error) }));
    } finally {
      setDeletingFile(null);
    }
  };

  const closeDeleteSpritepack = () => {
    if (deletingFile) return;
    setSpritepackToDelete(null);
    setDeleteSpritepackError(null);
  };

  // Esc 关闭：自绘对话框必须能用键盘退出，这是 window.confirm 原本自带的能力。
  useEffect(() => {
    if (!spritepackToDelete) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (deletingFile) return;
      setSpritepackToDelete(null);
      setDeleteSpritepackError(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [spritepackToDelete, deletingFile]);

  // 打开时把焦点交给「取消」，Tab 不会跑到后面的列表上。
  useEffect(() => {
    if (!spritepackToDelete) return;
    deleteCancelRef.current?.focus?.();
  }, [spritepackToDelete]);

  const managedMods = installedMods.filter((m) => m.is_managed);
  const unmanagedMods = installedMods.filter((m) => !m.is_managed);

  const formatBytes = (bytes: number) => {
    if (bytes >= 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${(bytes / 1024).toFixed(0)} KB`;
  };

  const isCurrentTabInitialLoading = subTab === 'spritepacks' ? isSpritepacksInitialLoading : isModsInitialLoading;
  const isCurrentTabRefreshing = subTab === 'spritepacks' ? isSpritepacksRefreshing : isModsRefreshing;
  const currentTabError = subTab === 'spritepacks' ? spritepacksError : modsError;
  const currentTabStatus = subTab === 'spritepacks' ? spritepacksStatus : modsStatus;

  const isSpritepacksActionBlocked = isActionBlocked(
    spritepacksStatus,
    hasValidInstance,
    isSpritepacksInitialLoading,
    isSpritepacksRefreshing
  );

  const isModsActionBlocked = isActionBlocked(
    modsStatus,
    hasValidInstance,
    isModsInitialLoading,
    isModsRefreshing
  );

  const renderBadgeCount = (type: 'managed' | 'unmanaged' | 'spritepacks') => {
    if (!hasValidInstance) return '-';
    if (type === 'spritepacks') {
      if (spritepacksStatus === 'idle' || isSpritepacksInitialLoading) return '…';
      return spritepacks.length;
    }
    if (modsStatus === 'idle' || isModsInitialLoading) return '…';
    return type === 'managed' ? managedMods.length : unmanagedMods.length;
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-neutral-950">
      {/* Top Header & Sub-Tabs */}
      <div className="p-3 sm:p-4 border-b border-neutral-800 bg-neutral-900/50 flex flex-col md:flex-row md:items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 max-w-full overflow-hidden">
          {/* Segmented Tab Controls */}
          <div className="flex items-center gap-1 p-1 bg-neutral-900 border border-neutral-800 rounded-lg text-xs overflow-x-auto max-w-full no-scrollbar" role="tablist">
            <button
              role="tab"
              aria-selected={subTab === 'managed'}
              onClick={() => setSubTab('managed')}
              className={`${darkSegmentClass(subTab === 'managed', 'px-3 py-1 font-medium rounded-md flex items-center gap-1.5 shrink-0 cursor-pointer')} active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
            >
              <PackageCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>{t('installedView.tabManaged', { count: renderBadgeCount('managed') })}</span>
            </button>
            <button
              role="tab"
              aria-selected={subTab === 'unmanaged'}
              onClick={() => setSubTab('unmanaged')}
              className={`${darkSegmentClass(subTab === 'unmanaged', 'px-3 py-1 font-medium rounded-md flex items-center gap-1.5 shrink-0 cursor-pointer')} active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
            >
              <FileQuestion className="w-3.5 h-3.5 text-amber-400" />
              <span>{t('installedView.tabUnmanaged', { count: renderBadgeCount('unmanaged') })}</span>
            </button>
            <button
              role="tab"
              aria-selected={subTab === 'spritepacks'}
              onClick={() => setSubTab('spritepacks')}
              className={`${darkSegmentClass(subTab === 'spritepacks', 'px-3 py-1 font-medium rounded-md flex items-center gap-1.5 shrink-0 cursor-pointer')} active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
            >
              <ImageIcon className="w-3.5 h-3.5 text-cyan-400" />
              <span>{t('installedView.tabSpritepacks', { count: renderBadgeCount('spritepacks') })}</span>
            </button>
          </div>
        </div>

        {/* Global Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {subTab === 'spritepacks' ? (
            <button
              onClick={onRefreshSpritepacks}
              disabled={!hasValidInstance || isSpritepacksInitialLoading || isSpritepacksRefreshing}
              className="px-3 py-1.5 rounded-lg bg-neutral-800/80 hover:bg-neutral-800 border border-neutral-700/60 text-neutral-300 hover:text-white transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              title={t('installedView.rescanSpritepacksTitle')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSpritepacksRefreshing ? 'animate-spin motion-reduce:animate-none text-cyan-400' : 'text-neutral-400'}`} />
              <span>{isSpritepacksRefreshing ? t('installedView.refreshingSpritepacks') : t('installedView.rescanSpritepacks')}</span>
            </button>
          ) : (
            <>
              <button
                onClick={onRefreshInstalled}
                disabled={!hasValidInstance || isModsInitialLoading || isModsRefreshing}
                className="px-3 py-1.5 rounded-lg bg-neutral-800/80 hover:bg-neutral-800 border border-neutral-700/60 text-neutral-300 hover:text-white transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                title={t('installedView.rescanModsTitle')}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isModsRefreshing ? 'animate-spin motion-reduce:animate-none text-emerald-400' : 'text-neutral-400'}`} />
                <span>{isModsRefreshing ? t('installedView.refreshingMods') : t('installedView.rescanMods')}</span>
              </button>
              <button
                onClick={onVerifyIntegrity}
                disabled={!hasValidInstance || isVerifying || isModsActionBlocked}
                className="px-3 py-1.5 rounded-lg bg-neutral-800/80 hover:bg-neutral-800 border border-neutral-700/60 text-neutral-300 hover:text-white transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.verifyDisabledScanError') : t('installedView.verifyDisabledLoading')) : undefined}
              >
                <ShieldCheck className={`w-3.5 h-3.5 ${isVerifying ? 'animate-spin motion-reduce:animate-none text-emerald-400' : 'text-neutral-400'}`} />
                <span>{isVerifying ? t('installedView.verifying') : t('installedView.verifyIntegrity')}</span>
              </button>
              <button
                onClick={onCheckAllUpdates}
                disabled={!hasValidInstance || isModsActionBlocked}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium transition-colors flex items-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.updateCheckDisabledScanError') : t('installedView.readingModList')) : undefined}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t('installedView.checkAllUpdates')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-4" aria-busy={isCurrentTabInitialLoading || isCurrentTabRefreshing}>
        {/* No valid MAS instance prompt */}
        {!hasValidInstance ? (
          <div className="py-20 text-center text-neutral-400 flex flex-col items-center justify-center gap-2">
            <div className="w-12 h-12 rounded-full bg-neutral-900 flex items-center justify-center border border-neutral-800">
              <AlertCircle className="w-6 h-6 text-amber-500" />
            </div>
            <p className="text-sm font-medium text-neutral-300">{t('installedView.noInstanceTitle')}</p>
            <p className="text-xs text-neutral-500">{t('installedView.noInstanceBody')}</p>
          </div>
        ) : isCurrentTabInitialLoading ? (
          /* SKELETON SCREEN FOR INITIAL LOAD */
          <div className="space-y-4" aria-live="polite">
            <div className="flex items-center gap-2 text-xs text-neutral-400 bg-neutral-900/40 p-2.5 rounded-lg border border-neutral-800/60">
              <RefreshCw className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-emerald-400 shrink-0" />
              <span>{subTab === 'spritepacks' ? t('installedView.loadingSpritepacks') : t('installedView.loadingMods')}</span>
            </div>

            {subTab === 'spritepacks' ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <div key={i} className="flex gap-3.5 p-3.5 bg-neutral-900/40 border border-neutral-800/60 rounded-xl animate-pulse motion-reduce:animate-none">
                    <div className="w-24 h-24 shrink-0 bg-neutral-800/60 rounded-lg" />
                    <div className="flex-1 space-y-2 py-1">
                      <div className="h-4 bg-neutral-800/80 rounded w-3/4" />
                      <div className="h-3 bg-neutral-800/60 rounded w-1/2" />
                      <div className="h-3 bg-neutral-800/40 rounded w-2/5" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="p-4 bg-neutral-900/40 border border-neutral-800/60 rounded-xl animate-pulse motion-reduce:animate-none flex items-center justify-between gap-4">
                    <div className="space-y-2 flex-1">
                      <div className="h-4 bg-neutral-800/80 rounded w-1/3" />
                      <div className="h-3 bg-neutral-800/50 rounded w-1/2" />
                    </div>
                    <div className="h-8 w-24 bg-neutral-800/60 rounded-lg shrink-0" />
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : currentTabStatus === 'error' && (subTab === 'spritepacks' ? spritepacks.length === 0 : (subTab === 'managed' ? managedMods.length === 0 : unmanagedMods.length === 0)) ? (
          /* FULL ERROR STATE WHEN NO DATA AVAILABLE */
          <div className="py-16 text-center text-neutral-400 flex flex-col items-center justify-center gap-3">
            <div className="w-12 h-12 rounded-full bg-rose-950/40 flex items-center justify-center border border-rose-900/60">
              <AlertTriangle className="w-6 h-6 text-rose-400" />
            </div>
            <div>
              <p className="text-sm font-medium text-neutral-200">
                {subTab === 'spritepacks' ? t('installedView.spritepacksLoadFailed') : t('installedView.modsLoadFailed')}
              </p>
              <p className="text-xs text-neutral-400 mt-1 max-w-md break-all">{currentTabError || t('installedView.unknownError')}</p>
            </div>
            <button
              onClick={subTab === 'spritepacks' ? onRefreshSpritepacks : onRefreshInstalled}
              className="mt-2 px-3 py-1.5 text-xs font-medium rounded-lg bg-neutral-800 hover:bg-neutral-700 text-white transition-colors cursor-pointer border border-neutral-700 flex items-center gap-1.5 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{t('installedView.retryLoad')}</span>
            </button>
          </div>
        ) : (
          /* REGULAR CONTENT VIEW (WITH OPTIONAL REFRESH ERROR BANNER) */
          <>
            {currentTabStatus === 'error' && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-amber-950/40 border border-amber-900/60 text-xs text-amber-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>{t('installedView.refreshFailedKeepData', { error: currentTabError ?? '' })}</span>
                </div>
                <button
                  onClick={subTab === 'spritepacks' ? onRefreshSpritepacks : onRefreshInstalled}
                  className="px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-800 text-amber-300 border border-amber-800/80 shrink-0 transition-colors cursor-pointer font-medium active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  {t('common.retry')}
                </button>
              </div>
            )}

            {subTab === 'spritepacks' && (
              <div className="space-y-4">
                {/* Filter & Search Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex w-full min-w-0 flex-col gap-3 sm:w-auto sm:flex-1 sm:flex-row sm:items-center">
                    <div className="relative w-full min-w-0 sm:max-w-md sm:flex-1">
                      <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" />
                      <input
                        type="text"
                        value={spriteSearch}
                        onChange={(event) => setSpriteSearch(event.target.value)}
                        placeholder={t('installedView.spritepackSearchPlaceholder')}
                        aria-label={t('installedView.spritepackSearchAria')}
                        className="w-full h-8 pl-9 pr-9 bg-neutral-900 border border-neutral-700/80 rounded-lg text-xs text-neutral-200 placeholder-neutral-500 focus:outline-hidden focus:border-neutral-500 transition-colors"
                      />
                      {spriteSearch && (
                        <button
                          type="button"
                          onClick={() => setSpriteSearch('')}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-neutral-500 transition-colors cursor-pointer active:brightness-95"
                          title={t('installedView.clearSearch')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="relative w-full shrink-0 flex items-center sm:w-44">
                      <Filter className="w-3.5 h-3.5 absolute left-2.5 text-neutral-500 pointer-events-none" />
                      <select
                        value={selectedGroup}
                        onChange={(event) => setSpriteGroup(event.target.value)}
                        aria-label={t('installedView.groupFilterAria')}
                        className="w-full h-8 pl-8 pr-8 truncate bg-neutral-900 border border-neutral-700/80 rounded-lg text-xs text-neutral-200 focus:outline-hidden focus:border-neutral-500 transition-colors appearance-none cursor-pointer"
                      >
                        <option value="">{t('installedView.allGroups', { count: spritepacks.length })}</option>
                        {spriteGroups.map((group) => {
                          const count = spritepacks.filter((item) => (item.group?.trim() || uncategorizedGroup) === group).length;
                          return (
                            <option key={group} value={group}>
                              {group} ({count})
                            </option>
                          );
                        })}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 absolute right-2 text-neutral-500 pointer-events-none" />
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-3 text-xs">
                    <span className="text-neutral-500 whitespace-nowrap font-mono tabular-nums">
                      {t('installedView.spritepackShown', { visible: visibleSpritepacks.length, total: spritepacks.length })}
                    </span>
                    {(spriteSearch || selectedGroup) && (
                      <button
                        type="button"
                        onClick={() => {
                          setSpriteSearch('');
                          setSpriteGroup('');
                        }}
                        className="inline-flex h-8 items-center px-2 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-neutral-500 transition-colors cursor-pointer active:brightness-95"
                      >
                        {t('installedView.resetFilter')}
                      </button>
                    )}
                  </div>
                </div>

                {/* Grid Area */}
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {spritepacks.length === 0 && (
                    <div className="col-span-full py-16 text-center text-neutral-400 flex flex-col items-center justify-center gap-2">
                      <div className="w-12 h-12 rounded-full bg-neutral-900 flex items-center justify-center border border-neutral-800">
                        <ImageIcon className="w-6 h-6 text-neutral-500" />
                      </div>
                      <p className="text-sm font-medium text-neutral-300">{t('installedView.noSpritepacksTitle')}</p>
                      <p className="text-xs text-neutral-500">{t('installedView.noSpritepacksBody')}</p>
                    </div>
                  )}
                  {spritepacks.length > 0 && visibleSpritepacks.length === 0 && (
                    <div className="col-span-full py-16 text-center text-neutral-400 flex flex-col items-center justify-center gap-2">
                      <div className="w-12 h-12 rounded-full bg-neutral-900 flex items-center justify-center border border-neutral-800">
                        <Search className="w-6 h-6 text-neutral-500" />
                      </div>
                      <p className="text-sm font-medium text-neutral-300">{t('installedView.noMatchingSpritepacksTitle')}</p>
                      <p className="text-xs text-neutral-500">{t('installedView.noMatchingSpritepacksBody')}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setSpriteSearch('');
                          setSpriteGroup('');
                        }}
                        className="mt-2 px-3 py-1 text-xs rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-200 transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                      >
                        {t('installedView.clearFilters')}
                      </button>
                    </div>
                  )}
                  {visibleSpritepacks.map((item) => (
                    <div
                      key={item.file}
                      className="group flex gap-3.5 p-3.5 bg-neutral-900/60 hover:bg-neutral-900 border border-neutral-800/80 hover:border-neutral-700/80 rounded-xl transition-all shadow-xs min-w-0"
                    >
                      <div className="w-24 h-24 shrink-0 bg-neutral-950 rounded-lg border border-neutral-800/80 overflow-hidden flex items-center justify-center p-1 relative">
                        <SpritepackThumb item={item} fallbackLabel={t('installedView.noPreview')} />
                      </div>
                      <div className="min-w-0 flex-1 flex flex-col justify-between">
                        <div className="space-y-1.5">
                          <div className="font-medium text-sm text-neutral-100 truncate group-hover:text-emerald-400 transition-colors" title={item.name}>
                            {item.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            {item.group && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-300 border border-neutral-700/60 max-w-[130px] truncate" title={t('installedView.groupTitle', { group: item.group })}>
                                <FolderOpen className="w-3 h-3 text-neutral-400 shrink-0" />
                                <span className="truncate">{item.group}</span>
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 rounded bg-neutral-800/60 text-neutral-400 border border-neutral-700/40">
                              {item.kind || t('installedView.unknownKind')}
                            </span>
                            {item.author && (
                              <span className="text-neutral-400 truncate max-w-[120px]" title={t('installedView.authorTitle', { author: item.author })}>
                                · {item.author}
                              </span>
                            )}
                          </div>
                          <div>
                            {item.complete ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                {t('installedView.fullyInstalled')}
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400"
                                title={t('installedView.missingFilesTitle', { files: item.missing.join('、') })}
                              >
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                {t('installedView.incompleteFiles', { count: item.missing.length })}
                              </span>
                            )}
                          </div>
                          {item.gift_unlocked === true && (
                            <span role="status" className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              {t('installedView.giftUnlocked')}
                            </span>
                          )}
                          {item.gift_unlocked === false && (
                            <span role="status" className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-300">
                              <Gift className="w-3 h-3 shrink-0" />
                              {t('installedView.giftLocked')}
                            </span>
                          )}
                        </div>
                        <div className="mt-2.5 pt-2 flex items-center justify-between gap-2 border-t border-neutral-800/60">
                          <button
                            disabled={isSpritepacksActionBlocked || !item.complete || !item.giftname || creatingGiftFile !== null || deletingFile === item.file}
                            onClick={() => { void createGift(item.file); }}
                            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:bg-neutral-800 disabled:text-neutral-500 disabled:cursor-not-allowed transition-colors shadow-xs cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                            title={isSpritepacksActionBlocked ? (spritepacksStatus === 'error' ? t('installedView.createGiftDisabledScanError') : t('installedView.readingSpritepacks')) : (!item.giftname ? t('installedView.createGiftNoName') : t('installedView.createGiftTitle', { giftname: item.giftname }))}
                          >
                            <Gift className="w-3.5 h-3.5" />
                            <span>{creatingGiftFile === item.file ? t('installedView.creatingGift') : t('installedView.createGift')}</span>
                          </button>
                          <button
                            disabled={isSpritepacksActionBlocked || deletingFile !== null || creatingGiftFile !== null}
                            onClick={() => setSpritepackToDelete(item)}
                            className="p-1.5 rounded-md text-neutral-400 hover:text-rose-400 hover:bg-rose-950/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                            title={isSpritepacksActionBlocked ? (spritepacksStatus === 'error' ? t('installedView.deleteSpritepackDisabledScanError') : t('installedView.readingSpritepacks')) : t('installedView.deleteSpritepackTitle')}
                            aria-label={t('installedView.deleteSpritepackAria', { name: item.name })}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {giftMessages[item.file] && (
                          <div role="status" className="mt-2 text-xs px-2 py-1.5 rounded-md bg-neutral-950 border border-neutral-800 text-neutral-300 flex items-start gap-1.5">
                            <Info className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                            <span className="break-all">{giftMessages[item.file]}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SUBTAB 1: MANAGED MODS */}
            {subTab === 'managed' && (
              <div className="space-y-3">
                {managedMods.length === 0 ? (
                  <div className="p-8 text-center text-neutral-400">
                    <PackageCheck className="w-10 h-10 text-neutral-600 mx-auto mb-2" />
                    <p>{t('installedView.noManagedMods')}</p>
                  </div>
                ) : (
                  <>
                    {/* Desktop Table View */}
                    <div className="hidden md:block border border-neutral-800 rounded-xl overflow-hidden bg-neutral-900/60">
                      <table className="w-full text-left text-xs font-sans">
                        <thead className="bg-neutral-950/80 text-neutral-400 text-[11px] border-b border-neutral-800 uppercase tracking-wider font-medium">
                          <tr>
                            <th className="py-2.5 px-4">{t('installedView.colModName')}</th>
                            <th className="py-2.5 px-3">{t('installedView.colInstalledVersion')}</th>
                            <th className="py-2.5 px-3">{t('installedView.colLatestVersion')}</th>
                            <th className="py-2.5 px-3">{t('installedView.colPriority')}</th>
                            <th className="py-2.5 px-3">{t('installedView.colFiles')}</th>
                            <th className="py-2.5 px-3">{t('installedView.colIntegrity')}</th>
                            <th className="py-2.5 px-4 text-right">{t('installedView.colActions')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-800/60">
                          {managedMods.map((item) => (
                            <tr key={item.mod_id} className="hover:bg-neutral-800/30 transition-colors">
                              {/* Name and Author */}
                              <td className="py-3 px-4">
                                <div className="font-semibold text-neutral-100">{item.title}</div>
                                <div className="flex items-center gap-1.5 text-[11px] text-neutral-400 mt-0.5">
                                  <span>{item.author_name}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{item.category === 'submod' ? t('installedView.categorySubmod') : t('installedView.categorySpritepack')}</span>
                                </div>
                              </td>

                              {/* Installed Version */}
                              <td className="py-3 px-3 font-mono text-neutral-200">
                                {item.installed_version}
                              </td>

                              {/* Latest Version */}
                              <td className="py-3 px-3 font-mono">
                                {item.has_update ? (
                                  <span className="text-amber-400 font-semibold flex items-center gap-1">
                                    <span>{item.latest_version}</span>
                                    <span className="text-[10px] px-1 py-0.2 bg-amber-950 border border-amber-800 rounded">
                                      {t('installedView.updateAvailable')}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="text-neutral-400">{item.latest_version}</span>
                                )}
                              </td>

                              {/* Priority */}
                              <td className="py-3 px-3 font-mono text-neutral-300">
                                <span className="px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-xs">
                                  {t('installedView.priorityValue', { priority: item.priority })}
                                </span>
                              </td>

                              {/* File counts and size */}
                              <td className="py-3 px-3 font-mono text-neutral-400 text-[11px]">
                                <div>{t('installedView.installedFileCount', { count: item.files_count })}</div>
                                <div className="text-neutral-400 tabular-nums">{formatBytes(item.size_bytes)}</div>
                              </td>

                              {/* Integrity Status */}
                              <td className="py-3 px-3">
                                {item.integrity_status === 'intact' ? (
                                  <span className="text-emerald-400 text-[11px] flex items-center gap-1 font-mono">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>{t('installedView.integrityIntact')}</span>
                                  </span>
                                ) : item.integrity_status === 'modified' ? (
                                  <span className="text-amber-400 text-[11px] flex items-center gap-1 font-mono">
                                    <AlertTriangle className="w-3.5 h-3.5" />
                                    <span>{t('installedView.integrityModified')}</span>
                                  </span>
                                ) : (
                                  <span className="text-neutral-400 text-[11px]">{t('installedView.integrityPending')}</span>
                                )}
                              </td>

                              {/* Actions */}
                              <td className="py-3 px-4 text-right">
                                <div className="flex items-center justify-end gap-1.5">
                                  {item.has_update && (
                                    <button
                                      disabled={isModsActionBlocked}
                                      onClick={() => onStartUpdatePlan(item.mod_id, item.title)}
                                      className="px-2.5 py-1 text-xs font-semibold rounded bg-amber-400 hover:bg-amber-300 text-neutral-900 transition-colors shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                      title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.planUpdateDisabledScanError') : t('installedView.readingModList')) : undefined}
                                    >
                                      {t('installedView.planUpdate')}
                                    </button>
                                  )}

                                  {onOpenDetail && (
                                    <button
                                      onClick={() => onOpenDetail(item.mod_id, item.title)}
                                      className="px-2 py-1 text-xs text-neutral-300 hover:text-white hover:bg-neutral-800 rounded transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                      title={t('installedView.openDetailTitle', { title: item.title })}
                                    >
                                      {t('installedView.details')}
                                    </button>
                                  )}

                                  <button
                                    disabled={isModsActionBlocked}
                                    onClick={() => onInspectFiles(item)}
                                    className="px-2 py-1 text-xs text-neutral-300 hover:text-white hover:bg-neutral-800 rounded transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                    title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.inspectFilesDisabledScanError') : t('installedView.readingModList')) : t('installedView.inspectFilesTitle')}
                                  >
                                    {t('installedView.inspectFiles')}
                                  </button>

                                  <button
                                    disabled={isModsActionBlocked}
                                    onClick={() => onStartRepairPlan(item)}
                                    className="px-2 py-1 text-xs text-neutral-300 hover:text-white hover:bg-neutral-800 rounded transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                    title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.repairDisabledScanError') : t('installedView.readingModList')) : t('installedView.repairTitle')}
                                  >
                                    {t('installedView.repair')}
                                  </button>

                                  <button
                                    disabled={isModsActionBlocked}
                                    onClick={() => onStartUninstallPlan(item)}
                                    className="px-2 py-1 text-xs text-rose-400 hover:text-rose-300 hover:bg-rose-950/40 rounded transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                    title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.uninstallDisabledScanError') : t('installedView.readingModList')) : t('installedView.uninstallTitle')}
                                  >
                                    {t('installedView.uninstall')}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Card View */}
                    <div className="md:hidden space-y-3">
                      {managedMods.map((item) => (
                        <div
                          key={item.mod_id}
                          className="p-3.5 rounded-xl border border-neutral-800 bg-neutral-900/70 space-y-2.5"
                        >
                          {/* Top: Title, Category, Priority */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <h4 className="font-semibold text-neutral-100 text-sm break-words leading-tight">
                                {item.title}
                              </h4>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-400 mt-1">
                                <span className="truncate max-w-[140px]">{item.author_name}</span>
                                <span aria-hidden="true">·</span>
                                <span>{item.category === 'submod' ? t('installedView.categorySubmod') : t('installedView.categorySpritepack')}</span>
                              </div>
                            </div>
                            <span className="shrink-0 px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-xs font-mono text-neutral-300">
                              {t('installedView.priorityValue', { priority: item.priority })}
                            </span>
                          </div>

                          {/* Middle: Versions, Files & Integrity */}
                          <div className="grid grid-cols-2 gap-2 p-2.5 bg-neutral-950/60 rounded-lg border border-neutral-800/80 text-[11px]">
                            <div className="space-y-0.5">
                              <div className="text-neutral-500">{t('installedView.versionStatus')}</div>
                              <div className="font-mono text-neutral-200">{t('installedView.installedVersion', { version: item.installed_version })}</div>
                              {item.has_update ? (
                                <div className="text-amber-400 font-semibold font-mono flex items-center gap-1">
                                  <span>{t('installedView.latestVersion', { version: item.latest_version })}</span>
                                  <span className="text-[9px] px-1 bg-amber-950 border border-amber-800 rounded">
                                    {t('installedView.updateAvailable')}
                                  </span>
                                </div>
                              ) : (
                                <div className="text-neutral-400 font-mono">{t('installedView.latestVersion', { version: item.latest_version })}</div>
                              )}
                            </div>

                            <div className="space-y-0.5">
                              <div className="text-neutral-500">{t('installedView.filesAndIntegrity')}</div>
                              <div className="text-neutral-300 font-mono">
                                {t('installedView.filesAndSize', { count: item.files_count, size: formatBytes(item.size_bytes) })}
                              </div>
                              <div>
                                {item.integrity_status === 'intact' ? (
                                  <span className="text-emerald-400 flex items-center gap-1 font-mono">
                                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                                    <span>{t('installedView.integrityIntact')}</span>
                                  </span>
                                ) : item.integrity_status === 'modified' ? (
                                  <span className="text-amber-400 flex items-center gap-1 font-mono">
                                    <AlertTriangle className="w-3 h-3 shrink-0" />
                                    <span>{t('installedView.integrityModifiedShort')}</span>
                                  </span>
                                ) : (
                                  <span className="text-neutral-400">{t('installedView.integrityPending')}</span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Actions: Mobile Card Action Buttons */}
                          <div className="pt-1 flex flex-wrap items-center gap-1.5 justify-end">
                            {item.has_update && (
                              <button
                                disabled={isModsActionBlocked}
                                onClick={() => onStartUpdatePlan(item.mod_id, item.title)}
                                className="px-3 py-1.5 text-xs font-semibold rounded bg-amber-400 hover:bg-amber-300 text-neutral-900 transition-colors shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.planUpdateDisabledScanError') : t('installedView.readingModList')) : undefined}
                              >
                                {t('installedView.planUpdate')}
                              </button>
                            )}

                            {onOpenDetail && (
                              <button
                                onClick={() => onOpenDetail(item.mod_id, item.title)}
                                className="px-2.5 py-1.5 text-xs text-neutral-300 hover:text-white bg-neutral-800 hover:bg-neutral-700 rounded-lg transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                title={t('installedView.openDetailTitle', { title: item.title })}
                              >
                                {t('installedView.details')}
                              </button>
                            )}

                            <button
                              disabled={isModsActionBlocked}
                              onClick={() => onInspectFiles(item)}
                              className="px-2.5 py-1.5 text-xs text-neutral-300 hover:text-white bg-neutral-800 hover:bg-neutral-700 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                              title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.inspectFilesDisabledScanError') : t('installedView.readingModList')) : t('installedView.inspectFilesTitle')}
                            >
                              {t('installedView.inspectFiles')}
                            </button>

                            <button
                              disabled={isModsActionBlocked}
                              onClick={() => onStartRepairPlan(item)}
                              className="px-2.5 py-1.5 text-xs text-neutral-300 hover:text-white bg-neutral-800 hover:bg-neutral-700 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                              title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.repairDisabledScanError') : t('installedView.readingModList')) : t('installedView.repairTitle')}
                            >
                              {t('installedView.repair')}
                            </button>

                            <button
                              disabled={isModsActionBlocked}
                              onClick={() => onStartUninstallPlan(item)}
                              className="px-2.5 py-1.5 text-xs text-rose-400 hover:text-rose-300 bg-rose-950/40 hover:bg-rose-900/60 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border border-rose-900/50 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                              title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.uninstallDisabledScanError') : t('installedView.readingModList')) : t('installedView.uninstallTitle')}
                            >
                              {t('installedView.uninstall')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* SUBTAB 2: UNMANAGED DETECTED ITEMS */}
            {subTab === 'unmanaged' && (
              <div className="space-y-4">
                {/* Spec Compliance Banner */}
                <div className="p-4 rounded-xl bg-neutral-900 border border-neutral-800 text-xs space-y-2">
                  <div className="flex items-center gap-2 text-amber-400 font-semibold">
                    <Info className="w-4 h-4 shrink-0" />
                    <span>{t('installedView.contractBannerTitle')}</span>
                  </div>
                  <p className="text-neutral-300 leading-relaxed">
                    {t('installedView.contractBannerLine1')}
                  </p>
                  <p className="text-neutral-300 leading-relaxed">
                    {t('installedView.contractBannerLine2')}
                  </p>
                </div>

                {/* Unmanaged items list */}
                {unmanagedMods.length === 0 ? (
                  <div className="p-8 text-center text-neutral-400">
                    <FileQuestion className="w-10 h-10 text-neutral-600 mx-auto mb-2" />
                    <p>{t('installedView.noUnmanagedMods')}</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {unmanagedMods.map((item) => (
                      <div
                        key={item.mod_id}
                        className="p-4 rounded-xl bg-neutral-900/70 border border-neutral-800 flex flex-col md:flex-row md:items-center justify-between gap-4"
                      >
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 text-[10px] rounded bg-amber-950 text-amber-300 border border-amber-800 font-mono">
                              {t('installedView.unmanagedBadge')}
                            </span>
                            {item.managed_owners && item.managed_owners.length > 0 && (
                              <span className="px-2 py-0.5 text-[10px] rounded bg-sky-950 text-sky-300 border border-sky-800 font-mono">
                                {t('installedView.ownerDirInstalled')}
                              </span>
                            )}
                            {item.match_status === 'matched' && (
                              <span className="px-2 py-0.5 text-[10px] rounded bg-emerald-950 text-emerald-300 border border-emerald-800 font-mono">
                                {t('installedView.storeMatch', { title: item.match_candidates?.[0]?.title ?? '' })}
                              </span>
                            )}
                            {item.match_status === 'ambiguous' && (
                              <span className="px-2 py-0.5 text-[10px] rounded bg-purple-950 text-purple-300 border border-purple-800 font-mono">
                                {t('installedView.multipleStoreCandidates')}
                              </span>
                            )}
                            <h4 className="font-semibold text-neutral-100 text-sm">{item.title}</h4>
                          </div>
                          <p className="text-xs text-neutral-400 mt-1 leading-relaxed">
                            {t('installedView.unmanagedMeta', { author: item.author_name, version: item.installed_version, count: item.unmanaged_paths?.length || 0 })}
                          </p>
                          {item.managed_owners && item.managed_owners.length > 0 && (
                            <p className="text-xs text-sky-300/90 mt-1 leading-relaxed">
                              {t('installedView.ownerDirExplain', { owners: managedOwnerLabels(item), count: item.unmanaged_paths?.length || 0 })}
                            </p>
                          )}

                          <div className="mt-2 space-y-1 font-mono text-[11px] text-neutral-400 bg-neutral-950/60 p-2.5 rounded-lg border border-neutral-800/80">
                            <div className="flex items-center justify-between text-neutral-400">
                              <span>{t('installedView.detectedPaths', { count: item.unmanaged_paths?.length || 0 })}</span>
                              {(item.unmanaged_paths?.length || 0) > 3 && (
                                <button
                                  type="button"
                                  onClick={() => onInspectFiles(item)}
                                  className="text-emerald-400 hover:text-emerald-300 cursor-pointer font-sans text-[11px] active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                                >
                                  {t('installedView.viewFullList', { count: item.unmanaged_paths?.length ?? 0 })}
                                </button>
                              )}
                            </div>
                            {item.unmanaged_paths?.slice(0, 3).map((p) => (
                              <div key={p} className="text-neutral-300 truncate">
                                • {p}
                              </div>
                            ))}
                            {(item.unmanaged_paths?.length || 0) > 3 && (
                              <div className="text-neutral-500 italic text-[10px]">
                                {t('installedView.moreFilesHint', { count: (item.unmanaged_paths?.length || 0) - 3 })}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0 self-end md:self-center">
                          <button
                            disabled={isModsActionBlocked}
                            onClick={() => onInspectFiles(item)}
                            className="px-3 py-1.5 text-xs text-neutral-300 hover:text-white bg-neutral-800 hover:bg-neutral-700/80 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                            title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.inspectFilesDisabledHashError') : t('installedView.readingModList')) : undefined}
                          >
                            {t('installedView.viewAllFiles')}
                          </button>
                          <button
                            disabled={isModsActionBlocked}
                            onClick={() => onOpenAdoptModal(item)}
                            className="px-4 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                            title={isModsActionBlocked ? (modsStatus === 'error' ? t('installedView.adoptDisabledScanError') : t('installedView.readingModList')) : undefined}
                          >
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            <span>{t('installedView.adoptMod')}</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {spritepackToDelete && (
        <m.div
          variants={overlayVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))]"
          onMouseDown={(event: React.MouseEvent<HTMLDivElement>) => { if (event.target === event.currentTarget) closeDeleteSpritepack(); }}
        >
          <section
            ref={deleteDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="spritepack-delete-title"
            aria-describedby="spritepack-delete-description"
            className="w-full max-w-md rounded-lg border border-neutral-700 bg-neutral-900 p-5 shadow-2xl"
          >
            <h2 id="spritepack-delete-title" className="text-base font-semibold text-neutral-100">
              {t('installedView.deleteDialogTitle', { name: spritepackToDelete.name })}
            </h2>
            <p id="spritepack-delete-description" className="mt-2 text-sm leading-6 text-neutral-300">
              {t('installedView.deleteDialogBody')}
            </p>
            {deleteSpritepackError && (
              <p role="alert" className="mt-3 rounded-md border border-rose-700/60 bg-rose-950/40 px-3 py-2 text-sm text-rose-200">
                {deleteSpritepackError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                ref={deleteCancelRef}
                type="button"
                disabled={deletingFile !== null}
                onClick={closeDeleteSpritepack}
                className="rounded-md border border-neutral-700 px-3 py-2 text-sm text-neutral-300 hover:bg-neutral-800 disabled:opacity-50 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={deletingFile !== null}
                onClick={() => { void confirmDeleteSpritepack(); }}
                className="rounded-md bg-rose-700 px-3 py-2 text-sm font-medium text-white hover:bg-rose-600 disabled:opacity-60 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {deletingFile === spritepackToDelete.file ? t('installedView.deleting') : t('installedView.confirmDelete')}
              </button>
            </div>
          </section>
        </m.div>
      )}
    </div>
  );
};
