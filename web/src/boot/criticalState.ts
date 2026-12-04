/**
 * 首屏阻塞加载：登录态 + 界面语言覆盖。
 *
 * 这两条请求决定「这一屏是谁的、用哪种语言说话」，都必须先有结果，页面才能渲染：
 *
 * - 登录态晚到 → 顶栏先按游客渲染（少「发布」标签、显示「登录」按钮），
 *   一两百毫秒后整条顶栏换成用户名与更多标签，看起来像页面自己跳了一下；
 * - 覆盖文档晚到 → 文案先按代码基线渲染，随后整屏文字重排成管理员改过的译文。
 *
 * 所以调用方（`BootGate`）在这两条落地之前只显示加载画面。i18n 失败可以接受
 * （退回基线即可，界面不会变成键名）；登录态失败不行——「没问到」不等于「没登录」，
 * 那种情况必须停在可重试的失败态，不能猜一个游客身份继续渲染。
 */
import { apiBase } from '../apiBase';
import { readSession, type Session } from '../../../ui/auth-api';
import { fetchI18nOverrides } from '../../../ui/i18n-api';
import { parseOverrideMap, type OverrideMap } from '../i18n/overrides';
import { boundedFetcher } from '../requestDeadline';

/**
 * 首屏的截止时间比交互请求更短：用户盯着一块空屏，20 秒和 10 秒的体感差一倍。
 * 超时不是把请求变快，而是把它变成一张带「重试」的失败屏。
 */
export const BOOT_REQUEST_TIMEOUT_MS = 10_000;

/** 登录态拿不到时的错误码：闸门据此显示重试界面，而不是假装访客。 */
export const BOOT_SESSION_CODE = 'session_unavailable';

/** 首屏加载失败。带着可展示的错误码，不把上游的原始异常串直接摆上界面。 */
export class BootStateError extends Error {
  readonly code: string;

  constructor(code: string, options?: { cause?: unknown }) {
    super(code, options);
    this.name = 'BootStateError';
    this.code = code;
  }
}

export interface CriticalState {
  /** 服务端会话：`user` 为 null 表示确认过的未登录，而不是「还没问到」。 */
  session: Session;
  /** 服务端覆盖文档（已收敛成安全形状）；加载失败时为空对象，界面走代码基线。 */
  overrides: OverrideMap;
  /** 覆盖文档这次没拿到。登录态不受影响，页面照常渲染。 */
  overridesUnavailable: boolean;
}

export interface CriticalStateOptions {
  /** API 根；默认与全站一致（`apiBase()`）。测试注入固定地址。 */
  base?: string;
  fetcher?: typeof fetch;
  /** 单条请求的截止时间；测试调到几十毫秒。 */
  timeoutMs?: number;
}

/** 把任意上游异常收敛成界面上那行错误码。 */
export function bootErrorCode(error: unknown): string {
  if (error instanceof BootStateError) return error.code;
  if (error instanceof Error && error.message) return error.message;
  return 'unknown_error';
}

/**
 * 并行取登录态与覆盖文档，任一条落地都不算「全部完成」。
 *
 * 两条各自计时：一条被后端拖住时，另一条仍然按自己的截止时间返回，
 * 不会因为共用同一个 signal 而一起被判超时。
 */
export async function loadCriticalState(options: CriticalStateOptions = {}): Promise<CriticalState> {
  const base = options.base ?? apiBase();
  const timeoutMs = options.timeoutMs ?? BOOT_REQUEST_TIMEOUT_MS;
  const fetcher = options.fetcher ?? fetch;

  const [sessionResult, i18nResult] = await Promise.allSettled([
    readSession(base, boundedFetcher(fetcher, timeoutMs)),
    fetchI18nOverrides(base, boundedFetcher(fetcher, timeoutMs)),
  ]);

  if (sessionResult.status === 'rejected') {
    throw new BootStateError(BOOT_SESSION_CODE, { cause: sessionResult.reason });
  }

  return {
    session: sessionResult.value,
    overrides: i18nResult.status === 'fulfilled' ? parseOverrideMap(i18nResult.value.overrides) : {},
    overridesUnavailable: i18nResult.status === 'rejected',
  };
}
