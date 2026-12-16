import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import wails from "@wailsio/runtime/plugins/vite";
import fs from "node:fs";
import path from "node:path";

const currentDir = import.meta.dirname ?? path.resolve(".");
const repoRoot = path.resolve(currentDir, "../../../../");
const desktopRoot = path.join(repoRoot, "clients/desktop");
const browserMode = process.env.VITE_BROWSER_MODE === "1";

// The repository-root VERSION file is the single source of truth for the
// release version; it is compiled into the bundle so the client can display it
// without calling native code.
const versionFile = path.join(repoRoot, "VERSION");
const appVersion = fs.existsSync(versionFile)
  ? fs.readFileSync(versionFile, "utf8").trim()
  : "0.0.0-dev";

// 强制更新守卫住在 `clients/desktop/index.html` 的内联脚本里，它读不到打包产物的
// `__APP_VERSION__`，所以版本必须在构建时写进那份 HTML 的 meta 标签。
const stampClientVersion = {
  name: "submodhub-client-version",
  transformIndexHtml: (html: string) => html.replaceAll("%CLIENT_VERSION%", appVersion),
};

export default defineConfig({
  root: desktopRoot,
  plugins: [react(), tailwindcss(), ...(browserMode ? [] : [wails(path.resolve(currentDir, "bindings"))]), stampClientVersion],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  resolve: {
    dedupe: ['@wailsio/runtime'],
    alias: {
      // `theme/`（仓库根共享包）也在打包依赖图里，但根目录没有 node_modules/react。
      // 精确映射到本应用自己的依赖，避免从 theme/ 向上解析失败或装进第二份 React。
      // 与 `clients/desktop/vite.config.ts` 保持同一份映射。
      "react": path.join(desktopRoot, "node_modules/react"),
      "react-dom": path.join(desktopRoot, "node_modules/react-dom"),
      "@": desktopRoot,
      "@wails-bindings": path.resolve(currentDir, "bindings/github.com/reze/submodhub/cmd/client"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
    proxy: browserMode
      ? {
          "/local": "http://127.0.0.1:18083",
          // 精灵包缩略图走本地资源通道（见 cmd/client/SubmodHub/spritethumbs.go）：
          // 浏览器调试模式也要能取到，否则列表只剩占位图。
          "/__spritethumb__": "http://127.0.0.1:18083",
          "/api": "https://rezehub.0721play.icu",
        }
      : undefined,
  },
  build: {
    outDir: path.join(currentDir, "dist"),
    emptyOutDir: true,
  },
});
