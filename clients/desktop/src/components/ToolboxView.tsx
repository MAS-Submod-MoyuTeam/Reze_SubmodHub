import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, FileArchive, Loader2, Wrench } from 'lucide-react';
import type { Installation } from '../types/client';
import { useI18n } from '../i18n';
import {
  GetToolboxInfo,
  PickLocalArchive,
  PreviewZipAsSubmod,
  type ToolboxInfo,
  type ToolboxZipRequest,
} from '../wails';
import { listToolboxTools, ZIP_AS_SUBMOD_TOOL_ID, type ZipSubmodPreview } from '../toolbox/registry';

/**
 * 工具箱视图。
 *
 * 只做三件事：按注册表确认工具是否上线、收集工具参数、把「可执行的结果」交回 App。
 * 计划预览弹窗、执行事务、进度与回滚全部复用商店安装那一套——工具箱不是第二条
 * 安装链路，它只是另一条“从哪儿拿到 ZIP”的入口。
 */
export interface ToolboxApi {
  GetToolboxInfo: () => Promise<ToolboxInfo>;
  PickLocalArchive: () => Promise<string>;
  PreviewZipAsSubmod: (request: ToolboxZipRequest) => Promise<ZipSubmodPreview>;
}

export const defaultToolboxApi: ToolboxApi = {
  GetToolboxInfo,
  PickLocalArchive,
  PreviewZipAsSubmod,
};

export interface ToolboxViewProps {
  activeInstallation: Installation;
  isGameRunning: boolean;
  onPlanReady: (preview: ZipSubmodPreview) => void;
  /** 测试注入点；不传就用真实 Wails 绑定。 */
  api?: ToolboxApi;
}

type ToolStatus = 'idle' | 'picking' | 'previewing' | 'failed';

export const ToolboxView: React.FC<ToolboxViewProps> = ({
  activeInstallation,
  isGameRunning,
  onPlanReady,
  api = defaultToolboxApi,
}) => {
  const { t } = useI18n();
  const [info, setInfo] = useState<ToolboxInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [status, setStatus] = useState<ToolStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [pickedName, setPickedName] = useState<string | null>(null);

  // 注册表决定这个工具「有没有上线」：status 不是 'available' 就整段不渲染，
  // 免得半成品工具在界面上露出一个按不动的入口。
  const zipTool = useMemo(() => listToolboxTools().find((tool) => tool.id === ZIP_AS_SUBMOD_TOOL_ID), []);
  const instanceReady = activeInstallation.is_valid && activeInstallation.permission_state === 'authorized';
  const canPick = info ? info.can_pick_local_archive : true;
  const busy = status === 'picking' || status === 'previewing';
  const blockedReason = !instanceReady
    ? t('toolbox.blockedNoInstance')
    : isGameRunning
      ? t('toolbox.blockedGameRunning')
      : !canPick
        ? t('toolbox.blockedNoPicker')
        : null;

  useEffect(() => {
    let cancelled = false;
    void api
      .GetToolboxInfo()
      .then((value) => {
        if (!cancelled) setInfo(value);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setInfoError(describeError(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const startZipPlan = useCallback(async () => {
    if (busy || blockedReason) return;
    setStatus('picking');
    setError(null);
    setPickedName(null);
    let path: string;
    try {
      path = (await api.PickLocalArchive()).trim();
    } catch (cause) {
      setStatus('failed');
      setError(t('toolbox.zipPickFailed', { error: describeError(cause) }));
      return;
    }
    if (!path) {
      // 用户在对话框里取消：回到初始状态，不当作错误。
      setStatus('idle');
      return;
    }
    setPickedName(baseName(path));
    setStatus('previewing');
    try {
      const preview = await api.PreviewZipAsSubmod({ path, operation_id: `op_toolbox_${Date.now()}` });
      setStatus('idle');
      onPlanReady(preview);
    } catch (cause) {
      setStatus('failed');
      const message = describeError(cause);
      setError(message.includes('archive_not_installable')
        ? t('toolbox.zipNotInstallable')
        : t('toolbox.zipPreviewFailed', { error: message }));
    }
  }, [api, blockedReason, busy, onPlanReady, t]);

  // 页头只放「这个页面是什么」，不放任何工具的入口：工具会越来越多，页头只能有一份
  // 操作区，谁先上线谁占位就成了历史包袱。页头骨架、按钮、警示条照抄实例页 / 优先级分层
  // 的既有口径，视觉一致靠的是同一套类名，不是同一块位置。
  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-neutral-950">
      {/* Header */}
      <div className="p-3 sm:p-4 border-b border-neutral-800 bg-neutral-900/50 flex flex-col md:flex-row md:items-center justify-between gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-neutral-100">{t('toolbox.title')}</h2>
          </div>
          <p className="text-xs text-neutral-400 mt-0.5">{t('toolbox.subtitle')}</p>
        </div>
      </div>

      {/* Body：一个工具一段，各段自带入口。 */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-4">
        {infoError && (
          <div role="alert" className="flex items-start gap-2 rounded border border-rose-800 bg-rose-950/50 p-3 text-xs text-rose-200">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">{t('toolbox.infoFailed', { error: infoError })}</span>
          </div>
        )}

        {zipTool?.status === 'available' && (
          <section aria-labelledby="toolbox-zip-heading" className="p-4 rounded-xl border border-neutral-800 bg-neutral-900 space-y-3">
            <div>
              <h3 id="toolbox-zip-heading" className="text-sm font-semibold text-neutral-100">
                {t('toolbox.zipAsSubmod.title')}
              </h3>
              <p className="text-xs text-neutral-400 mt-0.5 leading-relaxed">{t('toolbox.zipAsSubmod.description')}</p>
            </div>

            <ol className="space-y-1 text-xs text-neutral-400">
              <li>1. {t('toolbox.zipStepPick')}</li>
              <li>2. {t('toolbox.zipStepInspect')}</li>
              <li>3. {t('toolbox.zipStepPlan')}</li>
            </ol>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => { void startZipPlan(); }}
                disabled={busy || Boolean(blockedReason)}
                aria-busy={busy}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer min-h-[36px] sm:min-h-0 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileArchive className="w-3.5 h-3.5" />}
                <span>
                  {status === 'picking'
                    ? t('toolbox.zipPicking')
                    : status === 'previewing'
                      ? t('toolbox.zipPreviewing')
                      : t('toolbox.zipPick')}
                </span>
              </button>
              {info && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-400 font-mono">
                  {t('toolbox.limitHint', { size: formatLimit(info.max_archive_bytes) })}
                </span>
              )}
            </div>

            {pickedName && (
              <p className="font-mono text-xs text-neutral-300 truncate" title={pickedName}>
                {t('toolbox.zipPicked', { name: pickedName })}
              </p>
            )}

            {blockedReason && <p className="text-xs text-neutral-500">{blockedReason}</p>}

            {error && (
              <div role="alert" className="flex items-start gap-2 rounded border border-rose-800 bg-rose-950/50 p-3 text-xs text-rose-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function formatLimit(bytes: number): string {
  if (!bytes) return '—';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(0)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/** 后端抛的是字符串错误（Wails 会把 Go 的 error 变成 Error），把可能的前缀去掉。 */
function describeError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return raw.replace(/^Error:\s*/, '').trim() || 'unknown_error';
}