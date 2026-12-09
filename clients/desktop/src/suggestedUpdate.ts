/**
 * 建议更新的读侧：判定由 `index.html` 的启动守卫完成，这里只负责两件事——
 *
 * 1. 把守卫写在 `window.__SUBMODHUB_BOOT__.state.suggestion` 上的结论读成一个带类型的值；
 * 2. 记住「这个目标版本用户已经看过了」，别每次启动都弹同一张窗。
 *
 * 为什么要记「看过了」：建议更新不是强制更新，同一版被反复提示就等于强制。管理员把
 * 目标版本调高（例如落后 10 个补丁 → 12 个）时目标变了，提示会重新出现，这是对的。
 */

/** 守卫给出的建议更新结论。 */
export interface SuggestedUpdate {
  /** `version`：按管理员指定版本判定；`lag`：按落后服务端多少个大/小/补丁版本判定。 */
  rule: 'version' | 'lag';
  /** 命中落后规则时，是哪个维度先触发的（只用于文案解释）。 */
  dimension?: 'major' | 'minor' | 'patch';
  /** 建议达到的版本；`lag` 规则下就是服务端版本。 */
  target: string;
  clientVersion: string;
  serverVersion: string;
}

/** 记住「这个目标版本已经被用户关掉」，按目标版本区分。 */
const DISMISSED_KEY = 'submodhub.suggestedUpdate.dismissed';

type Storage = Pick<Window['localStorage'], 'getItem' | 'setItem'>;

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    // 隐私模式/禁用存储时 localStorage 会直接抛错；那只是「记不住」，不该影响更新提示。
    return null;
  }
}

/** 守卫没跑（老 HTML）、被拦下、或没命中建议规则时返回 null。 */
export function readSuggestedUpdate(): SuggestedUpdate | null {
  if (typeof window === 'undefined') return null;
  const boot = (window as unknown as { __SUBMODHUB_BOOT__?: { state?: { suggestion?: unknown } } }).__SUBMODHUB_BOOT__;
  const raw = boot?.state?.suggestion;
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<SuggestedUpdate>;
  if (typeof candidate.target !== 'string' || candidate.target.trim() === '') return null;
  if (candidate.rule !== 'version' && candidate.rule !== 'lag') return null;
  return {
    rule: candidate.rule,
    dimension: candidate.dimension,
    target: candidate.target.trim(),
    clientVersion: typeof candidate.clientVersion === 'string' ? candidate.clientVersion : '',
    serverVersion: typeof candidate.serverVersion === 'string' ? candidate.serverVersion : '',
  };
}

/** 这个建议是否已经被用户关掉过。 */
export function isSuggestedUpdateDismissed(target: string, storage: Storage | null = safeStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(DISMISSED_KEY) === target;
  } catch {
    return false;
  }
}

/** 用户关掉了建议更新窗口：记住目标版本，下次启动不再自动弹出。 */
export function rememberSuggestedUpdateDismissed(target: string, storage: Storage | null = safeStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(DISMISSED_KEY, target);
  } catch {
    // 存不下就退化成「每次启动都提示」，不影响功能本身。
  }
}
