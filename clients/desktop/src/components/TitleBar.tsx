import React, { useEffect, useState } from 'react';
import { Events, Window } from '@wailsio/runtime';
import {
  FolderGit2,
  HardDrive,
  AlertTriangle,
  Minus,
  Square,
  Copy,
  X,
  ChevronDown,
  CheckCircle2,
  Lock,
  Loader2,
  Play,
} from 'lucide-react';
import { Installation } from '../types/client';
import { LanguageSwitcher } from './LanguageSwitcher';
import { useI18n } from '../i18n';

interface TitleBarProps {
  installations: Installation[];
  activeInstallationId: string;
  onSelectInstallation: (id: string) => void;
  isGameRunning: boolean; // 原生层 MAS 进程状态；检测未接入时调用方恒传 false
  onOpenInstancesView: () => void;
  onLaunchGame: () => Promise<void>;
  isLaunchingGame: boolean;
  /** 当前实例仍有未完成的事务（安装/更新/卸载/修复/收纳/回滚）时为 true。 */
  isTransactionActive: boolean;
  isAndroid?: boolean;
  onOpenAppUpdate?: () => void;
  hasAppUpdate?: boolean;
}

/**
 * True when the page runs inside the native Wails shell. In a plain browser
 * preview (and in unit tests) the runtime window API must not be called.
 */
function hasNativeWindow(): boolean {
  if (typeof window === 'undefined') return false;
  const wails = (window as unknown as { _wails?: { environment?: unknown } })._wails;
  return Boolean(wails?.environment);
}

