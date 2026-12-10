import { fetchPublishedMod, type CatalogEntry } from '../../../ui/catalog-api';
import type { ModSummary } from './types/client';

/**
 * 目录条目 → 列表与详情共用的 ModSummary。
 *
 * 目录整份拉取与「按 id 打开一条分享链接」都从这里出：两处各写一份映射，
 * 迟早会在字段上漂移，而 latest_version_id / size_bytes / sha256 是会一路流进
 * 安装链路的字段，错了不是显示问题而是装错包。
 */
export function toModSummary(entry: CatalogEntry, unknownAuthor: string): ModSummary {
  const { mod, version } = entry;
  return {
    id: mod.id,
    title: mod.title,
    summary: mod.summary || {},
    description: (mod.description && Object.keys(mod.description).length > 0 ? mod.description : mod.summary) || {},
    author: mod.author || { id: '', display_name: unknownAuthor },
    category: mod.category || 'submod',
    tags: mod.tags || [],
    supported_platforms: mod.supported_platforms || [],
    mas_version_range: mod.mas_version_range || '',
    latest_version_id: version.id,
    latest_version: version.version,
    size_bytes: version.size_bytes,
    sha256: version.sha256,
    updated_at: '',
    downloads_count: mod.downloads_count || 0,
  };
}

/**
 * 目录里没有的链接：按 id 向服务端要一次详情。
 *
 * 「登录后可见」的模组不会出现在客户端的目录里——客户端不带登录态，服务端按匿名
 * 处理——但详情接口保留 unlisted 语义，按 id 仍然可读。这是分享链接与 Web
 * 「在客户端中打开」唯一的入口。
 *
 * 取回的模组只用于这一次详情，**不写回目录**：写回会让它出现在列表、搜索与标签
 * 聚合里，等于把它重新公开了一次。取不到时返回 null，由调用方提示链接失效。
 */
export async function fetchLinkedMod(
  modID: string,
  base: string,
  unknownAuthor: string,
  fetcher: typeof fetch = fetch,
): Promise<ModSummary | null> {
  try {
    return toModSummary(await fetchPublishedMod(modID, base, fetcher), unknownAuthor);
  } catch {
    return null;
  }
}
