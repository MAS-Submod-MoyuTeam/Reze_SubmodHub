/**
 * 一次请求的存活上限。
 *
 * 管理页的配置读取落在同一条存储锁后面：后端被数据库或磁盘拖住时，请求既不返回
 * 也不报错，`fetch` 的 promise 就一直悬着。界面于是停在「正在加载配置…」，而
 * 「失败 + 重试」那条路永远轮不到渲染——用户看到的是一句没有尽头的进行中。
 *
 * 截止时间不是把慢请求变快，而是把它变成一次可见的失败。读取配置的调用都经过
 * 这里，因此「后端不回应」只会表现为一条可重试的错误，而不是无限转圈。
 */

/** 未指定时的默认上限：一次设置读取不该比一次页面交互更久。 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

/** 超时的统一错误码：调用方据此换成人话，而不是把内部标记直接摆上界面。 */
export const REQUEST_TIMEOUT_CODE = 'request_timeout';

let timeoutOverrideMs: number | null = null;

/** 当前生效的截止时间；测试把覆盖值调小到几十毫秒。 */
export function requestTimeoutMs(): number {
  return timeoutOverrideMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
}

/** 覆盖截止时间（毫秒）；传 null 恢复默认。 */
export function setRequestTimeoutMs(ms: number | null): void {
  timeoutOverrideMs = ms;
}

/** 当前截止时间的整数秒，用于把「多久算超时」写进面向用户的文案。 */
export function requestTimeoutSeconds(): number {
  return Math.max(1, Math.round(requestTimeoutMs() / 1000));
}

/** 这件事是不是一次超时。 */
export function isRequestTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === REQUEST_TIMEOUT_CODE;
}

/**
 * 给 fetcher 套上一层截止时间。
 *
 * 截止不走「只传 AbortSignal、等底层实现自己中止」那条路：那样超时是否真的发生，
 * 取决于对方是否尊重 signal。这里用竞速来兜底——先到者决定结果，于是即便底层
 * 请求对 signal 无动于衷，界面也一定会收到一次可重试的失败，而不是永远等待。
 *
 * 调用方自己的 signal 也被尊重：它先中止时按中止原样冒泡，与超时区分开。
 */
export function boundedFetcher(
  fetcher: typeof fetch = fetch,
  timeoutMs: number = requestTimeoutMs(),
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const controller = new AbortController();
    const outer = init?.signal;
    if (outer?.aborted) throw outer.reason;
    const relayAbort = () => controller.abort(outer?.reason);
    outer?.addEventListener('abort', relayAbort, { once: true });

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(REQUEST_TIMEOUT_CODE));
        reject(new Error(REQUEST_TIMEOUT_CODE));
      }, timeoutMs);
    });

    try {
      return await Promise.race([fetcher(input, { ...init, signal: controller.signal }), deadline]);
    } catch (err) {
      if (timedOut) throw new Error(REQUEST_TIMEOUT_CODE);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      outer?.removeEventListener('abort', relayAbort);
    }
  }) as typeof fetch;
}