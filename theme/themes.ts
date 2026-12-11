/**
 * 主题注册表 —— 全站可用主题的**唯一清单**。
 *
 * 一个主题 = 一段 `theme/themes/<id>.css` 里 `html[data-theme="<id>"]` 下的调色板
 * 变量覆盖。这里的 meta 只描述「怎么展示它、要不要跟随系统」，真正的颜色在 CSS。
 *
 * 目前只注册 `reze-dark`（客户端设计语言）。新增主题的步骤见 `theme/README.md`：
 * 1) 复制 `themes/reze-dark.css` 为 `themes/<id>.css` 并改 `html[data-theme]` 选择器；
 * 2) 在 `theme.css` 里 `@import` 它；
 * 3) 在下面 `THEMES` 数组里加一条 meta；
 * 4) `ThemeProvider` / 设置面板会自动出现这一项，无需改组件。
 */

export type ThemeScheme = 'dark' | 'light';

export interface ThemeMeta {
  /** 与 `<html data-theme>` 及 CSS 选择器一致。 */
  id: string;
  /** 界面上展示的名字（走 i18n key，缺省回退到 label）。 */
  label: string;
  /** 供明暗判断与 `color-scheme` / `<meta name="theme-color">` 使用。 */
  scheme: ThemeScheme;
}

/** 默认主题：用户没选过、或存了已下线的主题时回退到这里。 */
export const DEFAULT_THEME_ID = 'reze-dark';

/** 当前正式主题只有一套；数组是给后续扩展预留的正式入口。 */
export const THEMES: readonly ThemeMeta[] = [
  { id: 'reze-dark', label: 'Reze Dark', scheme: 'dark' },
];

const THEME_IDS = new Set(THEMES.map((theme) => theme.id));

/** 判断一个任意字符串是不是已注册的主题 id（用于读取持久化偏好时兜底）。 */
export function isThemeId(value: unknown): value is string {
  return typeof value === 'string' && THEME_IDS.has(value);
}

/** 主题不存在时回退默认，避免把 `data-theme` 设成空/脏值导致调色板整体失效。 */
export function resolveThemeId(value: unknown): string {
  return isThemeId(value) ? value : DEFAULT_THEME_ID;
}

export function themeMeta(id: string): ThemeMeta {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}
