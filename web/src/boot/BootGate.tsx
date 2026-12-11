/**
 * 首屏闸门：确认「谁在访问」与「用哪种语言说话」之前，一个字的页面内容都不渲染。
 *
 * 为什么必须挡在 React 树最外面：登录态晚了，顶栏会先按游客画一遍再换成用户名；
 * 覆盖文档晚了，整屏文案会先按基线画一遍再重排。两种闪现都发生在第一帧之后，
 * 用组件内部的 loading 标记兜不住——组件已经在渲染了。
 *
 * 挡法分三层：
 *   1. `index.html` 里的静态骨架在 JS 下载执行期间就占住屏幕（那时 React 还没跑）；
 *   2. 本组件在自己的加载期间只画同一张骨架，并在第一次 layout 之后撤掉静态那份，
 *      两份不会同时可见，交接处也不会出现空白；
 *   3. 拿到结果才 `children(state)`——登录态与覆盖文档作为初始值往下传，
 *      首帧就是真实身份与真实译文。
 *
 * 登录态失败时停在带「重试」的失败屏：没问到 ≠ 没登录，猜成游客是另一类错误。
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  browserLanguages,
  defaultStorage,
  readStoredLang,
  resolveLangPreference,
  translate,
  type TVars,
} from '../i18n';
import { bootErrorCode, loadCriticalState, type CriticalState } from './criticalState';
/** 静态骨架的 id，与 `index.html` 里的那份是同一个约定。 */
export const BOOT_SPLASH_ID = 'boot-splash';

/** 闸门文案的取值函数：签名与 `useI18n().t` 一致，方便文案与组件共用一套键。 */
type GateT = (key: string, vars?: TVars) => string;

/**
 * 闸门自己的文案只能走基线字典：覆盖文档正是还没拿到的东西。
 *
 * 这里也不挂 `LangProvider`——它要等覆盖文档就位才该出现，而闸门必须在那之前
 * 就能画出来；语言按本地偏好判定，与 `LangProvider` 的首帧规则是同一套。
 */
function useGateTranslator(): GateT {
  return useMemo(() => {
    const lang = resolveLangPreference({
      stored: readStoredLang(defaultStorage()),
      languages: browserLanguages(),
    });
    return (key, vars) => translate(lang, key, vars);
  }, []);
}

function removeBootSplash(): void {
  if (typeof document === 'undefined') return;
  document.getElementById(BOOT_SPLASH_ID)?.remove();
}

const BootSplash: React.FC = () => {
  const t = useGateTranslator();
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="boot-splash"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-neutral-950 text-neutral-100"
    >
      <div className="text-lg font-semibold tracking-tight">RezeHub</div>
      <div
        aria-hidden="true"
        className="h-7 w-7 animate-spin rounded-full border-2 border-neutral-700 border-t-emerald-600"
      />
      <p className="text-sm text-neutral-300">{t('boot.checking')}</p>
    </div>
  );
};

const BootFailure: React.FC<{ error: string; onRetry: () => void }> = ({ error, onRetry }) => {
  const t = useGateTranslator();
  return (
    <div
      role="alert"
      data-testid="boot-failure"
      className="flex min-h-screen min-h-[100dvh] items-center justify-center bg-neutral-800/70 p-6 text-neutral-100"
    >
      <div className="w-full max-w-md rounded-xl border border-neutral-800 bg-neutral-900 p-6 shadow-sm">
        <h1 className="text-base font-semibold text-white">{t('boot.failedTitle')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-neutral-300">{t('boot.failedDetail')}</p>
        <p className="mt-3 font-mono text-xs text-neutral-400">{t('boot.failedCode', { error })}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-5 inline-flex items-center rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
        >
          {t('common.retry')}
        </button>
      </div>
    </div>
  );
};

export interface BootGateProps {
  /** 结果到手后才调用；参数就是首帧要用的登录态与覆盖文档。 */
  children: (state: CriticalState) => React.ReactNode;
  /** 测试注入；默认真的打两条首屏请求。 */
  load?: () => Promise<CriticalState>;
}

/**
 * 闸门里不该出现第二份 `LangProvider`：它与 `children` 里那份同一个类型、
 * 在同一个树位置，React 会当成「同一个组件换了 props」而复用旧 state——
 * 于是真正的 Provider 拿着闸门留下的空覆盖继续渲染。
 */
export const BootGate: React.FC<BootGateProps> = ({ children, load = loadCriticalState }) => {
  const [phase, setPhase] = useState<
    { kind: 'booting' } | { kind: 'checking' } | { kind: 'ready'; state: CriticalState } | { kind: 'failed'; error: string }
  >({ kind: 'booting' });
  // 每次重试递增：慢的那一次结果回来时如果已经不是最新一次，就不该改状态。
  const attemptRef = useRef(0);

  const start = useCallback(() => {
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    setPhase({ kind: 'checking' });
    void load().then(
      (state) => {
        if (attempt === attemptRef.current) setPhase({ kind: 'ready', state });
      },
      (error: unknown) => {
        if (attempt === attemptRef.current) setPhase({ kind: 'failed', error: bootErrorCode(error) });
      },
    );
  }, [load]);

  // 只在挂载时开跑：`load` 换成新函数（调用方写内联箭头是常态）不该触发第二次阻塞。
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    start();
  }, [start]);

  /**
   * 撤静态骨架放在 layout effect：被动 effect 时浏览器可能已经画过一帧，
   * 那一帧里静态骨架会盖住刚刚渲染好的内容，看起来像闪了一下。
   */
  useLayoutEffect(() => {
    if (phase.kind === 'booting') return;
    removeBootSplash();
  }, [phase.kind]);

  if (phase.kind === 'ready') return <>{children(phase.state)}</>;
  if (phase.kind === 'booting') return null;
  if (phase.kind === 'failed') return <BootFailure error={phase.error} onRetry={start} />;
  return <BootSplash />;
};