export const TitleBar: React.FC<TitleBarProps> = ({
  installations,
  activeInstallationId,
  onSelectInstallation,
  isGameRunning,
  onOpenInstancesView,
  onLaunchGame,
  isLaunchingGame,
  isTransactionActive,
  isAndroid = false,
  onOpenAppUpdate,
  hasAppUpdate = false,
}) => {
  const { t } = useI18n();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [isMaximised, setIsMaximised] = useState(false);
  const activeInst = installations.find((i) => i.id === activeInstallationId) || {
    label: t('app.noInstance'), path_hint: '', is_valid: false, mas_version: '',
  };

  // Keep the maximise/restore icon in sync with native window state changes
  // (custom buttons, Win+Up/Win+Down, snap layouts, double-clicking the bar).
  useEffect(() => {
    if (isAndroid || !hasNativeWindow()) return;

    let active = true;
    void Window.IsMaximised()
      .then((value) => {
        if (active) setIsMaximised(value);
      })
      .catch(() => {
        // The window may be closing; the icon state is not critical.
      });

    const offMaximise = Events.On(Events.Types.Common.WindowMaximise, () => setIsMaximised(true));
    const offUnmaximise = Events.On(Events.Types.Common.WindowUnMaximise, () => setIsMaximised(false));
    const offRestore = Events.On(Events.Types.Common.WindowRestore, () => setIsMaximised(false));

    return () => {
      active = false;
      offMaximise();
      offUnmaximise();
      offRestore();
    };
  }, [isAndroid]);

  const runWindowCommand = (command: () => Promise<void>) => {
    if (isAndroid || !hasNativeWindow()) return;
    void command().catch(() => {
      // Ignore races with window shutdown.
    });
  };

  const handleMinimise = () => runWindowCommand(() => Window.Minimise());
  const handleToggleMaximise = () => runWindowCommand(() => Window.ToggleMaximise());
  const handleClose = () => runWindowCommand(() => Window.Close());

  // Any element the Wails drag region must ignore counts as interactive here:
  // native hit-testing already excludes `.wails-no-drag`, but the DOM double
  // click listener still bubbles from those areas up to the header.
  const HEADER_INTERACTIVE_SELECTOR =
    'button, a, input, select, textarea, [role="button"], .wails-no-drag';

  const handleHeaderDoubleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (isAndroid) return;
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest(HEADER_INTERACTIVE_SELECTOR)) return;
    handleToggleMaximise();
  };

  // 启动按钮的每个禁用原因都要能单独说清楚，否则用户只会看到一个点不动的灰按钮。
  const launchBlockedByTransaction = isTransactionActive;
  const launchDisabled = !activeInst.is_valid || isLaunchingGame || launchBlockedByTransaction;
  const launchTitle = !activeInst.is_valid
    ? t('titleBar.selectInstance')
    : launchBlockedByTransaction
      ? t('titleBar.launchBlockedBusy')
      : isLaunchingGame
        ? t('titleBar.launching')
        : t('titleBar.launchTarget', { name: activeInst.label });

  return (
    <header
      className={`min-h-[calc(2.5rem+env(safe-area-inset-top,0px))] pt-[env(safe-area-inset-top,0px)] bg-neutral-900 border-b border-neutral-800 flex items-center justify-between px-3 select-none shrink-0 z-40 text-xs ${isAndroid ? '' : 'wails-drag'}`}
      onDoubleClick={handleHeaderDoubleClick}
    >
      {/* Left zone: Brand and Version */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          {/*
            顶栏品牌标记必须是项目图标本身：这里曾经是一个绿底白字 "R" 的占位方块，
            和窗口图标（build/appicon.png）、任务栏、favicon 都不是同一张图。
            `/brand-mark.png` 是从 appicon.png 降采样出来的 128px 版本——public 里的
            `app-icon.png` 只有 32px，直接按 24px 渲染在 HiDPI 屏上会发虚。
            图标自带白色底，深色顶栏上用 ring 收一下边缘；文案随后出现，图片本身
            不承载语义，因此 alt 置空并 aria-hidden。
          */}
          <img
            src="/brand-mark.png"
            alt=""
            aria-hidden="true"
            className="h-6 w-6 shrink-0 rounded-md object-cover ring-1 ring-white/10"
          />
          <span className="font-semibold text-neutral-100 tracking-tight text-sm">
            RezeHub
          </span>
          {/* 语言切换常驻标题栏：它是全局开关，不该藏在某个视图里。 */}
          <LanguageSwitcher />
          {onOpenAppUpdate ? (
            <button
              type="button"
              onClick={onOpenAppUpdate}
              className={`wails-no-drag flex items-center gap-1 text-[10px] font-mono transition-colors hover:text-neutral-200 ${
                hasAppUpdate ? 'text-emerald-400 font-semibold' : 'text-neutral-500'
              } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
              title={t('titleBar.checkUpdateTitle', { version: __APP_VERSION__ })}
              aria-label={t('titleBar.checkUpdateAria', { version: __APP_VERSION__ })}
            >
              <span>v{__APP_VERSION__}</span>
              {hasAppUpdate && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              )}
            </button>
          ) : (
            <span
              className="text-[10px] text-neutral-500 font-mono"
              title={`RezeHub v${__APP_VERSION__}`}
            >
              v{__APP_VERSION__}
            </span>
          )}
          {isAndroid && (
            <span className="hidden text-[11px] text-neutral-400 font-mono lg:inline">
              Android
            </span>
          )}
        </div>

        <div className="h-3.5 w-px bg-neutral-800 mx-0.5 sm:mx-1 shrink-0" />

        {/* MAS Instance Selector Dropdown */}
        <div className="relative min-w-0">
          <button
            onClick={() => setDropdownOpen(!dropdownOpen)}
            className="wails-no-drag flex items-center gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-1 rounded bg-neutral-800/80 hover:bg-neutral-800 border border-neutral-700/60 text-neutral-200 transition-colors text-xs max-w-full active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            title={activeInst.path_hint}
          >
            <HardDrive className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
            <span className="font-medium max-w-[90px] sm:max-w-[140px] lg:max-w-[180px] truncate">
              {activeInst.label}
            </span>
            {activeInst.is_valid && <span className="text-[10px] px-1 py-0.2 bg-emerald-950/80 text-emerald-400 border border-emerald-800/60 rounded font-mono shrink-0">
              {activeInst.mas_version}
            </span>}
            <ChevronDown className="w-3 h-3 text-neutral-400 shrink-0" />
          </button>

          {dropdownOpen && (
            <>
              <div
                className="wails-no-drag fixed inset-0 z-40"
                onClick={() => setDropdownOpen(false)}
              />
              <div className="wails-no-drag absolute left-0 mt-1 w-80 max-w-[calc(100vw-1.5rem)] bg-neutral-900 border border-neutral-700 rounded-md shadow-xl py-1 z-50">
                {installations.map((inst) => (
                  <button
                    key={inst.id}
                    onClick={() => {
                      onSelectInstallation(inst.id);
                      setDropdownOpen(false);
                    }}
                    className={`w-full px-3 py-2 text-left flex items-start justify-between hover:bg-neutral-800 transition-colors ${
                      inst.id === activeInstallationId ? 'bg-neutral-800/50' : ''
                    } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
                  >
                    <div className="truncate pr-2">
                      <div className="flex items-center gap-1.5 font-medium text-neutral-200 text-xs truncate">
                        <span>{inst.label}</span>
                        <span className="text-[10px] text-neutral-400 font-mono">
                          {inst.mas_version}
                        </span>
                      </div>
                      <div className="text-[10px] text-neutral-500 font-mono truncate mt-0.5">
                        {inst.path_hint}
                      </div>
                    </div>
                    {inst.id === activeInstallationId && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    )}
                  </button>
                ))}
                <div className="border-t border-neutral-800 mt-1 pt-1 px-1">
                  <button
                    onClick={() => {
                      setDropdownOpen(false);
                      onOpenInstancesView();
                    }}
                    className="w-full text-left px-2.5 py-1.5 text-xs text-emerald-400 hover:bg-neutral-800 rounded flex items-center gap-1.5 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    <FolderGit2 className="w-3.5 h-3.5" />
                    <span>{t('titleBar.addOrRegrant')}</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
        {!isAndroid && (
          <button
            onClick={() => void onLaunchGame()}
            disabled={launchDisabled}
            className={`wails-no-drag flex h-[26px] shrink-0 items-center gap-1.5 rounded border px-2.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed ${
              launchDisabled
                ? 'border-neutral-700 bg-neutral-800 text-neutral-500'
                : 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-600'
            } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
            title={launchTitle}
            aria-label={
              isLaunchingGame
                ? t('titleBar.launchingShort')
                : launchBlockedByTransaction
                  ? t('titleBar.launchUnavailable')
                  : t('titleBar.launchGame')
            }
          >
            {launchBlockedByTransaction ? <Lock className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{isLaunchingGame ? t('titleBar.launchingEllipsis') : t('titleBar.launchGame')}</span>
          </button>
        )}
      </div>

      {/* Middle zone: Real-time Guards & Indicators — 空闲且实例有效时整块不渲染 */}
      {(!activeInst.is_valid || isGameRunning || isTransactionActive) && (
        <div className="hidden xl:flex items-center gap-3">
          {/* Instance Validity Guard */}
          {!activeInst.is_valid && (
            <div className="flex items-center gap-1.5 text-amber-400 text-[11px]">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{t('titleBar.masUnverified')}</span>
            </div>
          )}
          {/* Transaction Guard — 灰掉的启动按钮在这里说明原因 */}
          {isTransactionActive && activeInst.is_valid && (
            <div
              className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-sky-950/70 border border-sky-800/80 text-sky-300"
              title={t('titleBar.busyTooltip')}
            >
              <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin" />
              <span className="font-medium text-[11px]">{t('titleBar.busyBadge')}</span>
            </div>
          )}
          {/* Game Process Guard */}
          {isGameRunning && (
            <div
              className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-amber-950/70 border border-amber-800/80 text-amber-300"
              title={t('titleBar.runningTooltip')}
            >
              <Lock className="w-3.5 h-3.5 text-amber-400 animate-pulse" />
              <span className="font-medium text-[11px]">{t('titleBar.runningBadge')}</span>
            </div>
          )}
        </div>
      )}

      {/* Right zone: Window Controls */}
      <div className="flex items-center">
        {!isAndroid && (
          <div className="wails-no-drag flex items-center">
            <button
              type="button"
              onClick={handleMinimise}
              className="w-8 h-8 flex items-center justify-center text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              title={t('titleBar.minimize')}
              aria-label={t('titleBar.minimize')}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToggleMaximise}
              className="w-8 h-8 flex items-center justify-center text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              title={isMaximised ? t('titleBar.restore') : t('titleBar.maximize')}
              aria-label={isMaximised ? t('titleBar.restore') : t('titleBar.maximize')}
            >
              {isMaximised ? (
                <Copy className="w-3.5 h-3.5 -scale-x-100" />
              ) : (
                <Square className="w-3 h-3" />
              )}
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="w-8 h-8 flex items-center justify-center text-neutral-400 hover:text-white hover:bg-red-600 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              title={t('titleBar.close')}
              aria-label={t('titleBar.close')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
