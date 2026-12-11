import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Header } from './components/Header';
import { LoginModal } from './components/LoginModal';
import { CatalogView } from './components/CatalogView';
import { ModDetailModal } from './components/ModDetailModal';
import { AuthorWorkbench } from './components/AuthorWorkbench';
import { ReviewerWorkbench } from './components/ReviewerWorkbench';
import { AdminPanel } from './components/AdminPanel';
import { ClientDownloadModal } from './components/ClientDownloadModal';
import { ToastContainer } from './components/ToastContainer';
import { parseRoute, routeActionFor } from './route';
import type { Session } from '../../ui/auth-api';

const MainLayout: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    detailModalModId,
    setDetailModalModId,
    showToast,
  } = useApp();

  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [isClientDownloadOpen, setIsClientDownloadOpen] = useState(false);
  const [downloadModalVersionId, setDownloadModalVersionId] = useState<string | null>(null);

  const handleSelectMod = (modId: string) => {
    setDetailModalModId(modId);
    setDownloadModalVersionId(null);
  };

  const handleOpenDownloadModal = (versionId: string) => {
    setDownloadModalVersionId(versionId);
    setDetailModalModId(null);
  };

  /**
   * 地址是「标签 + 详情」的第二表示：`/setting` 就是设置页，`/mod/<id>` 就是详情
   * 打开着。挂载时先按地址决定首屏（分享链接直接落到详情、书签直接落到设置页），
   * 之后每次状态变化把地址同步过去，「后退」也就自然等于回上一个标签/关掉详情。
   *
   * 动历史的三种方式（push / back / replace）由 `route.ts` 决定，这里只负责执行。
   */
  const appliedInitialRef = useRef(false);
  useEffect(() => {
    if (appliedInitialRef.current) return;
    appliedInitialRef.current = true;
    // 首屏标签已由 AppProvider 从地址初始化，这里只补详情那一半。
    const initial = parseRoute(window.location);
    if (initial.modID) {
      setActiveTab(initial.tab);
      setDetailModalModId(initial.modID);
    }
  }, [setActiveTab, setDetailModalModId]);

  // 记录我们是否已经在等一次自己发起的 back()：popstate 会跟着到达，
  // 那时不该再把状态「按地址」重新设一遍。
  const syncingFromHistoryRef = useRef(false);

  useEffect(() => {
    // 历史状态在 `history.state` 上，不在 `location` 上：只有前者能告诉我们
    // 「当前这条历史是不是我们自己压出来的」。
    const action = routeActionFor(
      { tab: activeTab, modID: detailModalModId },
      { pathname: window.location.pathname, state: window.history.state },
    );
    if (action.kind === 'push') {
      window.history.pushState(action.state, '', action.path);
      return;
    }
    if (action.kind === 'back') {
      syncingFromHistoryRef.current = true;
      window.history.back();
      return;
    }
    if (action.kind === 'replace') {
      window.history.replaceState(window.history.state, '', action.path);
    }
  }, [activeTab, detailModalModId]);

  // 浏览器前进/后退反过来驱动界面：地址是唯一真相，标签与弹窗都跟着它走。
  useEffect(() => {
    const onPopState = () => {
      // 我们自己 back() 出来的那一次已经由上面的状态更新处理过了。
      if (syncingFromHistoryRef.current) {
        syncingFromHistoryRef.current = false;
        return;
      }
      const route = parseRoute(window.location);
      setActiveTab(route.tab);
      setDetailModalModId(route.modID);
      setDownloadModalVersionId(null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [setActiveTab, setDetailModalModId]);

  const handleDetailClosed = useCallback(() => {
    setDetailModalModId(null);
    setDownloadModalVersionId(null);
  }, [setDetailModalModId]);

  return (
    // `min-h-[100dvh]`：Android 地址栏收放时 `vh` 不会跟着变，用 dvh 才不会露出底部空白。
    <div className="min-h-screen min-h-[100dvh] bg-neutral-800/70 text-neutral-100 flex flex-col">
      {/* Strict 3-zone Header Contract */}
      <Header
        onOpenLoginModal={() => setIsLoginModalOpen(true)}
        onOpenClientDownload={() => setIsClientDownloadOpen(true)}
      />

      {/* Main Viewport */}
      {/* 底部留白让开两样东西：窄屏那枚贴左下的「返回顶部」圆钮，以及会在
          同一条底部带上浮起的提示条。不留够时，滚到底的最后一张卡片操作行会被压住。 */}
      <main className="flex-1 pb-[calc(7rem+env(safe-area-inset-bottom,0px))] sm:pb-[calc(3rem+env(safe-area-inset-bottom,0px))]">
        {activeTab === 'catalog' && (
          <CatalogView
            onSelectMod={handleSelectMod}
            onOpenDownloadModal={handleOpenDownloadModal}
          />
        )}
        {activeTab === 'author' && <AuthorWorkbench />}
        {activeTab === 'reviewer' && <ReviewerWorkbench />}
        {activeTab === 'admin' && <AdminPanel />}
      </main>

      {/* Mod Detail & Download Descriptor Modal */}
      {(detailModalModId || downloadModalVersionId) && (
        <ModDetailModal
          modId={detailModalModId}
          downloadVersionId={downloadModalVersionId}
          onClose={handleDetailClosed}
          onOpenClientDownload={() => setIsClientDownloadOpen(true)}
          onNotify={(message) => showToast('info', message)}
        />
      )}

      {/* Auth & Identity Linking Modal */}
      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
      />

      {/* Client download (site node first, GitHub Releases as fallback) */}
      <ClientDownloadModal
        isOpen={isClientDownloadOpen}
        onClose={() => setIsClientDownloadOpen(false)}
      />

      {/* Global Toast Container */}
      <ToastContainer />
    </div>
  );
};

export default function App({ initialSession }: { initialSession?: Session }) {
  return (
    <AppProvider initialSession={initialSession}>
      <MainLayout />
    </AppProvider>
  );
}