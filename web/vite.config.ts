import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'path';
import {defineConfig} from 'vite';

// The repository-root VERSION file is the single source of truth for the
// release version; it is compiled into the bundle for display in the UI.
const versionFile = path.resolve(__dirname, '../VERSION');
const appVersion = fs.existsSync(versionFile)
  ? fs.readFileSync(versionFile, 'utf8').trim()
  : '0.0.0-dev';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    resolve: {
      alias: [
        // `theme/`（仓库根共享包）也在打包依赖图里，但根目录没有 node_modules/react。
        // 这里把 react / react-dom（含子路径）精确映射到本应用自己的依赖，避免
        // 从 theme/ 向上解析失败或装进第二份 React。
        { find: /^react$/, replacement: path.resolve(__dirname, 'node_modules/react') },
        { find: /^react\/(.*)$/, replacement: path.resolve(__dirname, 'node_modules/react/$1') },
        { find: /^react-dom$/, replacement: path.resolve(__dirname, 'node_modules/react-dom') },
        { find: /^react-dom\/(.*)$/, replacement: path.resolve(__dirname, 'node_modules/react-dom/$1') },
        { find: '@', replacement: path.resolve(__dirname, '.') },
      ],
    },
    server: {
      proxy: { '/api': { target: process.env.SUBMODHUB_API_TARGET || 'https://rezehub.0721play.icu', changeOrigin: true } },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
