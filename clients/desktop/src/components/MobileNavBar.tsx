import React from 'react';
import { ShoppingBag, PackageCheck, Layers, ListTodo, Wrench } from 'lucide-react';
import type { ActiveTab } from './Sidebar';
import { useI18n } from '../i18n';

export interface MobileNavBarProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  updatesCount?: number;
  activeOperationsCount?: number;
}

export const MobileNavBar: React.FC<MobileNavBarProps> = ({
  activeTab,
  onTabChange,
  updatesCount = 0,
  activeOperationsCount = 0,
}) => {
  const { t } = useI18n();
  const tabs: Array<{ id: ActiveTab; label: string; icon: React.ReactNode; badge?: number }> = [
    {
      id: 'catalog',
      label: t('nav.catalog'),
      icon: <ShoppingBag className="w-5 h-5" />,
    },
    {
      id: 'installed',
      label: t('nav.installed'),
      icon: <PackageCheck className="w-5 h-5" />,
      badge: updatesCount > 0 ? updatesCount : undefined,
    },
    {
      id: 'priority',
      label: t('nav.priority'),
      icon: <Layers className="w-5 h-5" />,
    },
    {
      id: 'operations',
      label: t('nav.operations'),
      icon: <ListTodo className="w-5 h-5" />,
      badge: activeOperationsCount > 0 ? activeOperationsCount : undefined,
    },
    {
      // 手机端底部只有五个位置：工具箱取代「实例」占最后一格。实例本身仍可从
      // 标题栏的实例下拉里「添加或重新授权」进入，不会因此不可达。
      id: 'toolbox',
      label: t('nav.toolbox'),
      icon: <Wrench className="w-5 h-5" />,
    },
  ];

  return (
    <nav className="md:hidden shrink-0 z-40 bg-neutral-950/95 backdrop-blur border-t border-neutral-800 pb-[env(safe-area-inset-bottom,0px)]">
      <div className="grid grid-cols-5 h-14">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-1 relative transition-colors ${
                isActive ? 'text-emerald-400 font-medium' : 'text-neutral-400 hover:text-neutral-200 active:text-neutral-100 active:bg-neutral-800/40'
              } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
            >
              <div className="relative">
                {tab.icon}
                {tab.badge !== undefined && (
                  <span className="absolute -top-1 -right-2 px-1 min-w-3.5 h-3.5 bg-primary text-black text-[9px] font-bold rounded-full flex items-center justify-center">
                    {tab.badge}
                  </span>
                )}
              </div>
              <span className="text-[11px] leading-none">{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
