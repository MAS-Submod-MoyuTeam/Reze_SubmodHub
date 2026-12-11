/**
 * RezeHub 共享主题包的公共出口。
 *
 * 端侧用法：
 *   样式：`import '@rezehub/theme/theme.css'`（或直接 `@import` 到自己的 index.css）
 *   运行期：`<ThemeProvider>` 包住整棵树 + 需要时 `useTheme()`
 */
export {
  DEFAULT_THEME_ID,
  THEMES,
  isThemeId,
  resolveThemeId,
  themeMeta,
} from './themes';
export type { ThemeMeta, ThemeScheme } from './themes';
export { ThemeProvider, useTheme } from './ThemeProvider';
export type { ThemeProviderProps } from './ThemeProvider';
