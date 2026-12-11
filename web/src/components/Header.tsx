import React from 'react';
import { useApp, NavTab } from '../context/AppContext';
import { User as UserIcon, Shield, Download } from 'lucide-react';
import { useI18n } from '../i18n';
import { LanguageSwitcher } from './LanguageSwitcher';
import { navPath } from '../route';

interface HeaderProps {
  onOpenLoginModal: () => void;
  onOpenClientDownload: () => void;
}

/**
 * 顶栏标签一律是真正的 `<a href>`，不是 `<button onClick>`。
 *
 * 地址栏要跟着标签变，靠的不能是「点一下顺手 push 一条」：中键新标签打开、
 * 右键复制链接、悬停看状态栏、长按分享——这些浏览器能力只认 href。点击时仍然
 * 拦下默认导航，由 App 的「状态 → 地址」统一处理历史，所以 SPA 的即时性不变。
 */
export const Header: React.FC<HeaderProps> = ({ onOpenLoginModal, onOpenClientDownload }) => {
  const {
    activeTab,
    setActiveTab,
    currentUser,
    logout,
  } = useApp();
  const { t } = useI18n();

  /** 拦下真实导航：接下来由状态驱动历史，地址在同一个 effect 里更新。 */
  const followTab = (event: React.MouseEvent<HTMLAnchorElement>, tab: NavTab) => {
    // 让浏览器自己处理「新标签打开」的点击，不要在页面内改状态。
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setActiveTab(tab);
  };

  // 发布入口对所有已登录用户开放；审核和管理入口仅对管理员开放。
  // 这里不要再依赖旧的 author/reviewer 角色，否则普通登录用户无法提交模组。
  const navLinks: { id: NavTab; label: string }[] = [
    { id: 'catalog', label: t('header.catalog') },
    ...(currentUser ? [{ id: 'author' as NavTab, label: t('header.author') }] : []),
    ...(currentUser?.roles.includes('admin')
      ? [
          { id: 'reviewer' as NavTab, label: t('header.reviewer') },
          { id: 'admin' as NavTab, label: t('header.admin') },
        ]
      : []),
  ];

  const currentPersonaLabel = !currentUser
    ? t('header.persona.guest')
    : currentUser.roles.includes('admin')
    ? t('header.persona.admin')
    : currentUser.roles.includes('reviewer')
    ? t('header.persona.reviewer')
    : currentUser.roles.includes('author')
    ? t('header.persona.author')
    : t('header.persona.user');

  return (
    <header className="sticky top-0 z-40 bg-neutral-900 border-b border-neutral-800 pt-[env(safe-area-inset-top,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-2">
        {/* Zone 1: Single text element wordmark */}
        <div className="flex items-baseline gap-2 shrink-0">
          <a
            href={navPath('catalog')}
            onClick={(event) => followTab(event, 'catalog')}
            className="text-lg font-semibold tracking-tight text-white hover:text-emerald-400 active:text-emerald-300 transition-colors shrink-0 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            RezeHub
          </a>
          <span
            className="hidden sm:inline text-[10px] font-mono text-neutral-500"
            title={t('header.appVersionTitle', { version: __APP_VERSION__ })}
          >
            v{__APP_VERSION__}
          </span>
        </div>

        {/* Zone 2: 4-6 clean text navigation links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-neutral-300">
          {navLinks.map((link) => {
            const isActive = activeTab === link.id;
            return (
              <a
                key={link.id}
                href={navPath(link.id)}
                onClick={(event) => followTab(event, link.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-1 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                  isActive
                    ? 'text-neutral-100 font-semibold'
                    : 'text-neutral-300 hover:text-neutral-100 active:text-white'
                }`}
              >
                {link.label}
                {isActive && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-emerald-600" />
                )}
              </a>
            );
          })}
        </nav>

        {/* Zone 3: 1-2 primary actions */}
        <div className="flex items-center gap-2.5">
          <span className="hidden sm:flex items-center gap-1.5 text-xs text-neutral-300">
            <Shield className="w-3.5 h-3.5" />{currentPersonaLabel}
          </span>

          {/* 语言切换常驻在顶栏：它必须随时可见（含窄屏），不能藏进菜单。
              下拉框本身宽度固定，窄屏也不需要换成别的形态。 */}
          <LanguageSwitcher />

          {/* Client download: secondary action, always available to visitors */}
          <button
            onClick={onOpenClientDownload}
            aria-label={t('header.downloadClient')}
            title={t('header.downloadClientTitle')}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-neutral-100 bg-neutral-900 border border-neutral-800 hover:bg-neutral-950 hover:border-neutral-700 active:bg-neutral-800 rounded transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            <Download className="w-3.5 h-3.5 text-neutral-400" />
            {/* 窄屏用短标签，避免只剩一个无人认识的图标。
                两段标签必须**互斥**：`sm:hidden` 与 `hidden sm:inline` 同时命中时
                会一起显示成 "GetGet client"，所以这里给宽屏版本加 `max-sm:hidden`，
                让窄屏/宽屏各只出现一个。 */}
            <span className="hidden max-sm:inline">{t('header.downloadClientShort')}</span>
            <span className="max-sm:hidden">{t('header.downloadClient')}</span>
          </button>

          {/* Account Button */}
          {currentUser ? (
            <button
              onClick={onOpenLoginModal}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-100 bg-neutral-950 border border-neutral-800 hover:bg-neutral-800 hover:border-neutral-700 active:bg-neutral-700 rounded transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              <UserIcon className="w-3.5 h-3.5 text-neutral-400" />
              <span className="truncate max-w-[90px]">{currentUser.username}</span>
            </button>
          ) : (
            <button
              onClick={onOpenLoginModal}
              className="px-3 py-1.5 text-xs font-medium text-white bg-neutral-800 hover:bg-neutral-700 active:bg-neutral-950 rounded transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              {t('header.login')}
            </button>
          )}
        </div>
      </div>

      {/* Mobile nav bar fallback */}
      <div className="md:hidden flex items-center gap-1 overflow-x-auto px-4 py-1.5 border-t border-neutral-800 text-xs">
        {navLinks.map((link) => (
          <a
            key={link.id}
            href={navPath(link.id)}
            onClick={(event) => followTab(event, link.id)}
            aria-current={activeTab === link.id ? 'page' : undefined}
            className={`px-2.5 py-1 max-sm:min-h-9 rounded whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
              activeTab === link.id
                ? 'bg-neutral-800 text-white font-medium'
                : 'text-neutral-300 hover:bg-neutral-800 active:bg-neutral-700'
            }`}
          >
            {link.label}
          </a>
        ))}
      </div>
    </header>
  );
};
