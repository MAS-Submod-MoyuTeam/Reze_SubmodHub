/**
 * Web 端「界面状态 ↔ 地址」的唯一 owner。
 *
 * 顶栏的每个标签、以及详情弹窗，都必须有地址：地址是唯一能被分享、被收藏、
 * 被新标签页打开、被浏览器前进后退驱动的表示。把它们散在各个组件里做
 * `history.pushState`，后退键的行为就会随点过什么而变，没人能预测。
 *
 * 这里只做纯函数（解析 + 决定历史动作），真正的 history 调用留在 `App.tsx`：
 * 组件不该被 history API 的细节污染，测试也能直接断言路径。
 *
 * 路径约定：
 *
 *   /modlist          模组目录（`/` 与空路径是它的别名，落地时会被 replace 成它）
 *   /publish          发布（作者工作台）
 *   /review           审核
 *   /setting          设置
 *   /mod/<mod_id>     详情弹窗打开着；分享链接就是这个形状
 */
import { isModID, modLinkPath } from '../../ui/mod-link';

/** 顶栏标签。定义在这里而不是 context：地址与标签是同一个概念的两面。 */
export type NavTab = 'catalog' | 'author' | 'reviewer' | 'admin';

/** 标签 → 地址。改这里就等于改了所有顶栏链接。 */
export const NAV_PATHS: Record<NavTab, string> = {
  catalog: '/modlist',
  author: '/publish',
  reviewer: '/review',
  admin: '/setting',
};

/** 目录页地址；关闭详情就回到这里。 */
export const CATALOG_PATH = NAV_PATHS.catalog;

export const NAV_TABS = Object.keys(NAV_PATHS) as NavTab[];

/** 标签的地址。 */
export function navPath(tab: NavTab): string {
  return NAV_PATHS[tab];
}

/** 从当前地址取出该显示的标签；认不出的地址落到目录。 */
export function tabFromLocation(location: { pathname: string } | null | undefined): NavTab {
  const path = normalizePath(location?.pathname);
  for (const tab of NAV_TABS) {
    if (path === navPath(tab)) return tab;
  }
  return 'catalog';
}

/** 从当前地址取出应该打开的 mod id；不是详情地址就返回 null。 */
export function modIDFromLocation(location: { pathname: string } | null | undefined): string | null {
  const path = normalizePath(location?.pathname);
  const match = /^\/mod\/([^/]+)$/.exec(path);
  if (!match) return null;
  const id = match[1];
  return isModID(id) ? id : null;
}

/** 地址对应的完整界面状态。详情只会从目录打开，因此落地时标签就是目录。 */
export interface Route {
  tab: NavTab;
  modID: string | null;
}

export function parseRoute(location: { pathname: string } | null | undefined): Route {
  const modID = modIDFromLocation(location);
  return { tab: modID ? 'catalog' : tabFromLocation(location), modID };
}

/** 详情打开时的地址。 */
export function pathForMod(modID: string): string {
  return modLinkPath(modID);
}

/**
 * 我们压进历史的那条详情记录带两个标记：
 *
 *   - `modDetail`：这条地址是我们自己压出来的，还是用户直接用分享链接落地的。
 *     前者可以 `back()` 退回上一条；后者下面没有我们的上一页，`back()` 会把用户
 *     带出站点，只能 `replace`。
 *   - `from`：打开详情时停在哪个标签的地址上。关闭时如果用户还在同一个标签，
 *     `back()` 就是正确的「回到刚才那一页」；如果他在这期间点了别的标签，
 *     目标已经换页了，必须直接 `replace` 成那个标签，否则会先闪回旧标签。
 */
export interface ModDetailHistoryState {
  modDetail: string;
  from?: string;
}

export function modDetailHistoryState(modID: string, from: string = CATALOG_PATH): ModDetailHistoryState {
  return { modDetail: modID, from };
}

export function isOwnModDetailEntry(state: unknown): boolean {
  return Boolean(state) && typeof state === 'object' && 'modDetail' in (state as Record<string, unknown>);
}

/** 那条详情记录是从哪个地址压出来的；不是我们的记录就是 null。 */
export function modDetailFrom(state: unknown): string | null {
  if (!isOwnModDetailEntry(state)) return null;
  const from = (state as ModDetailHistoryState).from;
  return typeof from === 'string' ? normalizePath(from) : null;
}

export type HistoryAction =
  | { kind: 'push'; path: string; state: ModDetailHistoryState | null }
  | { kind: 'back' }
  | { kind: 'replace'; path: string }
  | { kind: 'none' };

/**
 * 界面状态变化后应该做的历史动作。
 *
 * - 打开详情：压一条带标记的新历史，「后退」自然就是关掉它；
 * - 关闭我们自己压出来的详情、且用户还停在同一标签：`back()` 回那一页，
 *   不在历史里多留一条同样的地址（否则「后退」会把刚关掉的详情重新打开）；
 * - 关闭详情但用户已经换了标签：目标是另一个地址，直接 `replace`；
 * - 关闭用户直接落地的那条详情（分享链接进站）：没有可退的上一页，`replace`；
 * - 标签切换：地址换成该标签的路径，`push` 一条，后退等于回到上一个标签；
 * - 当前地址已经是目标：什么都不做，别把同一个页面压成两条记录；
 * - 当前地址是 `/` 这种别名：`replace` 成规范地址，不额外多一条记录。
 */
export function routeActionFor(
  state: Route,
  location: { pathname: string; state?: unknown },
): HistoryAction {
  if (state.modID) {
    const next = pathForMod(state.modID);
    // 同一个详情地址（含结尾斜杠的写法）已经在地址栏里，压历史只会让「后退」空转。
    if (normalizePath(location.pathname) === next) return { kind: 'none' };
    return { kind: 'push', path: next, state: modDetailHistoryState(state.modID, navPath(state.tab)) };
  }

  const target = navPath(state.tab);
  if (isDetailPath(location.pathname)) {
    const own = isOwnModDetailEntry(location.state);
    const from = modDetailFrom(location.state);
    if (own && from === target) return { kind: 'back' };
    return { kind: 'replace', path: target };
  }
  if (isAliasPath(location.pathname)) return { kind: 'replace', path: target };
  if (normalizePath(location.pathname) === target) return { kind: 'none' };
  return { kind: 'push', path: target, state: null };
}

/** `/mod/<任意东西>`：地址栏里躺着的是一条详情地址。 */
function isDetailPath(pathname: string | undefined): boolean {
  return /^\/mod(\/|$)/.test(normalizePath(pathname));
}

/** `/` 与空路径是目录的别名：它们合法，但不是规范地址。 */
function isAliasPath(pathname: string | undefined): boolean {
  const path = normalizePath(pathname);
  return path === '' || path === '/';
}

function normalizePath(pathname: string | undefined): string {
  const raw = typeof pathname === 'string' ? pathname : '';
  if (raw === '' || raw === '/') return raw === '/' ? '/' : '';
  // 去掉结尾斜杠：`/modlist/` 与 `/modlist` 是同一个页面。
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}