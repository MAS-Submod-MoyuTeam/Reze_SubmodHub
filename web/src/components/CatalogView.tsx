import React, { useCallback, useEffect, useState, useMemo } from 'react';
import { apiBase } from '../apiBase';
import { useApp } from '../context/AppContext';
import { ModSummary, Platform } from '../types/submodhub';
import { DeprecationNotice } from './DeprecationNotice';
import { formatVersionLabel } from './versionHistory';
import { useLoadMoreOnScroll } from './useLoadMoreOnScroll';
import { fetchTagCatalog, restrictedTagOwners, tagDisplayNames, resolveTagName, type TagGroup } from '../../../ui/tags-api';
import { activeTagFilterCount, buildTagFilterRows, describeTagFilterLocalized, matchesTagFilter, passesLoginGate } from '../../../ui/tag-filter';
import { TagFilterDrawer } from './TagFilterDrawer';
import { CatalogFloatingControls } from './CatalogFloatingControls';
import { CATALOG_PLATFORM_FILTERS } from './catalogPlatforms';
import { pageScrollPane, usePaneScrolled } from './usePaneScrolled';
import { scrollPaneToTop } from './scrollToTop';
import { useI18n } from '../i18n';
import {
  Search,
  Download,
  Filter,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';

/**
 * 目录错误码 → 一句能读的话。
 *
 * 服务端给的是一次失败的 code（`http_500`、`invalid_catalog_response`），
 * 直接塞进句子只会给用户一个代码。已知的几种给出解释，未知的原样保留——
 * 未知错误仍要可见，否则用户只会看到「失败了」而无法报告。
 */
function describeCatalogError(code: string | null, t: (key: string, vars?: Record<string, string | number>) => string): string {
  if (!code) return t('common.unknown');
  const known: Record<string, string> = {
    http_500: 'catalog.errorServer',
    http_502: 'catalog.errorServer',
    http_503: 'catalog.errorServer',
    http_504: 'catalog.errorServer',
    invalid_catalog_response: 'catalog.errorInvalidResponse',
  };
  const key = known[code];
  return key ? t(key) : code;
}

interface CatalogViewProps {
  onSelectMod: (modId: string) => void;
  onOpenDownloadModal: (versionId: string) => void;
}

export const CatalogView: React.FC<CatalogViewProps> = ({
  onSelectMod,
  onOpenDownloadModal,
}) => {
  const {
    mods,
    versions,
    searchQuery,
    setSearchQuery,
    categoryFilter,
    setCategoryFilter,
    platformFilter,
    setPlatformFilter,
    tagFilter,
    toggleTagFilter,
    clearTagFilter,
    catalogLoading,
    catalogRefreshing,
    catalogError,
    reloadCatalog,
    currentUser,
  } = useApp();

  const { t, lang, resolve } = useI18n();

  /** 标签抽屉的开关是纯 UI 状态，不进全局上下文。 */
  const [tagDrawerOpen, setTagDrawerOpen] = useState(false);

  const [cursorPage, setCursorPage] = useState(1);
  const pageSize = 6;

  // Filter published mods only (or all if simulated)
  const publishedMods = useMemo(() => {
    return mods.filter((m) => m.is_published);
  }, [mods]);

  // Available tags
  const allTags = useMemo(() => {
    const set = new Set<string>();
    publishedMods.forEach((m) => m.tags.forEach((t) => set.add(t)));
    return Array.from(set);
  }, [publishedMods]);

  // 标签目录是抽屉的第一来源：顺序与主/子层级都由管理员维护。
  // 读取失败时回退到上面的聚合结果，筛选功能不因此不可用。
  //
  // 登录态是这份目录的输入之一：「登录后可见」的标签只在登录后下发，所以登录/退出
  // 都要重读一次，否则抽屉会一直停在上一份身份对应的目录上。
  const [tagGroups, setTagGroups] = useState<TagGroup[]>([]);
  const [tagCatalogLoading, setTagCatalogLoading] = useState(true);
  const [tagCatalogError, setTagCatalogError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const base = apiBase();
    fetchTagCatalog(base)
      .then((catalog) => {
        if (cancelled) return;
        setTagGroups(catalog.groups);
        setTagCatalogError(null);
      })
      .catch(() => {
        if (cancelled) return;
        // 目录读不到不算致命：模组聚合出的标签仍可筛选，抽屉里如实说明。
        setTagCatalogError('tagFilter.loadFailed');
      })
      .finally(() => {
        if (!cancelled) setTagCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);
  const tagFilterRows = useMemo(() => buildTagFilterRows(tagGroups, allTags), [tagGroups, allTags]);
  // 标签名、标签描述与模组正文都是多语言对象：渲染前统一走 resolve / 显示名表。
  const tagNames = useMemo(() => tagDisplayNames(tagGroups), [tagGroups]);
  const activeTagCount = activeTagFilterCount(tagFilter);

  // Filtered mods
  // 「登录后可见」是最后一道闸门：普通筛选先收窄，再决定哪些模组要等用户
  // 显式包含受限标签才出现。分成两步是为了空状态能说清「有 N 个被默认排除」，
  // 而不是把它们混进「未找到」里。
  const baseMods = useMemo(() => {
    return publishedMods.filter((mod) => {
      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = mod.title.toLowerCase().includes(q);
        const matchSummary = Object.values(mod.summary).some((value) => value?.toLowerCase().includes(q));
        const matchAuthor = mod.author.display_name.toLowerCase().includes(q);
        const matchTags = mod.tags.some((t) => t.toLowerCase().includes(q));
        if (!matchTitle && !matchSummary && !matchAuthor && !matchTags) return false;
      }

      // Category filter
      if (categoryFilter !== 'all' && mod.category !== categoryFilter) {
        return false;
      }

      // Platform filter
      if (platformFilter !== 'all' && !mod.supported_platforms.includes(platformFilter as Platform)) {
        return false;
      }

      // 标签筛选：每个包含标签都要在，任一排除标签在就不显示。
      if (!matchesTagFilter(mod.tags, tagFilter)) {
        return false;
      }

      return true;
    });
  }, [publishedMods, searchQuery, categoryFilter, platformFilter, tagFilter]);

  const restrictedOwners = useMemo(() => restrictedTagOwners(tagGroups), [tagGroups]);
  const filteredMods = useMemo(
    () => baseMods.filter((mod) => passesLoginGate(mod.tags, tagFilter, restrictedOwners)),
    [baseMods, tagFilter, restrictedOwners],
  );

  // Cursor pagination simulation
  const paginatedMods = useMemo(() => {
    return filteredMods.slice(0, cursorPage * pageSize);
  }, [filteredMods, cursorPage]);

  const hasNextCursor = paginatedMods.length < filteredMods.length;

  // 自动续页与手动按钮共用同一个动作，避免两条各自演进的续页路径。
  const loadMore = useCallback(() => setCursorPage((prev) => prev + 1), []);

  // 滚动进入哨兵预取区即续页；手动按钮只作为无障碍 / 无 IntersectionObserver 的兜底。
  // 代价是首屏会把「视口 + 240px 预取区」填满后才停（observer 首次 observe 就会回调一次），
  // 实际可见条数因此多于 pageSize——这是填满视口而非留白的有意取舍。
  const loadMoreSentinelRef = useLoadMoreOnScroll({
    hasMore: hasNextCursor,
    onLoadMore: loadMore,
    loadedCount: paginatedMods.length,
  });

  // 刷新会整体替换目录，旧游标会留下一屏与刷新结果无关的历史堆积。
  const handleReloadCatalog = async () => {
    await reloadCatalog();
    setCursorPage(1);
  };

  // 整页滚动：目录页没有内部滚动容器（续页观察器也以视口为根），所以观察对象是文档本身。
  const pagePane = useMemo(() => pageScrollPane(), []);
  const scrolled = usePaneScrolled(pagePane);

  const handleResetFilters = () => {
    setSearchQuery('');
    setCategoryFilter('all');
    setPlatformFilter('all');
    clearTagFilter();
    setCursorPage(1);
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6 relative">
      {/* Hero / Filter Bar Header */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-neutral-100">
              {t('catalog.title')}
            </h1>
            <p className="text-xs text-neutral-400 mt-1">
              {t('catalog.subtitle')}
            </p>
          </div>

          {/* Search Input */}
          <div className="relative w-full md:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-500" />
            <input
              type="text"
              placeholder={t('catalog.searchPlaceholder')}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCursorPage(1);
              }}
              className="w-full text-[13px] max-sm:min-h-10 pl-9 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-md focus:outline-none focus:border-emerald-600 focus:bg-neutral-900 transition-colors"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded text-xs text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800 active:bg-neutral-700 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                {t('catalog.searchClear')}
              </button>
            )}
          </div>
        </div>

        {/* Filter Controls Bar */}
        <div className="pt-3 border-t border-neutral-800 flex flex-wrap items-center gap-x-6 gap-y-3 text-xs">
          {/* Category Tabs */}
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap max-sm:basis-full">
            <span className="text-neutral-500 font-medium mr-1">{t('catalog.categoryLabel')}</span>
            {[
              { id: 'all', label: t('catalog.categoryAll') },
              { id: 'submod', label: t('catalog.categorySubmod') },
              { id: 'spritepack', label: t('catalog.categorySpritepack') },
            ].map((cat) => (
              <button
                key={cat.id}
                onClick={() => {
                  setCategoryFilter(cat.id);
                  setCursorPage(1);
                }}
                aria-pressed={categoryFilter === cat.id}
                className={`px-2.5 py-1 max-sm:min-h-9 rounded text-xs transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                  categoryFilter === cat.id
                    ? 'bg-emerald-600 text-white font-medium shadow-xs'
                    : 'text-neutral-300 hover:text-neutral-100 hover:bg-neutral-800'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Platform Filter */}
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap max-sm:basis-full">
            <span className="text-neutral-500 font-medium mr-1">{t('catalog.platformLabel')}</span>
            {CATALOG_PLATFORM_FILTERS.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  setPlatformFilter(p.id);
                  setCursorPage(1);
                }}
                aria-pressed={platformFilter === p.id}
                className={`px-2 py-0.5 max-sm:min-h-9 rounded text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                  platformFilter === p.id
                    ? 'bg-emerald-600 text-white font-medium shadow-xs'
                    : 'text-neutral-300 hover:text-neutral-100 hover:bg-neutral-800'
                }`}
              >
                {/* 平台「全部」需要按语言翻译，其余平台名本身就是专有名词。 */}
                {p.labelKey ? t(p.labelKey) : p.label}
              </button>
            ))}
          </div>

          {/* 标签筛选入口：宽屏在右下角悬浮按钮组里；窄屏悬浮组只留「返回顶部」，
              所以这里必须保留一份可见入口，否则手机上点不到标签筛选。
              头部不再铺一行标签：目录标签一多就会把首屏挤掉。 */}
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap max-sm:basis-full">
            <span className="text-neutral-500 font-medium mr-1">{t('catalog.tagsLabel')}</span>
            <button
              type="button"
              onClick={() => setTagDrawerOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={tagDrawerOpen}
              data-testid="catalog-tags-inline"
              className={`px-2 py-0.5 max-sm:min-h-9 rounded text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                activeTagCount > 0
                  ? 'bg-emerald-600 text-white font-medium'
                  : 'text-neutral-300 hover:bg-neutral-800'
              }`}
            >
              {activeTagCount > 0 ? t('tagFilter.selectedButton', { count: activeTagCount }) : t('tagFilter.selectButton')}
            </button>
          </div>
        </div>
      </div>

      {/* Catalog List / Grid */}
      {catalogLoading ? (
        /* Loading Skeleton State */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="bg-neutral-900 border border-neutral-800 rounded-lg p-5 animate-pulse space-y-3">
              <div className="h-4 bg-neutral-700 rounded w-3/4" />
              <div className="h-3 bg-neutral-800 rounded w-1/2" />
              <div className="h-12 bg-neutral-800 rounded" />
              <div className="h-3 bg-neutral-800 rounded w-1/3" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {/* Load Failure State: 没有离线快照，失败必须与「无结果」区分开。
              `reloadCatalog` 失败时保留上一次成功的数据，所以这里不能独占列表区：
              一结束就把整块换成骨架，用户只会看到一屏「加载中」而没有重试入口，
              失败永远看不见。失败条因此挂在列表上方，有旧数据时仍能继续浏览。

              同一份结果在同一时刻只能呈现一种「没有」：失败条在场时不渲染
              「未找到匹配的模组」，否则同一屏同时说着「读不到目录」和「筛不到」，
              而后者是拿上一次的残留数据算出来的，在这个上下文中不成立。 */}
          {/* 「登录后可见」的模组被默认排除，这里刻意不给任何提示：受限内容就是
              默认不出现，不引导用户去标签筛选里把它翻出来。 */}
          {catalogError ? (
            <div className="bg-neutral-900 border border-amber-800 rounded-lg p-6 text-center space-y-3">
              <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
              <h3 className="text-sm font-semibold text-neutral-100">{t('catalog.loadFailedTitle')}</h3>
              <p className="text-xs text-neutral-400 max-w-md mx-auto">
                {t('catalog.loadFailedBody', { error: describeCatalogError(catalogError, t) })}
              </p>
              <div className="pt-2">
                <button
                  onClick={() => void handleReloadCatalog()}
                  disabled={catalogRefreshing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-amber-300 bg-amber-950 hover:bg-amber-900 active:bg-amber-800 rounded border border-amber-800 transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500"
                >
                  <RefreshCw className={`w-3 h-3 ${catalogRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{catalogRefreshing ? t('catalog.reloading') : t('catalog.reload')}</span>
                </button>
              </div>
            </div>
          ) : paginatedMods.length === 0 ? (
            /* Empty Results State (Section 1 requirement) */
            <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-12 text-center space-y-3">
              <Filter className="w-8 h-8 text-neutral-500 mx-auto" />
              <h3 className="text-sm font-semibold text-neutral-100">{t('catalog.emptyTitle')}</h3>
              <p className="text-xs text-neutral-400 max-w-sm mx-auto">
                {t('catalog.emptyBody')}
              </p>
              {/* 标签筛选是收窄条件（包含之间是 AND），空结果很可能就是它造成的。
                  此时必须说明是哪几个标签，并给出只清标签的入口，
                  而不是只留一个连搜索/分类/平台一起清掉的按钮。 */}
              {activeTagCount > 0 ? (
                <p className="text-xs text-emerald-300" data-testid="catalog-tag-filter-reason">
                  {t('catalog.emptyTagReason', { tags: describeTagFilterLocalized(tagFilterRows, tagFilter, lang, t) })}
                </p>
              ) : null}
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                {activeTagCount > 0 ? (
                  <button
                    onClick={() => {
                      clearTagFilter();
                      setCursorPage(1);
                    }}
                    data-testid="catalog-clear-tags"
                    className="px-3.5 py-1.5 text-xs font-medium text-emerald-300 bg-emerald-950 hover:bg-emerald-900 active:bg-emerald-800 rounded border border-emerald-800 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
                  >
                    {t('catalog.clearTagsOnly')}
                  </button>
                ) : null}
                <button
                  onClick={handleResetFilters}
                  className="px-3.5 py-1.5 text-xs font-medium text-neutral-200 bg-neutral-900 hover:bg-neutral-950 hover:border-neutral-600 active:bg-neutral-800 rounded border border-neutral-700 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  {t('catalog.resetAll')}
                </button>
              </div>
            </div>
          ) : (
            /* Populated Grid */
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs text-neutral-400 px-1">
                {/* 计数是变量，所以整句拆成「前 / 中 / 后」三段：数字用 tabular-nums
                    的等宽字形夹在中间，两种语言的语序差异由字典各自决定。 */}
                <span aria-live="polite">
                  {t('catalog.showingBefore')}
                  <strong className="font-semibold text-neutral-100 tabular-nums">{paginatedMods.length}</strong>
                  {t('catalog.showingMiddle')}
                  <span className="tabular-nums">{filteredMods.length}</span>
                  {t('catalog.showingAfter')}
                </span>
                <button
                  onClick={() => void handleReloadCatalog()}
                  disabled={catalogRefreshing}
                  className="flex items-center gap-1 rounded px-1.5 text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800 active:bg-neutral-700 transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  <RefreshCw className={`w-3 h-3 ${catalogRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {t('catalog.refresh')}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {paginatedMods.map((mod) => {
              const latestVer = versions.find((v) => v.id === mod.latest_version_id);
              const isSpritepack = mod.category === 'spritepack';

              return (
                <div
                  key={mod.id}
                  className="bg-neutral-900 border border-neutral-800 rounded-lg p-5 flex flex-col justify-between hover:border-neutral-700 hover:shadow-sm transition-all group"
                >
                  <div className="space-y-2.5">
                    {/* Zero-Pill Header: Natural unboxed metadata with dot separators.
                        窄屏上三个信息点会挤成「作者：Mon1- / innovation」这种断词，
                        所以允许整条换行，并把每个片段保持不折断。 */}
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-neutral-400">
                      <span className="font-medium text-emerald-400 whitespace-nowrap">
                        {isSpritepack ? t('catalog.kindSpritepack') : t('catalog.kindSubmod')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="min-w-0 break-words">{t('catalog.author', { name: mod.author.display_name })}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums whitespace-nowrap">MAS {mod.mas_version_range}</span>
                    </div>

                    {/* Title */}
                    <h3
                      onClick={() => onSelectMod(mod.id)}
                      className="text-sm font-semibold text-neutral-100 group-hover:text-emerald-400 cursor-pointer transition-colors line-clamp-1 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                    >
                      {mod.title}
                    </h3>

                    {/* Summary */}
                    <p className="text-xs text-neutral-300 line-clamp-2 leading-relaxed">
                      {resolve(mod.summary)}
                    </p>

                    <DeprecationNotice deprecated={latestVer?.deprecated} reason={latestVer?.deprecation_reason} />

                    {/* Tags (Zero-Pill: Clean unboxed text with subtle separator) */}
                    <div className="flex flex-wrap items-center gap-1 text-[11px] text-neutral-500 pt-1">
                      {mod.tags.map((tag, idx) => (
                        <span key={tag} className="flex items-center">
                          <span>{t('catalog.tagPrefix', { name: resolveTagName(tag, tagNames, lang) })}</span>
                          {idx < mod.tags.length - 1 && <span className="mx-1 text-neutral-500">·</span>}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Card Footer */}
                  <div className="pt-4 mt-4 border-t border-neutral-800 flex items-center justify-between text-xs">
                    <div className="text-[11px] text-neutral-400 flex items-center gap-1 font-mono">
                      {!isSpritepack && latestVer?.version && <><span>{formatVersionLabel(latestVer.version)}</span><span className="text-neutral-500">/</span></>}
                      <span className="tabular-nums inline-flex items-center gap-1" title={t('catalog.downloadsTitle')}>
                        <Download className="w-3 h-3" aria-hidden="true" />
                        <span>{mod.downloads_count.toLocaleString()}</span>
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => onSelectMod(mod.id)}
                        className="px-2 py-1 max-sm:min-h-9 text-xs font-medium text-neutral-300 transition-colors rounded hover:bg-neutral-800 hover:text-neutral-100 active:bg-neutral-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                      >
                        {t('catalog.detail')}
                      </button>
                      <button
                        onClick={() => {
                          if (latestVer && !isSpritepack) {
                            onOpenDownloadModal(latestVer.id);
                          } else {
                            onSelectMod(mod.id);
                          }
                        }}
                        className="flex items-center gap-1 px-2.5 py-1 max-sm:min-h-9 text-xs font-medium text-emerald-300 bg-emerald-950 hover:bg-emerald-900 hover:border-emerald-700 active:bg-emerald-800 rounded border border-emerald-800 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {t('catalog.download')}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
              </div>

              {/* Cursor Pagination (Section 1 requirement) */}
              <div ref={loadMoreSentinelRef} className="pt-6 text-center">
                {hasNextCursor && (
                  <>
                    <button
                      onClick={loadMore}
                      className="px-5 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 hover:bg-neutral-950 hover:border-neutral-700 active:bg-neutral-800 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                    >
                      {t('catalog.loadMore')}
                    </button>
                    <p className="mt-2 text-[11px] text-neutral-500">{t('catalog.loadMoreHint')}</p>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* 悬浮控件：整页滚动时 `fixed` 才是相对于视口定位；`pointer-events-none` 铺满
          一层只为了让真正可点的按钮各自可点，不挡住下面的卡片。
          窄屏改成靠左：卡片的主操作都在右下角，靠右的圆钮会长期压在别人的「下载」上；
          同时窄屏只保留「返回顶部」，标签与刷新在筛选条/计数行里已有同样入口。 */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1.5rem+env(safe-area-inset-bottom,0px))] z-30 mx-auto flex max-w-7xl flex-col items-end px-4 max-sm:items-start sm:px-6">
        <div className="pointer-events-auto">
          <CatalogFloatingControls
            scrolled={scrolled}
            onBackToTop={() => scrollPaneToTop(pagePane)}
            activeTagCount={activeTagCount}
            tagDrawerOpen={tagDrawerOpen}
            onToggleTagDrawer={() => setTagDrawerOpen((prev) => !prev)}
            catalogRefreshing={catalogRefreshing}
            onReloadCatalog={() => void handleReloadCatalog()}
            catalogFailed={Boolean(catalogError)}
          />
        </div>
      </div>

      <TagFilterDrawer
        open={tagDrawerOpen}
        onClose={() => setTagDrawerOpen(false)}
        rows={tagFilterRows}
        states={tagFilter}
        onToggle={(name) => {
          toggleTagFilter(name);
          setCursorPage(1);
        }}
        onClear={() => {
          clearTagFilter();
          setCursorPage(1);
        }}
        loading={tagCatalogLoading}
        error={tagCatalogError ? t(tagCatalogError) : null}
      />
    </div>
  );
};


