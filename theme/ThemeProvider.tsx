import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_THEME_ID, resolveThemeId, themeMeta, THEMES, type ThemeMeta } from './themes';

/**
 * 主题功能框架。
 *
 * 目标：Web 与客户端共用同一套主题系统，目前只落地一套主题（`reze-dark`），
 * 但「怎么存、怎么套、怎么切换」的骨架先定死，后面加主题不用再动组件与入口。
 *
 * 落地方式：主题是一个写在 `<html data-theme="<id>">` 上的属性，颜色由
 * `theme/themes/<id>.css` 的 `[data-theme]` 块覆盖 Tailwind 调色板变量得到。
 * Provider 只负责三件事：读偏好 → 设属性 → 暴露 `setTheme`。
 *
 * 为什么把 `data-theme` 设在 `<html>` 而不是某个 React 根节点：
 * - 滚动条、`color-scheme`、`<meta name="theme-color">` 都是文档级的；
 * - 主题属性要在 React 之外也能生效（比如构建前的内联骨架、强制更新窗口）。
 */

const STORAGE_KEY = 'rezehub.theme';

interface ThemeContextValue {
  /** 当前主题 id。 */
  themeId: string;
  /** 当前主题元数据。 */
  theme: ThemeMeta;
  /** 全部可用主题（渲染设置项用）。 */
  themes: readonly ThemeMeta[];
  /** 切换主题；非法 id 会被忽略。 */
  setTheme: (id: string) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

/** 读持久化的主题偏好。存储不可用（隐私模式 / 测试环境）时静默回退默认主题。 */
function readStoredTheme(): string {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return resolveThemeId(raw);
  } catch {
    return DEFAULT_THEME_ID;
  }
}

/** 把主题属性与文档级副作用（color-scheme、theme-color）应用到 `<html>`。 */
function applyTheme(id: string): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', id);

  const meta = themeMeta(id);
  root.style.colorScheme = meta.scheme;

  // 移动端浏览器地址栏配色跟随主题底：深色主题用近黑，浅色用白。
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) {
    themeColor.setAttribute('content', meta.scheme === 'dark' ? '#0a0a0a' : '#ffffff');
  }
}

export interface ThemeProviderProps {
  /** 初始主题（SSR / 测试 / 内联引导脚本可注入）；省略则读存储。 */
  initialTheme?: string;
  children: React.ReactNode;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({ initialTheme, children }) => {
  const [themeId, setThemeIdState] = useState<string>(() =>
    resolveThemeId(initialTheme ?? readStoredTheme()),
  );

  // 首帧与每次切换都同步到 <html>：用 layout effect 语义（这里用 effect + 同步属性）
  // 避免出现「先按默认主题画一帧再跳」的闪烁。
  useEffect(() => {
    applyTheme(themeId);
  }, [themeId]);

  const setTheme = useCallback((id: string) => {
    if (!THEMES.some((theme) => theme.id === id)) return;
    setThemeIdState(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // 存储不可用不影响本次会话内的切换。
    }
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ themeId, theme: themeMeta(themeId), themes: THEMES, setTheme }),
    [themeId, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

/** 读取主题上下文。未包 Provider 时回退默认主题，避免组件树直接崩。 */
export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (ctx) return ctx;
  return {
    themeId: DEFAULT_THEME_ID,
    theme: themeMeta(DEFAULT_THEME_ID),
    themes: THEMES,
    setTheme: () => {},
  };
}
