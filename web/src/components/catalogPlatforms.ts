/**
 * 目录页的平台筛选项。macOS 只在网页端提供下载，Linux 暂无计划。
 *
 * 单独成模块而不是放在 CatalogView 里：筛选项是页面契约的一部分，测试只需要
 * 这份清单，不该为了它把整个页面（含 AppContext）的依赖图拉进 Node 测试。
 */
export const CATALOG_PLATFORM_FILTERS = [
  { id: 'all', labelKey: 'catalog.platformAll' },
  { id: 'windows', labelKey: null, label: 'Windows' },
  { id: 'android', labelKey: null, label: 'Android' },
  { id: 'macos', labelKey: null, label: 'macOS' },
] as const;
