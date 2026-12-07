import React, { useEffect, useRef } from 'react';
import { Globe } from 'lucide-react';
import { useI18n } from '../i18n';
import type { ExternalTarget } from '../externalLink';

interface Props {
  target: ExternalTarget;
  /** 取消：留在原地，什么都不发生。 */
  onCancel: () => void;
  /** 确认：把地址交给系统浏览器，客户端不再接管外部网站。 */
  onConfirm: () => void;
}

/**
 * 离开应用前的二次确认。
 *
 * 简介里的链接是作者写的，点开就是离开 RezeHub 去一个第三方站点。默认焦点落在
 * 「取消」上，误按回车只会关掉弹窗，而不是把人送出去。目标地址整条显示出来——
 * 只报主机名的话，看不出到底要去哪个页面。
 */
export const ExternalLinkConfirm: React.FC<Props> = ({ target, onCancel, onConfirm }) => {
  const { t } = useI18n();
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-3 sm:p-4" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="external-link-confirm-title"
        aria-describedby="external-link-confirm-body"
        className="w-full max-w-md rounded-lg border border-neutral-700 bg-neutral-900 p-4 text-neutral-100 shadow-2xl"
      >
        <h2 id="external-link-confirm-title" className="flex items-center gap-2 text-sm font-semibold">
          <Globe className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{t('externalLink.confirmTitle')}</span>
        </h2>
        <p id="external-link-confirm-body" className="mt-2 text-xs leading-relaxed text-neutral-400">
          {t('externalLink.confirmBody', { host: target.host })}
        </p>
        <p className="mt-3 break-all rounded border border-neutral-800 bg-neutral-950 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-neutral-300">
          {target.url}
        </p>
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            ref={cancelRef}
            onClick={onCancel}
            className="min-h-[38px] rounded-md border border-neutral-700 bg-neutral-800 px-3 text-xs font-medium text-neutral-200 transition-colors hover:bg-neutral-700 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            {t('externalLink.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="min-h-[38px] rounded-md bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            {t('externalLink.continue')}
          </button>
        </div>
      </div>
    </div>
  );
};
