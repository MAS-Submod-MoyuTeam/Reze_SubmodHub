/**
 * 外部网站链接的识别与点击拦截。
 *
 * 客户端没有 HTML 路由：界面切换靠 state，唯一的 `<a href>` 来自模组简介 /
 * 发行说明里的 Markdown。WebView 默认行为是把整个页面换成那个站点，应用界面
 * 连同自绘标题栏一起消失——这正是要拦下来的那一步。
 *
 * 这里只做纯逻辑：什么算「外部网站」、一次点击要不要拦。弹确认是
 * `components/ExternalLinkConfirm.tsx`，确认后由 `wails.openInSystemBrowser`
 * 交给系统浏览器——外部网站不由客户端接管。
 */

export interface ExternalTarget {
  /** 规范化后的绝对地址：内嵌浏览器与系统浏览器都直接用它。 */
  url: string;
  /** 展示用主机名；非默认端口一起显示，免得 `:8080` 与 `:80` 看起来是同一个站点。 */
  host: string;
}

/**
 * 把 href 认成外部网站地址；认不出就返回 null。
 *
 * 只接受绝对 http(s)：`mailto:`/`tel:` 进了内嵌浏览器也只会白屏，相对路径则
 * 属于应用自己的资源，不该当成外部站点。调用方拿到 null 必须放行，不要自己
 * 拼一个地址出来。
 */
export const parseExternalTarget = (raw: string | null | undefined): ExternalTarget | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  return { url: parsed.toString(), host };
};

/** 点击事件里判断拦截真正需要的那几个字段；DOM 事件天然满足。 */
export interface LinkClickShape {
  defaultPrevented?: boolean;
  button?: number;
  target: EventTarget | null;
}

/**
 * 从一次点击里解出外部目标：是外部链接就返回目标，否则 null。
 *
 * 只看不带修饰键的普通左键。中键/右键/⌘ 点击在 WebView 里没有「新标签页」
 * 语义，拦下来比放行更可预期——放行就是整个应用被替换掉。
 */
export const resolveExternalClick = (event: LinkClickShape): ExternalTarget | null => {
  if (event.defaultPrevented) return null;
  if ((event.button ?? 0) !== 0) return null;
  const node = event.target as Element | null;
  const anchor = typeof node?.closest === 'function' ? (node.closest('a[href]') as HTMLAnchorElement | null) : null;
  if (!anchor) return null;
  return parseExternalTarget(anchor.getAttribute('href'));
};
