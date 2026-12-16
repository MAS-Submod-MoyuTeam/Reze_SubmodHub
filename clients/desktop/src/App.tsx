import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Events } from '@wailsio/runtime';
import { mapPlanPreview } from './planPreview';
import { loadInstalledFiles } from './installedFiles';
import { applyIntegrityResults, resolveHasUpdate, resolveItemIntegrity, summarizeIntegrity } from './modHealth';
import type { IntegrityStatus, IntegrityTotals } from './modHealth';
import { PreviewRepair, fetchRegistrationMatches, openInSystemBrowser } from './wails';
import { DEFAULT_MOD_PRIORITY, isAllowedNavTab } from './priorityLayers';
import { TitleBar } from './components/TitleBar';
import { Sidebar, ActiveTab } from './components/Sidebar';
import { CatalogView } from './components/CatalogView';
import { ModDetailModal } from './components/ModDetailModal';
import { PlanPreviewModal } from './components/PlanPreviewModal';
import { InstalledView } from './components/InstalledView';
import { PriorityLayersView } from './components/PriorityLayersView';
import { OperationsView } from './components/OperationsView';
import { InstancesView } from './components/InstancesView';
import { ToolboxView } from './components/ToolboxView';
import type { ZipSubmodPreview } from './toolbox/registry';
import { AdoptModal } from './components/AdoptModal';
import { FileInspectModal } from './components/FileInspectModal';
import { AppUpdateModal } from './components/AppUpdateModal';
import {
  isSuggestedUpdateDismissed,
  readSuggestedUpdate,
  rememberSuggestedUpdateDismissed,
} from './suggestedUpdate';
import { ExecutionProgressBar } from './components/ExecutionProgressBar';
import { IntegrityVerifyProgressBar } from './components/IntegrityVerifyProgressBar';
import { InstanceSwitchOverlay } from './components/InstanceSwitchOverlay';
import { ExecutionCoordinator } from './executionCoordinator';
import { describeLaunchFailure, hasInProgressTransaction, isTransactionInProgressError } from './launchGuard';
import { describeScanFailure } from './scanErrors';
import { StorageAccessBanner } from './components/StorageAccessBanner';
import { MobileNavBar } from './components/MobileNavBar';
import { ExternalLinkConfirm } from './components/ExternalLinkConfirm';
import { useExternalLinkGuard } from './useExternalLinkGuard';
import type { ExternalTarget } from './externalLink';
import { ShareLinkPrompt } from './components/ShareLinkPrompt';
import { describeLinkedMod, resolveDeepLinkMod, shouldPromptClipboardLink } from './modLink';
import { modIDFromLink } from '../../../ui/mod-link';
import {
  isInstanceAuthorized,
  reconcileInstanceState,
  subscribeStorageStateChanged,
  type InstanceSyncReason,
} from './storagePermissionSync';
import { fetchPublishedCatalog, fetchVerifiedArchive, type DownloadProgress } from '../../../ui/catalog-api';
import { fetchLinkedMod, toModSummary } from './catalogMod';
import { AddMASInstance, StageArchive, GetStageProgress, CancelStage, ReleaseArchive, PreviewArchive, PreviewAdopt, PreviewUninstall, ExecutePlan, BrowseMASDirectory, ListMASInstances, ListInstalledArchives, ListInstalledModFiles, RemoveMASInstance, LaunchMASInstance, ScanLocalSubmods, ScanInstalledSpritepacks, CreateSpriteGift, DeleteSpritepack, SelectMASInstance, SetMASRoot, ListOperations, GetOperation, RollbackOperation, normalizeSpriteSetIDs, LocalSubmod, MASInstancesState, Spritepack, InstalledArchive, GetAndroidStorageAccess, RequestAndroidStorageAccess, ConfirmAppUpdateStartup, CheckForAppUpdate, DownloadAppUpdate, CancelAppUpdate, GetAppUpdateStatus, InstallAppUpdate, OpenAppUpdateSettings, isAndroid, isBrowserMode, TakePendingModLink, ClipboardModLink, DeepLinkEventName, AppForegroundEventName, TakeNativeDeepLinkURL } from './wails';
import { createInstalledLoadCoordinator, LoadingStatus } from './installedLoading';
import { getPlanActionText, resolveModInstallationId, describeExecutionError } from './planExecution';
import {
  Installation,
  ModSummary,
  InstalledItem,
  Operation,
  Plan,
  PlanChange,
  ExecutionSession,
  SpriteSelectionPlanContext,
  AppUpdateState,
} from './types/client';

import { AnimatePresence, m } from './components/Motion';
import { useI18n } from './i18n';
import { toastVariants } from '../../../ui/motion-presets';

/**
 * 客户端读服务端的 API 根。`import.meta.env` 在 Node 测试里不存在，
 * 读法必须能容忍它缺席（与 ModDetailModal / CatalogView 一致）。
 */
function apiRoot(): string {
  return `${((((import.meta as any).env?.VITE_API_BASE_URL as string | undefined) || '').replace(/\/$/, ''))}/api/v1`;
}

const UNVERIFIED_INSTALLATION: Installation = {
  id: 'unverified',
  label: '',
  platform: 'windows',
  path_hint: '',
  permission_state: 'pending',
  mas_version: '',
  is_valid: false,
  is_running: false,
  disk_available_bytes: null,
  disk_total_bytes: null,
  last_validated_at: '',
};

/**
 * 真实 MAS 进程检测尚未接入。安装/应用计划依赖这个值做写操作锁，
 * 具名保留而不是内联 `false`，这样守卫在源码里始终是「活」的，
 * 检测落地时只需换成原生层推送的状态，调用点无需改动。
 */
const MAS_GAME_PROCESS_DETECTED = false;

/**
 * 切换实例会整体替换屏幕上的数据。覆盖层文字固定下来，让用户知道冻结期间在读哪个实例，
 * 而不是看到一次没有说明的卡顿。
 */
/**
 * 冻结上限：实例级读取正常都在几百毫秒内结束。这个上限只在原生调用或未收纳模组的
 * 商店匹配请求卡死时兜底，让窗口退回各视图自己的加载/错误状态，而不是被永久冻结。
 */
const INSTANCE_SWITCH_DEADLINE_MS = 15000;

