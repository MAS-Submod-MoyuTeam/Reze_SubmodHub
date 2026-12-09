import React from 'react';

/**
 * 顶部进度横条的展示骨架。
 *
 * 安装/卸载（ExecutionProgressBar）和文件完整性校验（IntegrityVerifyProgressBar）
 * 是两套完全不同的数据来源：前者读事务 session，后者读一次遍历的计数。
 * 但它们在界面上必须长得一模一样——都贴在标题栏下面、用同一条轨道。
 * 所以这里只保留「怎么画」，不涉及任何业务状态，颜色/百分比/文案全由调用方给。
 */

interface ProgressTrackProps {
  /** 已完成的百分比（0-100）。 */
  percent: number;
  /** Tailwind 背景色类名，例如 `bg-emerald-500`。 */
  barClass: string;
  /** 总量未知时用脉冲条表示「还在跑」，而不是假装 0%。 */
  indeterminate?: boolean;
}

export const ProgressTrack: React.FC<ProgressTrackProps> = ({ percent, barClass, indeterminate = false }) => (
  <div
    className="h-1.5 overflow-hidden rounded bg-neutral-800"
    role="progressbar"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={percent}
  >
    <div
      className={`h-full ${barClass} transition-[width] duration-200 ${indeterminate ? 'animate-pulse' : ''}`}
      style={{ width: `${percent}%` }}
    />
  </div>
);

export interface ProgressStripProps {
  /** 整条横条的可读名称：横条本身不是按钮，读屏要靠它说明这是什么进度。 */
  ariaLabel: string;
  icon: React.ReactNode;
  title: React.ReactNode;
  /** 阶段说明；窄屏隐藏，宽度不足时标题优先。 */
  description?: React.ReactNode;
  /** 标题右侧的附加徽标（快照号、通信异常等）。 */
  badges?: React.ReactNode;
  /** 右侧计数与操作按钮。 */
  actions?: React.ReactNode;
  percent: number;
  barClass: string;
  indeterminate?: boolean;
  /** 轨道下方的一行等宽提示（当前文件 / 当前目标）。 */
  footer?: React.ReactNode;
}

export const ProgressStrip: React.FC<ProgressStripProps> = ({
  ariaLabel,
  icon,
  title,
  description,
  badges,
  actions,
  percent,
  barClass,
  indeterminate = false,
  footer,
}) => (
  <div
    role="status"
    aria-label={ariaLabel}
    className="shrink-0 border-b border-neutral-800 bg-neutral-900/95 px-4 py-2.5 text-xs text-neutral-200 backdrop-blur-xs"
  >
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-1.5">
      <div className="flex items-center gap-2 min-w-0">
        {icon}
        <span className="font-semibold text-neutral-100 truncate">{title}</span>
        {description !== undefined && description !== null && description !== '' && (
          <span className="text-neutral-400 text-[11px] truncate hidden md:inline">— {description}</span>
        )}
        {badges}
      </div>

      <div className="flex items-center gap-3 shrink-0 text-[11px] self-end sm:self-auto font-mono">
        {actions}
      </div>
    </div>

    <ProgressTrack percent={percent} barClass={barClass} indeterminate={indeterminate} />

    {footer && (
      <div className="mt-1 text-[10px] text-neutral-400 truncate font-mono">{footer}</div>
    )}
  </div>
);
