# @rezehub/theme —— 共享主题

Web 端（`web/`）与桌面/Android 客户端（`clients/desktop/`）共用的**唯一**样式来源。
两端的 `src/index.css` 都只做一件事：`@import "@rezehub/theme/theme.css"`。

## 目录

```
theme/
  theme.css            主题入口：Tailwind 引擎 + 主题调色板 + 基础层 + 字体 token
  base.css             与主题无关的基线（滚动条形状、安全区、无障碍、Wails 拖拽区）
  themes.ts            主题注册表（id / 展示名 / 明暗），全站唯一定义处
  ThemeProvider.tsx    主题运行期：读偏好 → 设 <html data-theme> → 暴露 useTheme()
  themes/reze-dark.css 当前唯一的正式主题（客户端设计语言）的调色板
```

## 为什么是「重定义调色板变量」

Tailwind v4 把 `bg-neutral-900`、`text-emerald-400` 这类工具类编译成
`background-color: var(--color-neutral-900)`。变量值可以在运行期被更具体的选择器覆盖，
所以：

- 两端组件**用同一套颜色词汇**（`bg-neutral-900` = 面板、`text-neutral-400` = 次要文字……）；
- 具体色值集中在 `themes/<id>.css` 的 `[data-theme]` 块里；
- 换主题 = 写一个新的 `[data-theme]` 块，**不必改组件**。

语义分配见 `themes/reze-dark.css` 顶部注释（`neutral-950` 页面底、`neutral-900` 面板、
`neutral-800` 浮起控件、`emerald-600` 主操作、`*-950/40` 语义提示条底色……）。

## 新增一个主题

1. 复制 `themes/reze-dark.css` 为 `themes/<id>.css`，把选择器改成
   `html[data-theme="<id>"]`（保留 `:root` 作为默认主题的兜底也可以）；
2. 在 `theme.css` 里加一行 `@import "./themes/<id>.css";`；
3. 在 `themes.ts` 的 `THEMES` 数组加一条 `{ id, label, scheme }`；
4. 需要「跟随系统」时，在 `ThemeProvider` 里加一个系统偏好监听（`prefers-color-scheme`）
   把 `setTheme` 指向对应主题。

设置面板只要遍历 `useTheme().themes` 渲染选项即可，无需认识具体主题。

## 运行期约定

- 主题属性落在 `<html data-theme="<id>">`，文档级副作用（`color-scheme`、
  `<meta name="theme-color">`）由 `ThemeProvider` 一并设置。
- 持久化键：`localStorage["rezehub.theme"]`。
- 未包 `ThemeProvider` 时 `useTheme()` 回退默认主题，不会崩。
- 首屏内联骨架（`web/index.html` 的 `#boot-splash`）与客户端强制更新窗口用的是
  硬编码的深色值——它们必须在 JS/CSS 打包产物到达前就画出来，无法引用变量；
  值对齐 `reze-dark` 即可。
