import React from 'react';
import { ArrowUp, RefreshCw, Tag } from 'lucide-react';
import { useI18n } from '../i18n';

interface Props {
  scrolled: boolean;
  onBackToTop: () => void;
  /** 标签筛选正在生效的标签数；0 表示没有筛，按钮不显示角标。 */
  activeTagCount: number;
  tagDrawerOpen: boolean;
  onToggleTagDrawer: () => void;
  catalogRefreshing: boolean;
  onReloadCatalog: () => void;
  /** 目录加载失败时不出现刷新：失败条里的重试才是唯一入口。 */
  catalogFailed: boolean;
}

// 圆钮的共用样式：尺寸沿用既有的 `w-11 h-11`（44px），这里只补动效与焦点环。
const BUTTON =
  'pointer-events-auto w-11 h-11 rounded-full flex items-center justify-center border shadow-lg transition-colors active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400';

/**
 * 目录页右下角的悬浮控件组（Web 浅色版）：返回顶部 / 标签筛选 / 刷新。
 *
 * 标签按钮紧挨刷新按钮，角标只报「正在生效的标签数」，不区分包含与排除——
 * 具体是哪些标签由抽屉和空状态文案说明。刷新在失败时隐藏，避免与失败条重复同一入口。
 *
 * 窄屏只留「返回顶部」。三枚 44px 圆钮竖着排在手机屏幕右下角，会常驻压住
 * 「那一行正好滚到这里」的卡片的详情/下载按钮——而标签与刷新在筛选条和计数行里
 * 本来就有同样的入口（`catalog-tags-inline` / 计数行刷新），重复一份只是挡内容。
 */
export const CatalogFloatingControls: React.FC<Props> = ({
  scrolled,
  onBackToTop,
  activeTagCount,
  tagDrawerOpen,
  onToggleTagDrawer,
  catalogRefreshing,
  onReloadCatalog,
  catalogFailed,
}) => {
  const { t } = useI18n();
  const tagLabel = activeTagCount > 0
    ? t('tagFilter.buttonWithCount', { count: activeTagCount })
    : t('tagFilter.title');
  return (
    // 窄屏把这一列靠左放：卡片的「详情 / 下载」都在右下角，悬浮钮贴右边就会
    // 正好压在下一张卡的主操作上；左下角只有不可点的下载次数。
    <div className="flex flex-col items-end gap-3 max-sm:items-start">
      {scrolled ? (
        <button
          type="button"
          onClick={onBackToTop}
          aria-label={t('catalog.backToTop')}
          title={t('catalog.backToTop')}
          data-testid="catalog-back-to-top"
          className={`${BUTTON} cursor-pointer border-neutral-800 bg-neutral-900/95 text-neutral-300 hover:border-emerald-700 hover:text-emerald-400 active:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
        >
          <ArrowUp className="w-4 h-4" aria-hidden="true" />
        </button>
      ) : null}

      <button
        type="button"
        onClick={onToggleTagDrawer}
        aria-expanded={tagDrawerOpen}
        aria-haspopup="dialog"
        aria-label={tagLabel}
        title={tagLabel}
        data-testid="catalog-tags"
        className={`${BUTTON} relative cursor-pointer max-sm:hidden ${
          tagDrawerOpen || activeTagCount > 0
            ? 'border-emerald-600 bg-emerald-600 text-white'
            : 'border-neutral-800 bg-neutral-900/95 text-neutral-300 hover:border-emerald-700 hover:text-emerald-400 active:bg-neutral-800'
        } focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
      >
        <Tag className="w-4 h-4" aria-hidden="true" />
        {activeTagCount > 0 ? (
          <span
            data-testid="catalog-tags-badge"
            className="absolute -top-1 -right-1 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full text-[10px] font-semibold leading-[1.1rem] text-center tabular-nums bg-emerald-600 text-white"
          >
            {activeTagCount}
          </span>
        ) : null}
      </button>

      {catalogFailed ? null : (
        <button
          type="button"
          onClick={onReloadCatalog}
          disabled={catalogRefreshing}
          aria-busy={catalogRefreshing}
          aria-label={t('catalog.refreshCatalog')}
          title={catalogRefreshing ? t('catalog.refreshingCatalog') : t('catalog.refreshCatalog')}
          data-testid="catalog-refresh"
          className={`${BUTTON} max-sm:hidden ${
            catalogRefreshing
              ? 'cursor-not-allowed border-neutral-800 bg-neutral-800 text-neutral-500'
              : 'cursor-pointer border-neutral-800 bg-neutral-900/95 text-neutral-300 hover:border-emerald-700 hover:text-emerald-400 active:bg-neutral-800'
          } focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
        >
          <RefreshCw className={`w-4 h-4 ${catalogRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      )}
    </div>
  );
};