/** 等待一组实例级读取落定；超过上限就放弃等待，由各视图自己说明还没读到什么。 */
function settleAllWithDeadline(pending: Promise<unknown>[], deadlineMs: number): Promise<void> {
  if (pending.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, deadlineMs);
    void Promise.allSettled(pending).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

interface InstanceSwitchStatus {
  title: string;
  detail: string;
}

/** 提示分的只有两种语气：普通结果与需要用户注意的坏消息。 */
type ToastTone = 'info' | 'warn';

export default function App() {
  const { t, resolve } = useI18n();
  // 实例切换的进度文案在两个入口共用，只在这里取一次。
  const instanceSwitchDetail = t('app.instanceSwitchDetail');

  // Installations
  const [installations, setInstallations] = useState<Installation[]>([UNVERIFIED_INSTALLATION]);
  const [activeInstallationId, setActiveInstallationId] = useState<string>('unverified');
  const activeInstallationIdRef = useRef(activeInstallationId);
  activeInstallationIdRef.current = activeInstallationId;

  // Navigation
  const [activeTab, setActiveTab] = useState<ActiveTab>('catalog');

  // 实例切换期间冻结整个窗口：切换没结束前屏幕上的模组/精灵包/事务都属于旧实例。
  const [instanceSwitch, setInstanceSwitch] = useState<InstanceSwitchStatus | null>(null);
  const instanceSwitchRequestRef = useRef(0);

  // Catalog and Installed Data
  const [catalogMods, setCatalogMods] = useState<ModSummary[]>([]);
  const catalogModsRef = useRef<ModSummary[]>([]);
  const [installedMods, setInstalledMods] = useState<InstalledItem[]>([]);
  const [spritepacks, setSpritepacks] = useState<Spritepack[]>([]);
  const [operations, setOperations] = useState<Operation[]>([]);
  // 回滚本身也是写事务：回滚进行中同样不允许启动游戏，而它要回滚的事务可能已是
  // 终态（recoverable / needs_manual_recovery），不能只靠 operations 判断。
  const [rollbackInFlight, setRollbackInFlight] = useState<string[]>([]);

  // Execution session coordinator
  const [executionSession, setExecutionSession] = useState<ExecutionSession | null>(null);
  const executionCoordinatorRef = useRef<ExecutionCoordinator | null>(null);
  if (!executionCoordinatorRef.current) {
    executionCoordinatorRef.current = new ExecutionCoordinator({
      activeInstanceId: () => activeInstallationIdRef.current,
      onSessionChange: (session) => setExecutionSession(session),
      onOperationsChange: (updater) => setOperations(updater),
      getOperation: (opId) => GetOperation(opId),
      t,
    });
  }

  useEffect(() => {
    return () => {
      executionCoordinatorRef.current?.stopPolling();
    };
  }, []);

  // 任意事务进行时（计划已确认 / 正在应用 / 正在回滚），启动游戏入口必须禁用：
  // 这段时间 game/ 下的文件正在被替换或还原，Ren'Py 启动会同时读写同一批文件。
  // 后端 LaunchMASInstance 按 journal 独立复核，不依赖这里的前端判断。
  const isTransactionActive = hasInProgressTransaction(operations) || rollbackInFlight.length > 0;

  // Installed scan loading state
  const loadCoordinatorRef = useRef(createInstalledLoadCoordinator());
  const operationsRequestIdRef = useRef(0);
  // 事务列表读取失败要可见，但轮询/切换实例会重复触发，只提示一次直到下一次成功。
  const operationsErrorShownRef = useRef(false);
  const [modsLoadingStatus, setModsLoadingStatus] = useState<LoadingStatus>('idle');
  const [modsError, setModsError] = useState<string | null>(null);
  const [isModsInitialLoading, setIsModsInitialLoading] = useState(false);
  const [isModsRefreshing, setIsModsRefreshing] = useState(false);

  const [spritepacksLoadingStatus, setSpritepacksLoadingStatus] = useState<LoadingStatus>('idle');
  const [spritepacksError, setSpritepacksError] = useState<string | null>(null);
  const [isSpritepacksInitialLoading, setIsSpritepacksInitialLoading] = useState(false);
  const [isSpritepacksRefreshing, setIsSpritepacksRefreshing] = useState(false);

  const updateCoordinatorUIState = () => {
    const coordinator = loadCoordinatorRef.current;
    setModsLoadingStatus(coordinator.getModsStatus());
    setModsError(coordinator.getModsError());
    setIsModsInitialLoading(coordinator.isModsInitialLoading());
    setIsModsRefreshing(coordinator.isModsRefreshing());

    setSpritepacksLoadingStatus(coordinator.getSpritepacksStatus());
    setSpritepacksError(coordinator.getSpritepacksError());
    setIsSpritepacksInitialLoading(coordinator.isSpritepacksInitialLoading());
    setIsSpritepacksRefreshing(coordinator.isSpritepacksRefreshing());
  };

  // App auto-update state
  const [isAppUpdateOpen, setIsAppUpdateOpen] = useState(false);
  // 建议更新命中的目标版本：只用来「同一个目标别再自动弹第二次」。窗口本身保持
  // 自更新的正常状态，不显示特殊标记——建议更新只决定要不要替用户打开它。
  const [suggestedUpdateTarget, setSuggestedUpdateTarget] = useState<string | null>(null);
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateState>({
    status: 'idle',
    current_version: __APP_VERSION__,
    download_progress: 0,
    downloaded_bytes: 0,
    total_bytes: 0,
    can_install: false,
    requires_user_action: false,
    requires_install_permission: false,
  });
  const appUpdateRequestRef = useRef(0);
  const appUpdatePollRef = useRef(false);
  const appUpdateStartupRef = useRef(false);
  const appUpdateInstallRef = useRef(false);

  const pollAppUpdate = async () => {
    if (appUpdatePollRef.current || appUpdateInstallRef.current) return;
    appUpdatePollRef.current = true;
    const request = appUpdateRequestRef.current;
    try {
      const state = await GetAppUpdateStatus();
      if (state && request === appUpdateRequestRef.current) {
        setAppUpdateState((prev) => ({ ...prev, error: undefined, ...state }));
      }
    } catch {
      // Keep the last known state; the next poll or foreground event retries.
    } finally {
      appUpdatePollRef.current = false;
    }
  };

  useEffect(() => {
    if (!['downloading', 'verifying', 'awaiting_user'].includes(appUpdateState.status)) return;
    const timer = setInterval(pollAppUpdate, 500);
    return () => clearInterval(timer);
  }, [appUpdateState.status]);

  useEffect(() => {
    const onFocus = () => { void pollAppUpdate(); };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void pollAppUpdate();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (isAppUpdateOpen) void pollAppUpdate();
  }, [isAppUpdateOpen]);

  const handleCheckAppUpdate = async () => {
    const request = ++appUpdateRequestRef.current;
    setAppUpdateState((prev) => ({ ...prev, status: 'checking', error: undefined }));
    try {
      const state = await CheckForAppUpdate();
      if (request !== appUpdateRequestRef.current) return;
      ++appUpdateRequestRef.current;
      setAppUpdateState((prev) => ({ ...prev, error: undefined, ...state }));
    } catch (err: any) {
      if (request !== appUpdateRequestRef.current) return;
      ++appUpdateRequestRef.current;
      setAppUpdateState((prev) => ({
        ...prev,
        status: 'failed',
        error: err?.message || t('app.checkUpdateFailed'),
      }));
    }
  };

  const handleDownloadAppUpdate = async () => {
    const request = ++appUpdateRequestRef.current;
    // Immediately show downloading state to prevent UI freeze/race
    setAppUpdateState((prev) => ({ ...prev, status: 'downloading', error: undefined }));
    try {
      const state = await DownloadAppUpdate();
      if (request !== appUpdateRequestRef.current) return;
      ++appUpdateRequestRef.current;
      setAppUpdateState((prev) => ({ ...prev, error: undefined, ...state }));
      // Ensure immediate status poll
      void pollAppUpdate();
    } catch (err: any) {
      if (request !== appUpdateRequestRef.current) return;
      ++appUpdateRequestRef.current;
      setAppUpdateState((prev) => ({
        ...prev,
        status: 'failed',
        error: err?.message || t('app.startDownloadFailed'),
      }));
    }
  };

  const handleCancelAppUpdate = async () => {
    const request = ++appUpdateRequestRef.current;
    try {
      const state = await CancelAppUpdate();
      if (request !== appUpdateRequestRef.current) return;
      ++appUpdateRequestRef.current;
      setAppUpdateState((prev) => ({ ...prev, error: undefined, ...state }));
    } catch {
      if (request !== appUpdateRequestRef.current) return;
      ++appUpdateRequestRef.current;
      // Reconcile with the backend if the cancellation response was lost.
      void pollAppUpdate();
    }
  };

  const handleInstallAppUpdate = async () => {
    if (appUpdateInstallRef.current || appUpdateState.status !== 'ready') return;
    appUpdateInstallRef.current = true;
    ++appUpdateRequestRef.current;
    setAppUpdateState((prev) => ({ ...prev, status: 'installing', error: undefined }));
    try {
      const state = await InstallAppUpdate();
      setAppUpdateState((prev) => ({ ...prev, error: undefined, ...state }));
    } catch (err: any) {
      // The backend releases its claim on failure and remains authoritative.
      try {
        const state = await GetAppUpdateStatus();
        setAppUpdateState((prev) => ({ ...prev, ...state, error: err?.message || t('app.installUpdateFailed') }));
      } catch {
        setAppUpdateState((prev) => ({ ...prev, status: 'ready', error: err?.message || t('app.installUpdateFailedRetry') }));
      }
    } finally {
      appUpdateInstallRef.current = false;
    }
  };

  const handleOpenAppUpdateSettings = async () => {
    try {
      await OpenAppUpdateSettings();
    } catch {
      // Ignore
    }
  };

  /** 关闭自更新窗口：建议更新自动弹出的那次，记住目标版本，下次不再自动弹。 */
  const handleCloseAppUpdate = () => {
    setIsAppUpdateOpen(false);
    if (suggestedUpdateTarget) {
      rememberSuggestedUpdateDismissed(suggestedUpdateTarget);
      setSuggestedUpdateTarget(null);
    }
  };

  // States & Scenario Simulation
  const isAndroidDevice = isAndroid();
  const [storageState, setStorageState] = useState<'granted' | 'denied' | 'unsupported' | 'error' | string>('pending');
  const [isStorageRefreshing, setIsStorageRefreshing] = useState(false);

  // 外部网站：客户端不自己渲染，也绝不能让 WebView 整页导航过去——那会把整棵界面
  // 连同自绘标题栏一起换掉，事后补不回来。点链接先排队等确认，确认后交给系统浏览器。
  const [pendingExternal, setPendingExternal] = useState<ExternalTarget | null>(null);
  useExternalLinkGuard(setPendingExternal);

  const checkStoragePermission = async () => {
    if (!isAndroidDevice) return;
    setIsStorageRefreshing(true);
    try {
      const res = await GetAndroidStorageAccess();
      setStorageState(res.state);
      const state = await ListMASInstances();
      refreshInstanceState(state as MASInstancesState);
    } catch {
      setStorageState('error');
      try {
        const state = await ListMASInstances();
        refreshInstanceState(state as MASInstancesState);
      } catch {
        // ignore
      }
    } finally {
      setIsStorageRefreshing(false);
    }
  };

  const handleRequestStorageAccess = async () => {
    try {
      const res = await RequestAndroidStorageAccess();
      if (!res.opened) {
        showToast(t('app.openSettingsFailed'));
      }
    } catch (e) {
      showToast(t('app.openSettingsFailedDetail', { error: String(e) }));
    }
  };

  useEffect(() => {
    if (isAndroidDevice) {
      void checkStoragePermission();
      const onFocus = () => { void checkStoragePermission(); };
      window.addEventListener('focus', onFocus);
      const unsubscribeStorage = subscribeStorageStateChanged(() => {
        void checkStoragePermission();
      });
      return () => {
        window.removeEventListener('focus', onFocus);
        unsubscribeStorage();
      };
    }
  }, [isAndroidDevice]);

  // MAS 进程检测尚未接入，这里恒为 false；显式标注 boolean，避免守卫被当成字面量死代码。
  const isGameRunning: boolean = MAS_GAME_PROCESS_DETECTED;
  // 这个标志唯一的含义是「目录请求在飞」，首屏也归它管：挂载 effect 的第一件事就是发请求，
  // 所以初值必须是 true，否则第一帧会在真实目录到达前先摆出「未找到符合条件的模组」这句结论。
  const [isRefreshing, setIsRefreshing] = useState<boolean>(true);
  // 目录失败必须可见：没有离线快照，失败要显示页面级失败态，不能退化成「空目录」。
  const [catalogError, setCatalogError] = useState<string | null>(null);
  // 「目录到手过」是独立于「目录里有几条」的事实：一个真的空目录也算加载完成。
  // 缺了它，深链就只能靠「条数不为零」猜加载状态，空目录时永远猜不出结论。
  // state 负责让等待中的深链重跑，ref 供回调当场读到最新值。
  const [catalogEverLoaded, setCatalogEverLoaded] = useState<boolean>(false);
  const catalogEverLoadedRef = useRef<boolean>(false);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  // 校验进度：逐模组取账本清单是前端循环，没有后端 session，只能自己计数喂顶部横条。
  const [verifyProgress, setVerifyProgress] = useState<{ done: number; total: number; currentTitle: string } | null>(null);
  const [isDownloadingArchive, setIsDownloadingArchive] = useState(false);
  const [archiveProgress, setArchiveProgress] = useState<DownloadProgress | null>(null);
  const [transferTitle, setTransferTitle] = useState<string | null>(null);
  const [installStage, setInstallStage] = useState<'preparing' | 'installing' | null>(null);
  const installingRef = useRef(false);
  const [installingModId, setInstallingModId] = useState<string | null>(null);
  const [isLaunchingGame, setIsLaunchingGame] = useState(false);

  // Modals
  const [selectedModDetail, setSelectedModDetail] = useState<ModSummary | null>(null);
  const [currentPlan, setCurrentPlan] = useState<Plan | null>(null);
  const [adoptTarget, setAdoptTarget] = useState<InstalledItem | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InstalledItem | null>(null);

  // Toast / System notice
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  // 只保留「什么时候移除」这一个计时器；退场动画由 AnimatePresence 负责，
  // 它会在节点被移除后继续播完再真正卸载。
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (message: string, tone: ToastTone = 'info') => {
    // 新提示必须完整显示，不能被上一条的计时器提前清掉，也不能继承上一条的退场状态。
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast({ message, tone });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 3500);
  };

  /**
   * 拉取公开目录。返回本次真实拿到的目录（失败返回 null），
   * 并在拿到结果的同一刻同步 `catalogModsRef`——否则后续「刷新后立即比对」会用到旧目录，
   * 因为 ref 原本只在下一次渲染的 effect 里才更新。
   */
  const loadCatalog = async (): Promise<ModSummary[] | null> => {
    setIsRefreshing(true);
    setCatalogError(null);
    try {
      const base = `${(import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')}/api/v1`;
      const entries = await fetchPublishedCatalog(base);
      const mapped: ModSummary[] = entries.map((entry) => toModSummary(entry, t('app.unknownAuthor')));
      catalogModsRef.current = mapped;
      setCatalogMods(mapped);
      catalogEverLoadedRef.current = true;
      setCatalogEverLoaded(true);
      return mapped;
    } catch (error) {
      // 保留上一次成功的数据，同时把失败暴露出来（页面级失败态 + 提示）。
      const detail = error instanceof Error ? error.message : 'unknown_error';
      setCatalogError(detail);
      showToast(t('app.catalogLoadFailed', { detail }), 'warn');
      return null;
    } finally {
      setIsRefreshing(false);
    }
  };

  const scanLocalSubmods = async (targetInstanceId?: string, options?: { forced?: boolean }): Promise<InstalledItem[] | null> => {
    const instId = targetInstanceId || activeInstallationIdRef.current;
    if (!instId || instId === 'unverified') return null;
    if (instId !== activeInstallationIdRef.current) return null;
    const token = await loadCoordinatorRef.current.waitForModsScan(instId, options);
    if (!token) return null;
    updateCoordinatorUIState();

    try {
      const [local, receipts] = await Promise.all([ScanLocalSubmods(), ListInstalledArchives()]) as [LocalSubmod[], InstalledArchive[]];
      if (activeInstallationIdRef.current !== instId) return null;
      const catalog = catalogModsRef.current.length > 0 ? catalogModsRef.current : catalogMods;
      const catalogMap = new Map(catalog.map((item) => [item.id, item]));
      const managed: InstalledItem[] = receipts.map((receipt) => {
        const catMod = catalogMap.get(receipt.mod_id);
        const authorName = receipt.author || catMod?.author?.display_name || t('app.unknownAuthor');
        return {
          mod_id: receipt.mod_id, installation_id: receipt.operation_id || receipt.mod_id, title: receipt.title, summary: { zh: t('app.installedViaHub') },
          author_name: authorName, category: (receipt.category as any) || catMod?.category || 'submod', installed_version: receipt.version,
          installed_version_id: receipt.version_id, latest_version: catMod?.latest_version || receipt.version,
          latest_version_id: catMod?.latest_version_id || receipt.version_id,
          // 更新标记只能来自「本地已装版本 vs 目录最新版本」的真实比较，不能写死也不能臆断。
          has_update: resolveHasUpdate({
            installedVersionId: receipt.version_id,
            installedVersion: receipt.version,
            latestVersionId: catMod?.latest_version_id,
            latestVersion: catMod?.latest_version,
          }),
          priority: receipt.priority ?? 0,
          is_managed: true, files_count: receipt.files, size_bytes: receipt.size_bytes,
          installed_at: receipt.installed_at ? new Date(receipt.installed_at).toISOString() : new Date().toISOString(), sha256: receipt.sha256,
          integrity_status: 'unknown', managed_operation_id: receipt.operation_id,
          sprite_set_ids: receipt.sprite_set_ids,
          sprite_selection_hash: receipt.sprite_selection_hash,
          selected_sprite_set_count: receipt.selected_sprite_set_count,
        };
      });
      // Do not filter out unmanaged items by directory name; the backend already excludes managed files individually.
      const unmanaged: InstalledItem[] = local.map((item) => ({
        mod_id: `local:${item.directory || item.id || 'scattered'}`,
        title: item.name || item.directory || t('app.strayScript'),
        summary: { zh: t('app.localSubmodDetected') },
        author_name: item.author || t('app.unknownAuthorLocal'), category: 'submod',
        installed_version: item.version || t('app.notDeclared'), installed_version_id: '',
        latest_version: t('app.notAdopted'), latest_version_id: '', has_update: false,
        priority: 0, is_managed: false, files_count: (item.files || []).length,
        size_bytes: (item.files || []).reduce((sum, file) => sum + file.size, 0),
        installed_at: new Date().toISOString(), sha256: item.files?.[0]?.sha256 || '',
        unmanaged_paths: (item.files || []).map((file) => file.path),
        // 引擎编译产物由同目录脚本生成，收纳时只登记脚本。
        derived_sources: (item.files || []).reduce<Record<string, string>>((acc, file) => {
          if (file.derived_from) acc[file.path] = file.derived_from;
          return acc;
        }, {}),
        submod_dir_name: item.directory,
        scan_item_id: item.id || item.directory,
        registrations: item.registrations || [],
        managed_owners: item.managed_owners,
        warnings: item.warnings,
        incomplete: item.incomplete,
        integrity_status: 'unknown',
      }));

      // Try matching unmanaged registrations with store
      const distinctNames = Array.from(new Set(
        unmanaged.flatMap(u => (u.registrations || []).filter(r => !r.unknown && r.name).map(r => r.name))
      ));
      if (distinctNames.length > 0) {
        try {
          const apiBase = `${(import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')}/api/v1`;
          const resp = await fetchRegistrationMatches(distinctNames, apiBase);
          if (resp.ok) {
            const data = await resp.json();
            const matchMap = new Map<string, { status: 'matched' | 'ambiguous' | 'no_match'; candidates: any[] }>();
            for (const res of data.results || []) {
              matchMap.set(res.name, res);
            }
            for (const u of unmanaged) {
              const allRegs = u.registrations || [];
              const validRegs = allRegs.filter(r => !r.unknown && r.name);
              const hasUnknownReg = allRegs.some(r => r.unknown);
              const distinctRegNames = Array.from(new Set(validRegs.map(r => r.name)));

              // If scan was incomplete or there are unknown registrations or multiple distinct registration names in the item,
              // it cannot be automatically treated as a single clear match.
              if (u.incomplete || hasUnknownReg || distinctRegNames.length !== 1) {
                // Collect candidates across all registrations for user advisory review, but mark as ambiguous or no_match
                const combinedCandidates: any[] = [];
                const seenCandidateIds = new Set<string>();
                for (const reg of validRegs) {
                  const match = matchMap.get(reg.name);
                  if (match && match.candidates) {
                    for (const cand of match.candidates) {
                      if (!seenCandidateIds.has(cand.mod_id)) {
                        seenCandidateIds.add(cand.mod_id);
                        combinedCandidates.push(cand);
                      }
                    }
                  }
                }
                if (combinedCandidates.length > 0) {
                  u.match_status = 'ambiguous';
                  u.match_candidates = combinedCandidates;
                } else {
                  u.match_status = 'no_match';
                  u.match_candidates = [];
                }
              } else {
                // Exactly 1 distinct known registration name without unknowns/incomplete
                const match = matchMap.get(distinctRegNames[0]);
                if (match) {
                  u.match_status = match.status;
                  u.match_candidates = match.candidates;
                }
              }
            }
          }
        } catch {
          // Store match is advisory and non-blocking
        }
      }

      const combined = [...managed, ...unmanaged];
      if (!loadCoordinatorRef.current.completeModsScan(token, combined)) return null;
      setInstalledMods(combined);
      return combined;
    } catch (error) {
      if (activeInstallationIdRef.current !== instId) return null;
      // 账本错误在错误码表里有专门的文案要求（给出路径、说明不可自愈），
      // 这里同时喂给内联错误态和 toast，避免两处显示不同的话术。
      const msg = describeScanFailure(error instanceof Error ? error.message : String(error), t);
      if (loadCoordinatorRef.current.failModsScan(token, msg)) {
        showToast(t('app.localScanFailed', { error: msg }), 'warn');
      }
      return null;
    } finally {
      updateCoordinatorUIState();
    }
  };

  const refreshSpritepacks = async (targetInstanceId?: string, options?: { forced?: boolean }) => {
    const instId = targetInstanceId || activeInstallationIdRef.current;
    if (!instId || instId === 'unverified') return;
    if (instId !== activeInstallationIdRef.current) return;
    const token = await loadCoordinatorRef.current.waitForSpritepacksScan(instId, options);
    if (!token) return;
    updateCoordinatorUIState();

    try {
      const items = (await ScanInstalledSpritepacks()) as Spritepack[];
      if (activeInstallationIdRef.current !== instId) return;
      if (loadCoordinatorRef.current.completeSpritepacksScan(token, items)) {
        setSpritepacks(items || []);
      }
    } catch (error) {
      if (activeInstallationIdRef.current !== instId) return;
      const msg = error instanceof Error ? error.message : String(error);
      if (loadCoordinatorRef.current.failSpritepacksScan(token, msg)) {
        showToast(t('app.spritepackScanFailed', { error: msg }));
      }
    } finally {
      updateCoordinatorUIState();
    }
  };

  const activeInstanceAuthorizedRef = useRef<boolean>(false);

  const refreshOperations = async (expectedInstId?: string) => {
    const targetInstId = expectedInstId ?? activeInstallationIdRef.current;
    // 事务属于具体实例：和本地模组/精灵包扫描同一个前置条件。没有已验证的活动实例时，
    // 后端只能拒绝读取（invalid_mas_root / permission_lost），那不是事务读取失败，
    // 而是实例尚未就绪；这种情况由实例视图的诊断负责说明。
    if (!targetInstId || targetInstId === 'unverified' || !activeInstanceAuthorizedRef.current) return;
    const reqId = ++operationsRequestIdRef.current;
    try {
      const ops = await ListOperations();
      if (reqId !== operationsRequestIdRef.current || (targetInstId && activeInstallationIdRef.current !== targetInstId)) {
        return;
      }
      // 空列表就是空列表：null→[] 的归一在 wails.ts 的桥接层，浏览器模式也不注入
      // 编造的事务历史。
      setOperations(ops);
      operationsErrorShownRef.current = false;
    } catch (error) {
      // 保留上一次已知状态，但必须让用户知道屏幕上是旧数据。
      if (reqId !== operationsRequestIdRef.current || (targetInstId && activeInstallationIdRef.current !== targetInstId)) {
        return;
      }
      if (!operationsErrorShownRef.current) {
        operationsErrorShownRef.current = true;
        const detail = error instanceof Error ? error.message : String(error);
        showToast(t('app.operationsLoadFailed', { detail }), 'warn');
      }
    }
  };

  /**
   * 把后端返回的实例状态落到界面上，并返回这一轮实例级读取（模组/精灵包/事务）的 Promise。
   * 调用方通常可以忽略返回值；实例切换需要它们来决定冻结何时解除。
   */
  const syncInstances = (
    state: MASInstancesState,
    options?: { reason?: InstanceSyncReason; forceReset?: boolean }
  ): Promise<unknown>[] => {
    const prevActiveId = activeInstallationIdRef.current;
    const prevAuthorized = activeInstanceAuthorizedRef.current;
    const nextActiveId = state.active_id || 'unverified';
    const activeItem = state.instances.find((item) => item.id === nextActiveId);
    const nextAuthorized = isInstanceAuthorized(activeItem);

    const reconciliation = reconcileInstanceState({
      currentActiveId: prevActiveId,
      currentAuthorized: prevAuthorized,
      nextActiveId,
      nextAuthorized,
      reason: options?.reason,
      forceReset: options?.forceReset,
    });

    const items: Installation[] = state.instances.map((item) => ({
      id: item.id,
      label: item.label,
      platform: item.id === 'android-mas' || isAndroidDevice ? 'android' : 'windows',
      path_hint: item.root,
      permission_state: item.status.valid && item.status.game_exists ? 'authorized' : 'revoked',
      // 版本来自 game/masrun（MAS 启动时写入）；缺失通常表示还没运行过 MAS，
      // 读取失败时同样留空，两种情况都只能显示「未检测」。
      mas_version: item.status.mas_version || t('app.notDetected'),
      is_valid: item.status.valid && item.status.game_exists,
      is_running: false,
      disk_available_bytes: item.status.available_bytes !== undefined ? item.status.available_bytes : null,
      disk_total_bytes: item.status.total_bytes !== undefined ? item.status.total_bytes : null,
      last_validated_at: new Date().toISOString(),
      diagnostic: item.status.diagnostic,
      diagnostic_detail: item.status.diagnostic_detail,
    }));
    setInstallations(items.length ? items : [UNVERIFIED_INSTALLATION]);
    activeInstallationIdRef.current = nextActiveId;
    setActiveInstallationId(nextActiveId);
    activeInstanceAuthorizedRef.current = nextAuthorized;

    if (reconciliation.shouldResetOperations) {
      executionCoordinatorRef.current?.stopPolling();
      loadCoordinatorRef.current.resetForInstance(nextActiveId);
      updateCoordinatorUIState();
      setInstalledMods([]);
      setSpritepacks([]);
      setAdoptTarget(null);
      setCurrentPlan(null);
    }

    const pending: Promise<unknown>[] = [];
    const modsIdle = loadCoordinatorRef.current.getModsStatus() === 'idle';
    if (reconciliation.shouldTriggerScan || (nextAuthorized && modsIdle && !installingRef.current)) {
      pending.push(scanLocalSubmods(nextActiveId), refreshSpritepacks(nextActiveId), refreshOperations(nextActiveId));
    } else if (reconciliation.shouldResetOperations && nextActiveId !== 'unverified') {
      pending.push(refreshOperations(nextActiveId));
    } else if (!installingRef.current && nextActiveId !== 'unverified') {
      pending.push(refreshOperations(nextActiveId));
    }
    return pending;
  };

  const refreshInstanceState = (state: MASInstancesState) => {
    syncInstances(state, { reason: 'permission_refresh' });
  };

  /**
   * 选择、添加、移除实例都是整屏级别的数据替换：在切换返回且新实例的实例级读取落定之前，
   * 屏幕上仍是旧实例的模组、精灵包与事务。这里让窗口一直冻结到那一步结束，用户看到的
   * 是一次带说明的加载，而不是旧数据逐屏闪成新数据、或在冻结期间误触针对新实例的操作。
   */
  const runInstanceSwitch = async (
    status: InstanceSwitchStatus,
    operation: () => Promise<MASInstancesState>,
    describeFailure: (detail: string) => string,
  ): Promise<boolean> => {
    const request = ++instanceSwitchRequestRef.current;
    setInstanceSwitch(status);
    try {
      const pending = syncInstances(await operation(), { reason: 'switch' });
      await settleAllWithDeadline(pending, INSTANCE_SWITCH_DEADLINE_MS);
      return true;
    } catch (error) {
      showToast(describeFailure(error instanceof Error ? error.message : String(error)), 'warn');
      return false;
    } finally {
      // 重叠的切换请求不能替最新一次解冻，否则界面会在数据还没就绪时恢复。
      if (request === instanceSwitchRequestRef.current) setInstanceSwitch(null);
    }
  };

  // MAS 版本只在 ListMASInstances 时从 game/masrun 读取，而 LaunchMASInstance 启动即返回，
  // 所以首次运行 MAS 后标题栏会一直停在「未检测」。用户从 MAS 切回来时窗口重新获得焦点，
  // 正是重扫实例的时机，顺带刷新磁盘占用与目录诊断。
  // Android 已在 storage_state 事件和焦点回调里重查实例，这里不重复。
  useEffect(() => {
    if (isAndroidDevice) return;
    const onFocus = () => {
      void ListMASInstances().then((state) => refreshInstanceState(state as MASInstancesState)).catch(() => {
        // 后台重扫失败不打扰用户：手动「重新检查」会报出具体错误。
      });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isAndroidDevice]);

  useEffect(() => {
    void loadCatalog();
    void ListMASInstances().then((state) => {
      syncInstances(state as MASInstancesState, { reason: 'init' });
      // This effect runs after React has committed the normal application UI.
      // Remote catalog availability is deliberately not a startup prerequisite.
      return ConfirmAppUpdateStartup();
    }).then(async () => {
      if (appUpdateStartupRef.current) return;
      appUpdateStartupRef.current = true;
      if (appUpdateRequestRef.current === 0) {
        const request = appUpdateRequestRef.current;
        try {
          const state = await GetAppUpdateStatus();
          if (request === appUpdateRequestRef.current) {
            setAppUpdateState((prev) => ({ ...prev, error: undefined, ...state }));
            // Preserve staged updates and all work already owned by the updater.
            if (state.status === 'idle') await handleCheckAppUpdate();
          }
        } catch {
          // Startup update discovery is optional; manual checks remain available.
        }
      }
      // 建议更新：判定已经在启动守卫里做完（它读的就是 /api/v1/client-policy）。
      // 命中时打开的就是普通自更新窗口；同一目标版本被关掉过就不再自动弹。
      const suggestion = readSuggestedUpdate();
      if (!suggestion || isSuggestedUpdateDismissed(suggestion.target)) return;
      setSuggestedUpdateTarget(suggestion.target);
      setIsAppUpdateOpen(true);
    }).catch((error) => showToast(t('app.startupInitFailed', { error: String(error) })));
  }, []);

  useEffect(() => {
    catalogModsRef.current = catalogMods;
    if (catalogMods.length === 0) return;
    setInstalledMods((prev) => {
      let changed = false;
      const catMap = new Map(catalogMods.map((m) => [m.id, m]));
      const next = prev.map((item) => {
        const catMod = catMap.get(item.mod_id);
        if (!catMod) return item;
        const author = catMod.author?.display_name;
        if (author && (item.author_name === t('app.unknownAuthor') || item.author_name === t('app.signedAuthor') || item.author_name === t('app.localInstallRecord') || !item.author_name)) {
          changed = true;
          return { ...item, author_name: author };
        }
        return item;
      });
      return changed ? next : prev;
    });
  }, [catalogMods]);

  // ---- 深链与分享链接 ------------------------------------------------
  // 详情需要完整 ModSummary：只有一个 id 的对象会一路流进安装链路，标题、版本、
  // 平台全是假的。所以深链先只记 id，等目录到手再解析成真实对象。
  const [pendingDeepLinkModID, setPendingDeepLinkModID] = useState<string | null>(null);
  const [clipboardPrompt, setClipboardPrompt] = useState<{ modID: string } | null>(null);
  const lastPromptedClipboardRef = useRef<string | null>(null);
  const clipboardPromptRef = useRef<{ modID: string } | null>(null);
  clipboardPromptRef.current = clipboardPrompt;
  const openDetailModIDRef = useRef<string | null>(null);
  openDetailModIDRef.current = selectedModDetail?.id ?? null;
  // 已经对哪条深链解释过「目录没加载出来」：刷新仍失败会让上面的 effect 重跑，
  // 不该每跑一次就再弹一条同样的提示。
  const deepLinkNoticeRef = useRef<string | null>(null);

  /**
   * 深链落地：目录里有就打开详情；目录里没有时按 id 再问一次服务端。
   *
   * 「登录后可见」的模组对匿名客户端不进目录——它能被看到的唯一方式是这条链接
   * 本身（Web 的「在客户端中打开」或复制分享链接）。所以「不在目录里」不再等于
   * 「已下架」：详情接口保留 unlisted 语义，按 id 仍然可读，取不到才算失效。
   */
  const applyDeepLinkModID = useCallback((modID: string) => {
    const resolution = resolveDeepLinkMod(modID, catalogModsRef.current, {
      catalogLoaded: catalogEverLoadedRef.current,
    });
    if (resolution.kind === 'open') {
      deepLinkNoticeRef.current = null;
      setActiveTab('catalog');
      setSelectedModDetail(resolution.mod);
      return;
    }
    if (resolution.kind === 'missing') {
      deepLinkNoticeRef.current = null;
      void fetchLinkedMod(modID, apiRoot(), t('app.unknownAuthor')).then((mod) => {
        if (mod) {
          setActiveTab('catalog');
          setSelectedModDetail(mod);
          return;
        }
        showToast(t('app.deepLinkModGone', { id: modID }), 'warn');
      });
      return;
    }
    // 目录还没到：记住它，等目录到手再落地（冷启动时深链先到是常态）。
    setPendingDeepLinkModID(modID);
  }, []);
  /**
   * 深链有三条来路，都在这里收：
   * - 冷启动的启动参数：Go 把它存进 inbox，我们领一次（`TakePendingModLink`）；
   * - 运行中再点一次链接：Go 单实例把它转成事件（`DeepLinkEventName`）；
   * - Android 原生层：它在页面加载完成时交出链接，那时前端可能还没挂载，
   *   所以除了发事件还写进 `window.__submodhubDeepLink`，这里读走即清。
   *
   * 三种都只给出「原始链接或 mod id」，落地统一走 applyDeepLinkModID。
   */
  useEffect(() => {
    if (isBrowserMode()) return;
    const open = (modID: string | null) => { if (modID) applyDeepLinkModID(modID); };

    const off = Events.On(DeepLinkEventName, (event: { data?: { mod_id?: string; url?: string } }) => {
      const payload = event?.data;
      open(payload?.mod_id ?? modIDFromLink(payload?.url));
    });

    // 先读 window 上的兜底，再问 Go 的 inbox：前者是「刚刚发生过的那次点击」，
    // 后者可能包含更早的一次，但两者都只消费一次。
    open(modIDFromLink(TakeNativeDeepLinkURL()));

    let active = true;
    void TakePendingModLink()
      .then((modID) => { if (active) open(modID || null); })
      .catch(() => {
        // 拿不到待领取深链不是用户可见的失败：他只是启动了一次客户端。
      });

    return () => { active = false; off(); };
  }, [applyDeepLinkModID]);

  // 目录到手就重跑一次等着落地的深链。这里守的是「目录到手过」，不是「目录非空」：
  // 空目录同样是结论，深链该被判成「已不在目录中」，而不是无限等待。
  useEffect(() => {
    if (!pendingDeepLinkModID) return;
    if (catalogEverLoaded) {
      const modID = pendingDeepLinkModID;
      deepLinkNoticeRef.current = null;
      setPendingDeepLinkModID(null);
      applyDeepLinkModID(modID);
      return;
    }
    // 目录一次都没成功加载过，而这次请求已经失败收场：不能让用户对着「什么都没发生」
    // 干等。说清这不是链接坏了，同时留着这个 id——刷新目录成功后会自动落地。
    if (!isRefreshing && catalogError && deepLinkNoticeRef.current !== pendingDeepLinkModID) {
      deepLinkNoticeRef.current = pendingDeepLinkModID;
      showToast(
        t('app.deepLinkCatalogNotLoaded', { error: catalogError, id: pendingDeepLinkModID }),
        'warn',
      );
    }
  }, [catalogEverLoaded, isRefreshing, catalogError, pendingDeepLinkModID, applyDeepLinkModID]);

  /**
   * 剪贴板检查：只在「启动后」「窗口重新获得焦点」「应用回到前台」各查一次。
   *
   * 用户的心智是「在浏览器复制链接，切回客户端」，这几个时刻正好覆盖它；
   * 轮询没有意义——Android 10+ 也只有前台应用能读剪贴板。
   *
   * 手机上前两个时刻都不一定成立：切到后台再切回来时，`focus` 与
   * `visibilitychange` 是否触发取决于 WebView 有没有被 pause，不可依赖，
   * 所以由原生层的事件兜住这一次。
   */
  const checkClipboardForModLink = useCallback(() => {
    if (isBrowserMode()) return;
    void ClipboardModLink()
      .then((modID) => {
        if (!modID) return;
        const shouldPrompt = shouldPromptClipboardLink(modID, {
          lastPromptedModID: lastPromptedClipboardRef.current,
          openModID: openDetailModIDRef.current,
          promptOpen: clipboardPromptRef.current !== null,
        });
        if (!shouldPrompt) return;
        lastPromptedClipboardRef.current = modID;
        setClipboardPrompt({ modID });
      })
      .catch(() => {
        // 剪贴板读不到（系统限制、没有剪贴板后端）是常态，不打扰用户。
      });
  }, []);

  useEffect(() => {
    checkClipboardForModLink();
    const onFocus = () => checkClipboardForModLink();
    window.addEventListener('focus', onFocus);
    // Android 从后台切回前台：`focus` / `visibilitychange` 是否触发取决于 WebView
    // 有没有被 pause、焦点有没有真的交出去，不可依赖；由原生层在 onResume 显式
    // 发事件补这一次。桌面端没有这个事件，监听挂着也无害。
    const offForeground = Events.On(AppForegroundEventName, () => checkClipboardForModLink());
    return () => {
      window.removeEventListener('focus', onFocus);
      offForeground();
    };
  }, [checkClipboardForModLink]);

  const activeInstallation = installations.find((i) => i.id === activeInstallationId) || {
    ...UNVERIFIED_INSTALLATION,
    label: t('app.noInstance'),
  };

  const unmanagedCount = installedMods.filter((m) => !m.is_managed).length;
  const recoverableOpsCount = operations.filter((o) => o.state === 'recoverable').length;
  const transferPercent = archiveProgress && archiveProgress.total > 0 ? Math.min(100, Math.round(archiveProgress.received / archiveProgress.total * 100)) : 0;
  const formatTransferBytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

  // Handler: Refresh Catalog
  // 返回本次拉取到的真实目录，供「刷新后立刻比对」这类调用方接力使用。
  const handleRefreshCatalog = () => loadCatalog();

  const handleDownloadArchive = async (mod: ModSummary, versionId = mod.latest_version_id) => {
    if (isDownloadingArchive || installingRef.current) return;
    setIsDownloadingArchive(true);
    setTransferTitle(mod.title);
    setArchiveProgress(null);
    try {
      const base = `${(import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')}/api/v1`;
      const archive = await fetchVerifiedArchive(versionId, base, fetch, setArchiveProgress);
      const url = URL.createObjectURL(archive.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `submod_${versionId}.zip`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      showToast(t('app.zipSaved', { title: mod.title }));
    } catch (error) {
      showToast(t('app.downloadIncomplete', { error: error instanceof Error ? error.message : 'unknown_error' }));
    } finally {
      setIsDownloadingArchive(false);
      setArchiveProgress(null);
      setTransferTitle(null);
    }
  };

  // Handler: Verify Integrity
  // 真实校验：逐个模组取后端文件清单 / 本地扫描结果，按账本哈希比对后报数。
  // 之前这里用 setTimeout 假装校验完成并写死“109 个文件”，是纯假成功。
  const handleVerifyIntegrity = async () => {
    if (isVerifying) return;
    setIsVerifying(true);
    const targetInstId = activeInstallationIdRef.current;
    const totals: IntegrityTotals = {
      modCount: installedMods.length,
      checkedFiles: 0,
      driftedFiles: 0,
      overriddenFiles: 0,
      unmanagedFiles: 0,
      unreadableMods: [],
    };
    // 结论按 mod_id 收集，全部跑完再一次性写回列表。
    // 校验不动磁盘，但列表里的「待验证」必须是这一轮真的比对出来的东西。
    const results = new Map<string, IntegrityStatus>();
    const total = installedMods.length;
    try {
      if (!activeInstallation.is_valid || !targetInstId || targetInstId === 'unverified') {
        showToast(t('app.verifyDirectoryFirst'), 'warn');
        return;
      }
      if (installedMods.length === 0) {
        showToast(summarizeIntegrity(totals, t).text, 'warn');
        return;
      }
      // 未收纳项的清单来自本地扫描：整轮校验只扫一次，所有散落项共用，避免 N 次全盘扫描。
      let scanOnce: ReturnType<typeof ScanLocalSubmods> | null = null;
      const scan = () => (scanOnce ??= ScanLocalSubmods());

      let done = 0;
      setVerifyProgress({ done, total, currentTitle: '' });

      for (const item of installedMods) {
        setVerifyProgress({ done, total, currentTitle: item.title || item.mod_id });
        try {
          const files = await loadInstalledFiles(item, { list: ListInstalledModFiles, scan }, t);
          if (item.is_managed) {
            // 只有已安装文件有账本可比对；非活动文件是被覆盖，不是漂移。
            totals.checkedFiles += files.filter((file) => file.status === 'intact' || file.status === 'modified').length;
            totals.driftedFiles += files.filter((file) => file.status === 'modified').length;
            totals.overriddenFiles += files.filter((file) => file.status === 'overridden').length;
          } else {
            totals.unmanagedFiles += files.length;
          }
          // 只有已收纳项有账本、界面上才有完整性列；未收纳项不写结论。
          if (item.is_managed) results.set(item.mod_id, resolveItemIntegrity(files));
        } catch {
          // 清单读不出来等于没查过：这个模组保持原状态，不能顺手记成「未改动」。
          totals.unreadableMods.push(item.title || item.mod_id);
        }
        done += 1;
        setVerifyProgress({ done, total, currentTitle: item.title || item.mod_id });
      }
      if (activeInstallationIdRef.current !== targetInstId) return;
      setInstalledMods((previous) => applyIntegrityResults(previous, results));
      const summary = summarizeIntegrity(totals, t);
      showToast(summary.text, summary.tone);
    } finally {
      setVerifyProgress(null);
      setIsVerifying(false);
    }
  };

  // Handler: Download, verify, and install the selected published archive.
  // Handler: Download, verify, and install the selected published archive using Go streaming stage.
  const handleStartInstallPlan = async (
    mod: ModSummary,
    selectedVersion?: { id: string; version: string; size_bytes: number; sha256: string },
    selectedSpriteSetIDs?: string[],
  ) => {
    if (mod.category === 'spritepack' && (!selectedSpriteSetIDs || selectedSpriteSetIDs.length === 0)) {
      setSelectedModDetail(mod);
      return;
    }
    const targetInstId = activeInstallationIdRef.current;
    if (!activeInstallation.is_valid || targetInstId === 'unverified') { showToast(t('app.verifyDirectoryBeforeInstall')); return; }
    if (installingRef.current || isDownloadingArchive) return;
    if (isGameRunning) { showToast(t('app.exitGameBeforeInstall')); return; }
    installingRef.current = true;
    setInstallingModId(mod.id);
    setTransferTitle(mod.title);
    setInstallStage('preparing');
    const version = selectedVersion || { id: mod.latest_version_id, version: mod.latest_version, size_bytes: mod.size_bytes, sha256: mod.sha256 };
    const operationId = `op_install_${mod.id}_${Date.now()}`;
    const normalizedSets = mod.category === 'spritepack' && selectedSpriteSetIDs ? normalizeSpriteSetIDs(selectedSpriteSetIDs) : undefined;
    let pollTimer: number | null = null;
    try {
      // If VITE_API_BASE_URL is configured, pass it; otherwise pass empty string to let Go use configured backend API URL
      const configuredBase = import.meta.env.VITE_API_BASE_URL;
      const apiBase = configuredBase ? `${configuredBase.replace(/\/$/, '')}/api/v1` : '';
      setArchiveProgress(null);

      pollTimer = window.setInterval(async () => {
        try {
          const prog = await GetStageProgress(operationId);
          if (prog && prog.stage !== 'completed') {
            setArchiveProgress({
              received: prog.received,
              total: prog.total,
              stage: prog.stage === 'connecting' ? 'connecting' : prog.stage === 'verifying' ? 'verifying' : 'downloading',
            });
          }
        } catch {
          // ignore transient poll error
        }
      }, 100);

      const staged = await StageArchive({
        api_base: apiBase,
        version_id: version.id,
        operation_id: operationId,
        mod_id: mod.id,
        category: mod.category,
        sprite_set_ids: normalizedSets,
      });

      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      setArchiveProgress(null);

      await SetMASRoot(activeInstallation.path_hint);
      const existing = installedMods.find((item) => item.mod_id === mod.id);
      const targetPriority = existing?.priority || DEFAULT_MOD_PRIORITY;
      const preview = await PreviewArchive({
        operation_id: operationId,
        archive_id: staged.archive_id,
        expected_sha256: staged.sha256,
        mod_id: mod.id,
        version_id: version.id,
        version: version.version,
        title: mod.title,
        author: mod.author?.display_name || "",
        category: mod.category,
        priority: targetPriority,
        sprite_set_ids: staged.sprite_set_ids || normalizedSets,
        sprite_selection_hash: staged.sprite_selection_hash,
      });
      if (activeInstallationIdRef.current !== targetInstId) return;

      const finalSpriteSets = staged.sprite_set_ids || normalizedSets || [];
      const spriteSelectionContext = mod.category === 'spritepack' ? {
        baseline_ids: existing?.sprite_set_ids || [],
        final_ids: finalSpriteSets,
        removed_ids: existing?.sprite_set_ids && existing?.sprite_selection_hash
          ? normalizeSpriteSetIDs(existing.sprite_set_ids).filter((id) => !finalSpriteSets.includes(id))
          : [],
        unavailable_installed_ids: [],
        unknown_legacy_selection: Boolean(existing?.is_managed && (!existing?.sprite_set_ids || !existing?.sprite_selection_hash)),
      } : undefined;

      setCurrentPlan(mapPlanPreview(preview, {
        backend_operation_id: operationId,
        archive_sha256: staged.sha256,
        plan_id: `install_${mod.id}_${Date.now()}`,
        kind: existing ? 'update' : 'install',
        installation_id: targetInstId,
        mod_id: mod.id,
        mod_title: mod.title,
        author_name: mod.author?.display_name || t('app.unknownAuthor'),
        category: mod.category,
        version_id: version.id,
        version_str: version.version,
        priority: targetPriority,
        sprite_set_ids: staged.sprite_set_ids || normalizedSets,
        sprite_selection_hash: staged.sprite_selection_hash,
        selected_sprite_set_count: staged.selected_sprite_set_count ?? normalizedSets?.length,
        sprite_selection_context: spriteSelectionContext,
        expires_at: new Date(Date.now() + 300000).toISOString(),
        dependency_blockers: [],
        semantic_blockers: [],
        changes: [],
        backups_required: 0,
        bytes_required: staged.size_bytes || version.size_bytes,
        warnings: [],
      }));
    } catch (error) {
      if (activeInstallationIdRef.current === targetInstId) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        if (errorMsg.includes('sprite_version_changed')) {
          showToast(t('app.spritepackUpdated'));
          void loadCatalog();
        } else if (errorMsg.includes('archive_not_installable')) {
          // 归档里没有任何可安装路径：不是网络问题，重试也没用，必须说清原因。
          showToast(t('app.archiveNotInstallable'), 'warn');
        } else {
          showToast(t('app.installFailed', { error: errorMsg }));
        }
      }
    } finally {
      if (pollTimer !== null) clearInterval(pollTimer);
      setArchiveProgress(null);
      installingRef.current = false;
      setInstallingModId(null);
      setTransferTitle(null);
      setInstallStage(null);
    }
  };

  const handleOpenInstalledDetail = (modId: string, title: string) => {
    const target = catalogMods.find((mod) => mod.id === modId);
    if (!target) {
      showToast(
        catalogError
          ? t('app.detailCatalogNotLoaded', { error: catalogError, title })
          : t('app.detailModGone', { title }),
        'warn'
      );
      return;
    }
    setSelectedModDetail(target);
  };

  // 「规划更新」来自已安装列表，只有 mod_id 与标题；真实 ModSummary 从目录里取。
  // 目录里找不到就直说，不再临时拼一个字段造假的 ModSummary 塞给安装链路。
  const handleStartUpdatePlanFromInstalled = (modId: string, title: string) => {
    const target = catalogMods.find((mod) => mod.id === modId);
    if (!target) {
      // 区分「目录没加载」和「模组已下架」：前者是网络问题，不该说成业务结论。
      showToast(
        catalogError
          ? t('app.updateCatalogNotLoaded', { error: catalogError, title })
          : t('app.updateModGone', { title }),
        'warn'
      );
      return;
    }
    void handleStartInstallPlan(target);
  };
  const handleStartUninstallPlan = async (item: InstalledItem) => {
    const targetInstId = activeInstallationIdRef.current;
    if (!activeInstallation.is_valid || !item.managed_operation_id || targetInstId === 'unverified') {
      showToast(t('app.noInstallRecord'));
      return;
    }
    if (installingRef.current) return;
    installingRef.current = true;
    try {
      await SetMASRoot(activeInstallation.path_hint);
      const preview = await PreviewUninstall(item.managed_operation_id);
      if (activeInstallationIdRef.current !== targetInstId) return;

      const isSpritepack = item.category === 'spritepack';
      const installedSetIds = normalizeSpriteSetIDs(item.sprite_set_ids);
      const hasValidSelection = Boolean(item.sprite_set_ids && item.sprite_selection_hash);
      const unknownLegacy = Boolean(isSpritepack && (!item.sprite_set_ids || !item.sprite_selection_hash));

      const spriteSelectionContext: SpriteSelectionPlanContext | undefined = isSpritepack
        ? {
            baseline_ids: installedSetIds,
            final_ids: [],
            removed_ids: hasValidSelection && installedSetIds.length > 0 ? installedSetIds : [],
            unavailable_installed_ids: [],
            unknown_legacy_selection: unknownLegacy || !hasValidSelection || installedSetIds.length === 0,
          }
        : undefined;

      const uninstallPlan: Plan = {
        plan_id: preview.plan_id,
        kind: 'uninstall',
        installation_id: targetInstId,
        mod_id: item.mod_id,
        mod_title: item.title,
        author_name: item.author_name || t('app.unknownAuthor'),
        category: item.category,
        version_id: item.installed_version_id,
        version_str: item.installed_version,
        sprite_set_ids: [],
        selected_sprite_set_count: 0,
        sprite_selection_context: spriteSelectionContext,
        expires_at: new Date(Date.now() + 300000).toISOString(),
        dependency_blockers: [],
        semantic_blockers: [],
        changes: [],
        backups_required: 0,
        bytes_required: 0,
        warnings: [],
      };

      setCurrentPlan(mapPlanPreview(preview, { ...uninstallPlan, warnings: [], backend_operation_id: (preview as any).operation_id || preview.plan_id }));
    } catch (error) {
      if (activeInstallationIdRef.current === targetInstId) {
        showToast(t('app.uninstallPreviewFailed', { error: String(error) }));
      }
    } finally {
      installingRef.current = false;
    }
  };

  // Handler: Start Repair Plan
  const handleStartRepairPlan = async (item: InstalledItem) => {
    const targetInstId = activeInstallationIdRef.current;
    if (!activeInstallation.is_valid || targetInstId === 'unverified') {
      showToast(t('app.verifyDirectoryBeforeInstall'));
      return;
    }
    const targetInstallationId = resolveModInstallationId(item);
    if (!item.is_managed || !targetInstallationId) {
      showToast(t('app.noRecordForRepair'));
      return;
    }
    if (installingRef.current) return;
    installingRef.current = true;
    setCurrentPlan(null);
    try {
      const pending = (await ListOperations()).find((operation) => operation.state === 'needs_manual_recovery' || operation.state === 'recoverable');
      if (activeInstallationIdRef.current !== targetInstId) return;
      if (pending) {
        await refreshOperations(targetInstId);
        setActiveTab('operations');
        showToast(t('app.pendingTransactionBeforeRepair'));
        return;
      }
      await SetMASRoot(activeInstallation.path_hint);
      const preview = await PreviewRepair(targetInstallationId);
      if (activeInstallationIdRef.current !== targetInstId) return;
      setCurrentPlan(mapPlanPreview(preview, {
        plan_id: preview.plan_id,
        backend_operation_id: preview.operation_id,
        kind: 'repair',
        installation_id: targetInstId,
        target_installation_id: preview.target_id || targetInstallationId,
        mod_id: item.mod_id,
        mod_title: item.title,
        author_name: item.author_name || t('app.unknownAuthor'),
        category: item.category,
        version_id: item.installed_version_id,
        version_str: item.installed_version,
        expires_at: new Date(Date.now() + 300000).toISOString(),
        dependency_blockers: [],
        semantic_blockers: [],
        changes: [],
        backups_required: 0,
        bytes_required: 0,
        warnings: [],
      }));
    } catch (error) {
      if (activeInstallationIdRef.current !== targetInstId) return;
      showToast(t('app.repairPreviewFailed', { error: error instanceof Error ? error.message : String(error) }));
      await refreshOperations(targetInstId);
      setActiveTab('operations');
    } finally {
      installingRef.current = false;
    }
  };

  // Handler: 工具箱把本地 ZIP 规划成安装（Toolbox → 子模组安装）
  //
  // 工具箱不自己执行、也不自己画确认框：它只把后端生成的计划交回这里，后面与
  // 商店安装走同一条路（同一个 PlanPreviewModal、同一个 handleApplyPlan）。
  // 这样“本地 ZIP”与“商店下载”在备份、回滚、账本上的差别为零。
  const handleToolboxPlanReady = (preview: ZipSubmodPreview) => {
    const targetInstId = activeInstallationIdRef.current;
    setCurrentPlan(mapPlanPreview(preview.plan, {
      plan_id: preview.plan.plan_id,
      backend_operation_id: preview.plan.operation_id,
      kind: preview.is_update ? 'update' : 'install',
      installation_id: targetInstId,
      mod_id: preview.mod_id,
      mod_title: preview.title,
      author_name: preview.author || t('app.unknownAuthorLocal'),
      category: 'submod',
      version_id: preview.version_id,
      version_str: preview.version,
      priority: preview.priority,
      expires_at: new Date(Date.now() + 300000).toISOString(),
      dependency_blockers: [],
      semantic_blockers: [],
      changes: [],
      backups_required: 0,
      bytes_required: preview.archive.size_bytes,
      warnings: [],
      archive_sha256: preview.archive.sha256,
    }));
  };

  // Handler: Apply Plan (Atomic write transaction)
  const handleApplyPlan = async (plan: Plan) => {
    if (installingRef.current) return;
    const coordinator = executionCoordinatorRef.current!;
    const targetInstId = plan.installation_id;
    if (targetInstId !== activeInstallationIdRef.current) {
      showToast(t('app.instanceSwitched'));
      return;
    }
    if (isGameRunning) {
      showToast(t('app.gameRunningLocked'));
      return;
    }
    setCurrentPlan(null);

    const actionText = getPlanActionText(plan.kind, t);

    if (plan.kind === 'uninstall') {
      const installed = installedMods.find((item) => item.mod_id === plan.mod_id);
      if (!installed?.managed_operation_id) {
        showToast(t('app.noRecordForUninstall'));
        return;
      }
      const uninstallOperationId = plan.backend_operation_id || plan.plan_id;
      installingRef.current = true;
      coordinator.startSession(plan, targetInstId);
      try {
        const result = await ExecutePlan({ plan_id: plan.plan_id, confirmed: true });
        if (result.state !== 'committed') {
          throw new Error(t('app.transactionNotCommitted', { action: actionText, state: result.state || 'uncommitted' }));
        }
        if (activeInstallationIdRef.current !== targetInstId) {
          coordinator.stopPolling();
          return;
        }
        await coordinator.finishSession(uninstallOperationId, targetInstId, null, {
          confirmedState: result.state,
          files: result.files,
        });
        await refreshOperations(targetInstId);
        setInstalledMods((prev) => prev.filter((item) => item.mod_id !== plan.mod_id));
        void scanLocalSubmods(targetInstId, { forced: true });
        showToast(t('app.uninstalledSummary', { title: plan.mod_title, restores: plan.summary?.restores_original || 0, layers: plan.summary?.restores_layer || 0 }));
      } catch (error) {
        const errObj = error instanceof Error ? error : new Error(String(error));
        try {
          await coordinator.finishSession(uninstallOperationId, targetInstId, errObj);
          await refreshOperations(targetInstId);
        } catch {
          // ignore cleanup errors to ensure error toast is displayed
        }
        if (activeInstallationIdRef.current === targetInstId) {
          const finalSession = coordinator.getCurrentSession();
          if (finalSession?.operation.state === 'committed') {
            setInstalledMods((prev) => prev.filter((item) => item.mod_id !== plan.mod_id));
            void scanLocalSubmods(targetInstId, { forced: true });
            showToast(t('app.committedButBadResponse', { title: plan.mod_title, error: errObj.message }));
          } else if (finalSession?.operation.state === 'query_failed') {
            showToast(t('app.stateUnknown', { action: actionText, error: errObj.message }));
          } else if (finalSession?.operation.state === 'needs_manual_recovery') {
            showToast(t('app.needsManualRecovery', { action: actionText, error: describeExecutionError(errObj, t) }));
          } else {
            showToast(t('app.actionFailed', { action: actionText, error: describeExecutionError(errObj, t) }));
          }
        }
      } finally {
        installingRef.current = false;
      }
      return;
    }

    if (plan.backend_operation_id || plan.plan_id) {
      const operationId = plan.backend_operation_id || plan.plan_id;
      installingRef.current = true;
      coordinator.startSession(plan, targetInstId);
      try {
        const result = await ExecutePlan({ plan_id: plan.plan_id, confirmed: true });
        if (result.state !== 'committed') {
          throw new Error(t('app.transactionNotCommitted', { action: actionText, state: result.state || 'uncommitted' }));
        }
        if (activeInstallationIdRef.current !== targetInstId) {
          coordinator.stopPolling();
          return;
        }
        await coordinator.finishSession(operationId, targetInstId, null, {
          confirmedState: result.state,
          files: result.files,
        });
        await refreshOperations(targetInstId);
        void scanLocalSubmods(targetInstId, { forced: true });
        if (plan.kind === 'repair') {
          showToast(t('app.repairCommitted', { title: plan.mod_title }));
          return;
        }
        if (plan.kind === 'adopt') {
          // For adoption, immediately read back from persisted ledger state rather than optimistic assumption.
          // Version is kept unverified if no store evidence, and integrity is unknown.
          void scanLocalSubmods(targetInstId, { forced: true });
          showToast(t('app.adoptedFiles', { count: result.files }));
          return;
        }
        setInstalledMods((prev) => {
          const exists = prev.find((item) => item.mod_id === plan.mod_id);
          const authorName = plan.author_name
            || catalogMods.find((item) => item.id === plan.mod_id)?.author?.display_name
            || exists?.author_name
            || t('app.unknownAuthor');
          const nextPriority = plan.priority ?? (exists?.priority ?? DEFAULT_MOD_PRIORITY);
          if (exists) return prev.map((item) => item.mod_id === plan.mod_id ? {
            ...item, installed_version: plan.version_str, installed_version_id: plan.version_id,
            latest_version: plan.version_str, latest_version_id: plan.version_id,
            author_name: authorName,
            has_update: false, integrity_status: 'intact', is_managed: true,
            managed_operation_id: operationId, files_count: result.files,
            priority: nextPriority,
            sprite_set_ids: plan.sprite_set_ids,
            sprite_selection_hash: plan.sprite_selection_hash,
            selected_sprite_set_count: plan.selected_sprite_set_count,
          } : item);
          return [...prev, {
            mod_id: plan.mod_id, title: plan.mod_title, summary: { zh: t('app.verifiedViaHub') },
            author_name: authorName, category: plan.category || 'submod', installed_version: plan.version_str,
            installed_version_id: plan.version_id, latest_version: plan.version_str,
            latest_version_id: plan.version_id, has_update: false, priority: nextPriority, is_managed: true,
            files_count: result.files, size_bytes: plan.bytes_required, installed_at: new Date().toISOString(),
            sha256: plan.archive_sha256 || '', integrity_status: 'intact', managed_operation_id: operationId,
            sprite_set_ids: plan.sprite_set_ids,
            sprite_selection_hash: plan.sprite_selection_hash,
            selected_sprite_set_count: plan.selected_sprite_set_count,
          }];
        });
        showToast(t('app.wroteFiles', { count: result.files }));
        return;
      } catch (error) {
        const errObj = error instanceof Error ? error : new Error(String(error));
        try {
          await coordinator.finishSession(operationId, targetInstId, errObj);
          await refreshOperations(targetInstId);
        } catch {
          // ignore cleanup errors to ensure error toast is displayed
        }
        if (activeInstallationIdRef.current === targetInstId) {
          const finalSession = coordinator.getCurrentSession();
          if (finalSession?.operation.state === 'committed') {
            void scanLocalSubmods(targetInstId, { forced: true });
            showToast(t('app.committedButBadResponse', { title: plan.mod_title, error: errObj.message }));
          } else if (finalSession?.operation.state === 'query_failed') {
            showToast(t('app.stateUnknown', { action: actionText, error: errObj.message }));
          } else if (finalSession?.operation.state === 'needs_manual_recovery') {
            showToast(t('app.needsManualRecovery', { action: actionText, error: describeExecutionError(errObj, t) }));
          } else {
            showToast(t('app.actionFailed', { action: actionText, error: describeExecutionError(errObj, t) }));
          }
        }
        return;
      } finally {
        installingRef.current = false;
      }
    }

    showToast(t('app.missingPreview'));
  };

  // Handler: Recover / Safe Rollback Operation
  const handleRecoverOperation = async (opId: string) => {
    setRollbackInFlight((prev) => (prev.includes(opId) ? prev : [...prev, opId]));
    showToast(t('app.rollingBack', { id: opId }));
    try {
      await RollbackOperation(opId);
      showToast(t('app.rolledBack', { id: opId }));
      await refreshOperations(activeInstallationIdRef.current);
      setCurrentPlan(null);
      void scanLocalSubmods(activeInstallationIdRef.current, { forced: true });
    } catch (err: any) {
      showToast(t('app.rollbackFailed', { error: err.message || String(err) }));
      await refreshOperations(activeInstallationIdRef.current);
    } finally {
      setRollbackInFlight((prev) => prev.filter((id) => id !== opId));
    }
  };

  // Handler: Adopt Unmanaged Mod
  const handleConfirmAdopt = async (adopted: InstalledItem, chosenFiles?: string[]) => {
    const currentInstId = activeInstallationIdRef.current;
    if (!currentInstId || currentInstId === 'unverified') return;
    setAdoptTarget(null);
    try {
      showToast(t('app.adoptPlanning', { title: adopted.title }));
      const filesToAdopt = chosenFiles && chosenFiles.length > 0 ? chosenFiles : (adopted.unmanaged_paths || []);
      const scanItemId = adopted.scan_item_id || adopted.submod_dir_name || (adopted.mod_id.startsWith('local:') ? adopted.mod_id.replace(/^local:/, '') : adopted.mod_id);
      const preview = await PreviewAdopt({
        instance_id: currentInstId,
        scan_item_id: scanItemId,
        mod_id: adopted.mod_id,
        candidate_id: adopted.selected_candidate_id || '',
        candidate_registrations: adopted.selected_candidate_registrations || [],
        version_id: adopted.installed_version_id || '',
        version: adopted.installed_version || '1.0.0',
        title: adopted.title,
        priority: adopted.priority || 0,
        files: filesToAdopt,
      });

      if (preview.blockers && preview.blockers.length > 0) {
        showToast(t('app.adoptBlocked', { blockers: preview.blockers.join('; ') }));
        return;
      }

      // Map backend preview and display in PlanPreviewModal for explicit user review & secondary confirmation
      const mappedPlan = mapPlanPreview(preview, {
        plan_id: preview.plan_id,
        backend_operation_id: preview.operation_id,
        kind: 'adopt',
        installation_id: currentInstId,
        target_installation_id: preview.target_id || adopted.mod_id,
        mod_id: preview.target_id || adopted.mod_id,
        mod_title: preview.mod_title || adopted.title,
        author_name: adopted.author_name || t('app.localImport'),
        category: adopted.category || 'submod',
        version_id: adopted.installed_version_id || '',
        version_str: preview.version || adopted.installed_version || '1.0.0',
        expires_at: new Date(Date.now() + 300000).toISOString(),
        dependency_blockers: [],
        semantic_blockers: [],
        changes: (preview.actions || []).map((a) => ({
          target_path: a.path,
          action: (a.action as any) || 'METADATA_ONLY',
          previous_owner: a.current_source || 'unmanaged',
          next_owner: a.target_source || preview.target_id || adopted.mod_id,
          previous_hash: a.current_hash,
          next_hash: a.current_hash,
          reason: t('app.adoptReason'),
          backup_required: false,
        })),
        backups_required: 0,
        bytes_required: 0,
        warnings: [],
      });

      setCurrentPlan(mappedPlan);
    } catch (err: any) {
      showToast(t('app.adoptPlanFailed', { error: err.message || String(err) }));
    }
  };

  // Handler: Check all updates
  // 真实比对：先拿到刷新后的目录，再用它重扫本地并按目录版本算 has_update；不再写死“发现 1 个更新”。
  const handleCheckAllUpdates = async () => {
    const targetInstId = activeInstallationIdRef.current;
    if (!activeInstallation.is_valid || !targetInstId || targetInstId === 'unverified') {
      showToast(t('app.verifyBeforeCompare'), 'warn');
      return;
    }
    // 顺序必须成立：目录没刷新成功就比对，结论会基于旧版本。
    const catalog = await handleRefreshCatalog();
    if (activeInstallationIdRef.current !== targetInstId) return;
    if (!catalog) {
      showToast(t('app.catalogRefreshFailedNoCompare'), 'warn');
      return;
    }
    if (catalog.length === 0) {
      showToast(t('app.catalogEmptyNoCompare'), 'warn');
      return;
    }
    const scanned = await scanLocalSubmods(targetInstId, { forced: true });
    if (activeInstallationIdRef.current !== targetInstId) return;
    if (!scanned) {
      showToast(t('app.localScanIncomplete'), 'warn');
      return;
    }
    const updateCount = scanned.filter((item) => item.has_update).length;
    showToast(
      updateCount > 0
        ? t('app.compareDoneWithUpdates', { count: scanned.length, updates: updateCount })
        : t('app.compareDoneNoUpdates', { count: scanned.length })
    );
  };

  /** 覆盖层要说明切到哪个实例；不在当前列表里的 id 只能退化成 id 本身。 */
  const instanceLabelFor = (id: string, fallback?: string) =>
    installations.find((item) => item.id === id)?.label || fallback || id;

  // Handler: Add Custom Instance
  const handleAddCustomInstance = async (label: string, path: string) => {
    const added = await runInstanceSwitch(
      { title: t('app.addingInstance', { name: label || path }), detail: instanceSwitchDetail },
      async () => (await AddMASInstance(label, path)) as MASInstancesState,
      (detail) => t('app.addingInstanceFailed', { detail }),
    );
    if (added) showToast(t('app.instanceAdded'));
  };

  const handleSelectInstance = async (id: string) => {
    await runInstanceSwitch(
      { title: t('app.switchingInstance', { name: instanceLabelFor(id) }), detail: instanceSwitchDetail },
      async () => (await SelectMASInstance(id)) as MASInstancesState,
      (detail) => t('app.switchInstanceFailed', { detail }),
    );
  };

  const handleRemoveInstance = async (id: string) => {
    await runInstanceSwitch(
      {
        title: t('app.removingInstance', { name: instanceLabelFor(id) }),
        detail: t('app.instanceSwitchDetailLong'),
      },
      async () => (await RemoveMASInstance(id)) as MASInstancesState,
      (detail) => t('app.removeInstanceFailed', { detail }),
    );
  };

  const handleLaunchInstance = async (id: string) => {
    if (isLaunchingGame) return;
    // 按钮已置灰；这里再拦一次，覆盖键盘/程序化触发以及事务状态刚更新的那一帧。
    if (isTransactionActive) {
      showToast(t('app.launchBlockedByTransaction'), 'warn');
      return;
    }
    setIsLaunchingGame(true);
    try {
      await LaunchMASInstance(id);
      showToast(t('app.gameLaunched'));
    } catch (error) {
      showToast(describeLaunchFailure(error, t), isTransactionInProgressError(error) ? 'warn' : 'info');
    } finally {
      setIsLaunchingGame(false);
    }
  };

  const handleRefreshInstances = async () => {
    try { refreshInstanceState(await ListMASInstances() as MASInstancesState); }
    catch (error) { showToast(t('app.recheckFailed', { error: String(error) })); }
  };

  return (
    <div className="flex flex-col h-screen h-[100dvh] w-screen bg-neutral-950 text-neutral-100 overflow-hidden font-sans">
      {/* 切换实例期间冻结整块应用内容：背景既点不到也聚焦不到，覆盖层只负责说明正在等什么。 */}
      <div
        className="flex min-h-0 flex-1 flex-col"
        aria-busy={instanceSwitch ? true : undefined}
        inert={instanceSwitch ? true : undefined}
      >
        {/* 1. PC / Android Native Title Bar */}
        <TitleBar
          installations={installations}
          activeInstallationId={activeInstallationId}
          onSelectInstallation={(id) => { void handleSelectInstance(id); }}
          isGameRunning={isGameRunning}
          onOpenInstancesView={() => setActiveTab('instances')}
          onLaunchGame={() => handleLaunchInstance(activeInstallationId)}
          isLaunchingGame={isLaunchingGame}
          isTransactionActive={isTransactionActive}
          isAndroid={isAndroidDevice}
          onOpenAppUpdate={() => setIsAppUpdateOpen(true)}
          hasAppUpdate={appUpdateState.status === 'available' || appUpdateState.status === 'ready'}
        />

        {executionSession && executionSession.installation_id === activeInstallationId && (
          <ExecutionProgressBar
            session={executionSession}
            onDismiss={() => {
              setExecutionSession(null);
              executionCoordinatorRef.current?.clearSession();
            }}
            onViewInOperations={() => setActiveTab('operations')}
            onRecover={(opId) => void handleRecoverOperation(opId)}
          />
        )}

        {verifyProgress && (
          <IntegrityVerifyProgressBar
            done={verifyProgress.done}
            total={verifyProgress.total}
            currentTitle={verifyProgress.currentTitle}
          />
        )}

        {(isDownloadingArchive || installingModId !== null) && (
          <div role="status" aria-label={t('app.downloadProgress')} className="shrink-0 border-b border-neutral-800 bg-neutral-900 px-4 py-2 text-xs text-neutral-200">
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <span className="min-w-0 truncate">{archiveProgress?.stage === 'connecting' ? t('app.transferConnecting', { title: transferTitle ?? '' }) : archiveProgress?.stage === 'downloading' ? t('app.transferDownloading', { title: transferTitle ?? '' }) : archiveProgress?.stage === 'verifying' ? t('app.transferVerifying', { title: transferTitle ?? '' }) : installStage === 'installing' ? t('app.transferInstalling', { title: transferTitle ?? '' }) : t('app.transferPreparing', { title: transferTitle ?? '' })}</span>
              <span className="shrink-0 font-mono tabular-nums text-neutral-300">{archiveProgress ? (archiveProgress.total > 0 ? `${transferPercent}% · ${formatTransferBytes(archiveProgress.received)} / ${formatTransferBytes(archiveProgress.total)}` : formatTransferBytes(archiveProgress.received)) : installStage === 'installing' ? t('app.transferDownloadDone') : t('app.transferAwaiting')}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-neutral-700" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={archiveProgress && archiveProgress.total > 0 ? transferPercent : undefined}>
              <div className={`h-full bg-emerald-500 transition-[width] duration-150 ${archiveProgress && archiveProgress.total > 0 ? '' : 'animate-pulse'}`} style={{ width: archiveProgress && archiveProgress.total > 0 ? `${transferPercent}%` : installStage === 'installing' ? '100%' : '30%' }} />
            </div>
          </div>
        )}

        {/* 2. Main Desktop Workspace (Sidebar + Dynamic Viewport) */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Sidebar Navigation */}
          <Sidebar
            activeTab={activeTab}
            onSelectTab={(tab) => {
              if (isAllowedNavTab(tab)) {
                setActiveTab(tab);
              } else {
                showToast(t('app.restoreServiceMissing'));
              }
            }}
            activeInstallation={activeInstallation}
            installedCount={installedMods.filter((m) => m.is_managed).length}
            unmanagedCount={unmanagedCount}
            recoverableOpsCount={recoverableOpsCount}
          />

          {/* Center Main Viewport */}
          <main className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden relative">
            <StorageAccessBanner
              isAndroid={isAndroidDevice}
              storageState={storageState}
              onRequestAccess={handleRequestStorageAccess}
              onRefreshStatus={() => { void checkStoragePermission(); }}
              isRefreshing={isStorageRefreshing}
            />
            {activeTab === 'catalog' && (
              <CatalogView
                mods={catalogMods}
                installedMods={installedMods}
                activeInstallation={activeInstallation}
                defaultPlatform={isAndroidDevice ? 'android' : 'windows'}
                catalogError={catalogError}
                isCatalogRefreshing={isRefreshing}
                onReloadCatalog={handleRefreshCatalog}
                onOpenDetail={(mod) => setSelectedModDetail(mod)}
                onStartInstallPlan={handleStartInstallPlan}
                onStartUpdatePlan={handleStartInstallPlan}
                installingModId={installingModId}
                installProgress={installingModId ? archiveProgress : null}
              />
            )}

            {activeTab === 'installed' && (
              <InstalledView
                installedMods={installedMods}
                spritepacks={spritepacks}
                hasValidInstance={activeInstallation.is_valid && activeInstallationId !== 'unverified'}
                modsStatus={modsLoadingStatus}
                modsError={modsError}
                isModsInitialLoading={isModsInitialLoading}
                isModsRefreshing={isModsRefreshing}
                spritepacksStatus={spritepacksLoadingStatus}
                spritepacksError={spritepacksError}
                isSpritepacksInitialLoading={isSpritepacksInitialLoading}
                isSpritepacksRefreshing={isSpritepacksRefreshing}
                onRefreshInstalled={() => { void scanLocalSubmods(); }}
                onRefreshSpritepacks={() => { void refreshSpritepacks(); }}
                onCreateSpriteGift={async (file) => {
                  const targetInstId = activeInstallationIdRef.current;
                  try {
                    const path = await CreateSpriteGift(file);
                    if (activeInstallationIdRef.current !== targetInstId) return '';
                    return t('app.giftCreated', { path });
                  } catch (error) {
                    if (activeInstallationIdRef.current !== targetInstId) return '';
                    const message = String(error);
                    if (message.includes('sprite_gift_already_exists')) return t('app.giftExists');
                    if (message.includes('spritepack_incomplete')) return t('app.spritepackIncomplete');
                    if (message.includes('spritepack_has_no_valid_giftname')) return t('app.spritepackNoGiftname');
                    return t('app.giftCreateFailed');
                  }
                }}
                onDeleteSpritepack={async (file) => {
                  const targetInstId = activeInstallationIdRef.current;
                  try {
                    const result = await DeleteSpritepack(file);
                    if (activeInstallationIdRef.current !== targetInstId) {
                      return;
                    }
                    void refreshSpritepacks(targetInstId, { forced: true });
                    showToast(t('app.removedItems', { count: result.files, backup: result.backup }));
                  } catch (error) {
                    // 继续向上抛：失败原因由 InstalledView 的删除对话框就地显示，
                    // 收在这里会让对话框以为成功而关闭，只留一条被遮住的 toast。
                    if (activeInstallationIdRef.current === targetInstId) {
                      throw error;
                    }
                  }
                }}
                onStartUpdatePlan={handleStartUpdatePlanFromInstalled}
                onStartUninstallPlan={handleStartUninstallPlan}
                onStartRepairPlan={handleStartRepairPlan}
                onOpenAdoptModal={(item) => setAdoptTarget(item)}
                onInspectFiles={(item) => setInspectTarget(item)}
                onOpenDetail={handleOpenInstalledDetail}
                onCheckAllUpdates={handleCheckAllUpdates}
                onVerifyIntegrity={handleVerifyIntegrity}
                isVerifying={isVerifying}
              />
            )}

            {activeTab === 'priority' && (
              <PriorityLayersView
                installedMods={installedMods}
                currentInstanceId={activeInstallationId}
                onRefreshInstalled={async (options) => {
                  await scanLocalSubmods(undefined, options);
                }}
                showToast={showToast}
              />
            )}

            {activeTab === 'operations' && (
              <OperationsView
                operations={operations}
                onRecoverOperation={handleRecoverOperation}
              />
            )}

            {activeTab === 'instances' && (
              <InstancesView
                installations={installations}
                activeInstallationId={activeInstallationId}
                onSelectActive={handleSelectInstance}
                onAddCustomInstance={handleAddCustomInstance}
                onRemoveInstance={handleRemoveInstance}
                onRefreshInstances={handleRefreshInstances}
                onBrowseDirectory={BrowseMASDirectory}
                isAndroid={isAndroidDevice}
                onOpenAppUpdate={() => setIsAppUpdateOpen(true)}
                hasAppUpdate={appUpdateState.status === 'available' || appUpdateState.status === 'ready'}
              />
            )}

            {activeTab === 'toolbox' && (
              <ToolboxView
                activeInstallation={activeInstallation}
                isGameRunning={isGameRunning}
                onPlanReady={handleToolboxPlanReady}
              />
            )}

            {/* Toast Notification */}
            <AnimatePresence>
              {toast && (
                <m.div
                  role="status"
                  aria-live="polite"
                  variants={toastVariants}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  className={`absolute bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] right-4 max-w-[calc(100vw-2rem)] z-50 px-4 py-2.5 rounded-lg bg-neutral-900 border shadow-xl text-xs flex items-center gap-2 break-words pointer-events-auto ${
                    toast.tone === 'warn' ? 'border-amber-500/60 text-amber-100' : 'border-neutral-700 text-neutral-200'
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full shrink-0 ${toast.tone === 'warn' ? 'bg-amber-400' : 'bg-emerald-400'}`} />
                  <span className="min-w-0">{toast.message}</span>
                </m.div>
              )}
            </AnimatePresence>
          </main>
        </div>

        {/* Mobile Navigation Bar */}
        <MobileNavBar
          activeTab={activeTab}
          onTabChange={setActiveTab}
          updatesCount={installedMods.filter((m) => m.has_update).length}
          activeOperationsCount={
            // 未完成事务只有这两态：planned（计划已确认）与 recoverable（prepared/
            // applying/committing）。needs_manual_recovery 已终止，不进入“进行中”角标。
            operations.filter((o) => o.state === 'planned' || o.state === 'recoverable').length
          }
        />

        {/* 剪贴板里发现站内链接时的提示：用户没主动发起，所以是非模态条，
            不夺焦点、不拦其它操作，忽略后同一条链接不再打扰。 */}
        {clipboardPrompt && (
          <ShareLinkPrompt
            label={describeLinkedMod(clipboardPrompt.modID, catalogMods)}
            onOpen={() => {
              const modID = clipboardPrompt.modID;
              setClipboardPrompt(null);
              applyDeepLinkModID(modID);
            }}
            onDismiss={() => setClipboardPrompt(null)}
          />
        )}

        {/* 4. Mod Detail Modal */}
        {selectedModDetail && (
          <ModDetailModal
            mod={selectedModDetail}
            catalogMods={catalogMods}
            onSelectMod={setSelectedModDetail}
            onClose={() => setSelectedModDetail(null)}
            onDownloadArchive={(mod, versionId) => void handleDownloadArchive(mod, versionId)}
            isDownloadingArchive={isDownloadingArchive}
            archiveProgress={archiveProgress}
            onStartInstallPlan={(mod, version, spriteSetIDs) => {
              setSelectedModDetail(null);
              void handleStartInstallPlan(mod, version, spriteSetIDs);
            }}
            onStartUninstallPlan={(mod) => {
              setSelectedModDetail(null);
              const installed = installedMods.find((i) => i.mod_id === mod.id);
              if (installed) {
                void handleStartUninstallPlan(installed);
              }
            }}
            isInstalling={installingModId === selectedModDetail.id}
            isInstalled={installedMods.some((i) => i.mod_id === selectedModDetail.id)}
            installedVersion={
              installedMods.find((i) => i.mod_id === selectedModDetail.id)?.installed_version
            }
            hasUpdate={
              installedMods.find((i) => i.mod_id === selectedModDetail.id)?.has_update
            }
            instanceId={activeInstallationId}
            installationSnapshot={(() => {
              const installed = installedMods.find((i) => i.mod_id === selectedModDetail.id && i.is_managed);
              if (!installed) return null;
              return {
                instanceId: activeInstallationId,
                modId: installed.mod_id,
                versionId: installed.installed_version_id,
                operationId: installed.managed_operation_id || '',
                setIds: installed.sprite_set_ids,
                selectionHash: installed.sprite_selection_hash,
              };
            })()}
            installedLoadingStatus={modsLoadingStatus}
          />
        )}

        {/* 5. Plan Preview Modal (Contract: PreviewInstall / PreviewUpdate / PreviewUninstall) */}
      {currentPlan && (
        <PlanPreviewModal
          plan={currentPlan}
          activeInstallation={activeInstallation}
          isGameRunning={isGameRunning}
          onClose={() => { if (currentPlan?.backend_operation_id) void CancelStage(currentPlan.backend_operation_id); setCurrentPlan(null); }}
          onApplyPlan={() => { if (currentPlan) void handleApplyPlan(currentPlan); }}
          onOpenRecovery={() => { setCurrentPlan(null); setActiveTab('operations'); void refreshOperations(); }}
        />
      )}

        {/* 6. Adopt Unmanaged Mod Modal */}
      {adoptTarget && (
        <AdoptModal
          item={adoptTarget}
          onClose={() => setAdoptTarget(null)}
          onConfirmAdopt={handleConfirmAdopt}
        />
      )}

        {/* 7. File Inspection Modal */}
      {inspectTarget && (
        <FileInspectModal
          key={`${activeInstallationId}:${inspectTarget.mod_id}`}
          item={inspectTarget}
          onClose={() => setInspectTarget(null)}
        />
      )}

        {/* 8. App Auto-Update Modal */}
        <AppUpdateModal
          isOpen={isAppUpdateOpen}
          onClose={handleCloseAppUpdate}
          updateState={appUpdateState}
          onCheckUpdate={handleCheckAppUpdate}
          onDownloadUpdate={handleDownloadAppUpdate}
          onInstallUpdate={handleInstallAppUpdate}
          onCancelUpdate={handleCancelAppUpdate}
          onOpenSettings={handleOpenAppUpdateSettings}
          isAndroid={isAndroidDevice}
        />

        {/* 9. 外部网站二次确认：确认后交给系统浏览器，客户端不再自己渲染。 */}
        {pendingExternal && (
          <ExternalLinkConfirm
            target={pendingExternal}
            onCancel={() => setPendingExternal(null)}
            onConfirm={() => {
              const target = pendingExternal;
              setPendingExternal(null);
              void openInSystemBrowser(target.url).catch(() => {
                showToast(t('externalLink.openFailed', { url: target.url }));
              });
            }}
          />
        )}
      </div>

      {instanceSwitch && (
        <InstanceSwitchOverlay title={instanceSwitch.title} detail={instanceSwitch.detail} />
      )}
    </div>
  );
}
