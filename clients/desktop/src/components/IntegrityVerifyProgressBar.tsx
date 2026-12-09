import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';
import { ProgressStrip } from './ProgressStrip';

interface IntegrityVerifyProgressBarProps {
  /** 已经核对完的模组数。 */
  done: number;
  /** 本轮要核对的模组总数。 */
  total: number;
  /** 正在核对的那个模组名；为空表示还在准备扫描。 */
  currentTitle?: string;
}

/**
 * 文件完整性校验的顶部进度条。
 *
 * 这一步是一次前端循环（逐个模组取账本清单并比哈希），没有后端事务 session，
 * 所以不能塞进 ExecutionProgressBar，但轨道与横条外观必须和它一致——校验可能要跑
 * 上百个文件，没有进度用户会以为按钮卡住了。
 */
export const IntegrityVerifyProgressBar: React.FC<IntegrityVerifyProgressBarProps> = ({
  done,
  total,
  currentTitle,
}) => {
  const { t } = useI18n();
  const indeterminate = total <= 0;
  const percent = indeterminate ? 25 : Math.min(100, Math.round((done / total) * 100));

  return (
    <ProgressStrip
      ariaLabel={t('app.verifyProgressAria')}
      icon={<ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 animate-spin motion-reduce:animate-none" />}
      title={t('app.verifyProgressTitle')}
      description={currentTitle ? t('app.verifyProgressCurrent', { title: currentTitle }) : t('app.verifyProgressPreparing')}
      actions={
        <span className="tabular-nums text-neutral-300">
          {t('app.verifyProgressCounter', { percent, done, total })}
        </span>
      }
      percent={percent}
      barClass="bg-emerald-500"
      indeterminate={indeterminate}
    />
  );
};
