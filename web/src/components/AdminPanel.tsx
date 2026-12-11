import React, { useEffect, useRef, useState } from 'react';
import { apiBase as apiBaseURL } from '../apiBase';
import { boundedFetcher, isRequestTimeout, requestTimeoutSeconds } from '../requestDeadline';
import {
  AlertCircle,
  CheckCircle2,
  Globe,
  RefreshCw,
  UserRoundCog,
  XCircle,
  Server,
  KeyRound,
  Sparkles,
  ExternalLink,
  Info,
  Check,
  ShieldAlert,
  Timer,
  Languages,
  SlidersHorizontal,
} from 'lucide-react';
import { getFlarumUserRoles, readSession, setFlarumUserRoles } from '../../../ui/auth-api';
import { fetchSettings, testGitHubProxy, updateSettings, type GitHubTokenUsage, type ProxyTestResponse, type SiteSettings } from '../../../ui/settings-api';
import type { TagGroup } from '../../../ui/tags-api';
import { useApp } from '../context/AppContext';
import { DownloadNodeSettings } from './DownloadNodeSettings';
import { GitHubTokenUsageRow } from './GitHubTokenUsageRow';
import { SettingsTransferCard } from './SettingsTransferCard';
import { TagCatalogSettings } from './TagCatalogSettings';
import { I18nSettings } from './I18nSettings';
import { useI18n } from '../i18n';

/** 服务端返回的三个阈值 → 输入框字符串；缺字段按 0 处理（可能是很老的响应）。 */
function suggestLagFromSettings(settings: SiteSettings) {
  return {
    major: String(settings.suggest_lag_major ?? 0),
    minor: String(settings.suggest_lag_minor ?? 0),
    patch: String(settings.suggest_lag_patch ?? 0),
  };
}

/** 输入框内容 → 提交值：非数字按 0，超出 0..999 夹到边界（服务端还会再校验一次）。 */
function normalizeLagInput(value: string): number {
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(999, Math.max(0, parsed));
}

/** 只比较「提交后的值」，所以 `"1"` 与 `"01"` 不被视为改动。 */
function lagInputsEqual(
  a: { major: string; minor: string; patch: string },
  b: { major: string; minor: string; patch: string }
): boolean {
  return (
    normalizeLagInput(a.major) === normalizeLagInput(b.major) &&
    normalizeLagInput(a.minor) === normalizeLagInput(b.minor) &&
    normalizeLagInput(a.patch) === normalizeLagInput(b.patch)
  );
}

/** 三个落后阈值共用的输入框：只有标签与 id 不同。 */
const LagInput: React.FC<{ id: string; label: string; value: string; onChange: (value: string) => void }> = ({
  id,
  label,
  value,
  onChange,
}) => (
  <div className="space-y-1.5">
    <label htmlFor={id} className="text-xs font-semibold text-neutral-100">
      {label}
    </label>
    <input
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-lg border border-neutral-700 bg-neutral-950/40 px-3 py-2 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15 font-mono transition-all"
    />
  </div>
);

export const AdminPanel: React.FC = () => {
  const { hasRole, showToast, reloadCatalog } = useApp();
  const { t } = useI18n();

  /** 管理页内部分区：站点设置 / 多语言。只渲染当前那一栏。 */
  const [tab, setTab] = useState<'site' | 'i18n'>('site');

  // Role Management State
  const [userID, setUserID] = useState('');
  const [author, setAuthor] = useState(false);
  const [reviewer, setReviewer] = useState(false);
  const [savingRoles, setSavingRoles] = useState(false);
  const [lastSavedRoles, setLastSavedRoles] = useState<{ id: string; roles: string[] } | null>(null);
  const [loadingRoles, setLoadingRoles] = useState(false);

  // Settings State
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [loadSettingsError, setLoadSettingsError] = useState<string | null>(null);
  const [proxyTemplate, setProxyTemplate] = useState('');
  const [savedTemplate, setSavedTemplate] = useState('');
  const [revision, setRevision] = useState(0);
  const [savingSettings, setSavingSettings] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [testResult, setTestResult] = useState<ProxyTestResponse | null>(null);
  const [conflictError, setConflictError] = useState(false);

  // GitHub API token state. The token itself is write-only: the server reports
  // whether one exists, how it is stored, and its last four characters.
  const [tokenInput, setTokenInput] = useState('');
  const [tokenConfigured, setTokenConfigured] = useState(false);
  const [tokenEncrypted, setTokenEncrypted] = useState(false);
  const [tokenHint, setTokenHint] = useState('');
  // What the installed token has spent. Absent until the server has a token to
  // report on, so the usage row renders only when this is set.
  const [tokenUsage, setTokenUsage] = useState<GitHubTokenUsage | null>(null);
  const [masterKeyConfigured, setMasterKeyConfigured] = useState(false);
  const [savingToken, setSavingToken] = useState(false);
  const [tokenConflictError, setTokenConflictError] = useState(false);

  // Refresh window state: the server reports the effective value, so the field
  // always shows what the poller and the page views actually use.
  const [syncMaxAge, setSyncMaxAge] = useState('');
  const [savedSyncMaxAge, setSavedSyncMaxAge] = useState('');
  const [savingSyncMaxAge, setSavingSyncMaxAge] = useState(false);
  const [syncMaxAgeConflictError, setSyncMaxAgeConflictError] = useState(false);
  const [syncMaxAgeLocked, setSyncMaxAgeLocked] = useState(false);

  // Forced update: the oldest client build this deployment still serves. Every
  // client reads it at startup and blocks itself when it is below — so this
  // field is the one setting that can lock every installed client out, and the
  // card says so. The stored value is echoed back rather than recomputed here,
  // because the server canonicalizes it before saving.
  const [minClientVersion, setMinClientVersion] = useState('');
  const [savedMinClientVersion, setSavedMinClientVersion] = useState('');
  const [savingMinClientVersion, setSavingMinClientVersion] = useState(false);
  const [minClientVersionConflict, setMinClientVersionConflict] = useState(false);

  // 建议更新：来源与强制更新同一份公开策略，但只提示不拦人。落后阈值用字符串存，
  // 这样输入框可以被清空；保存时再归一化成 0..999 的数字。
  const [suggestVersion, setSuggestVersion] = useState('');
  const [savedSuggestVersion, setSavedSuggestVersion] = useState('');
  const [suggestLag, setSuggestLag] = useState({ major: '0', minor: '0', patch: '0' });
  const [savedSuggestLag, setSavedSuggestLag] = useState({ major: '0', minor: '0', patch: '0' });
  const [savingSuggest, setSavingSuggest] = useState(false);
  const [suggestConflict, setSuggestConflict] = useState(false);

  // Tag catalog: the authoritative list authors pick from. Editing it also prunes
  // tags that no longer exist from the mods that referenced them.
  const [tagCatalog, setTagCatalog] = useState<TagGroup[]>([]);
  const [tagCatalogConflict, setTagCatalogConflict] = useState(false);
  // Bumped after a settings import so the node card re-reads its own list; it
  // owns that state and cannot be refreshed from the import response alone.
  const [nodeReloadSignal, setNodeReloadSignal] = useState(0);

  const apiBase = apiBaseURL();

  // 身份是异步到达的：直接落到 /setting（刷新、书签、分享链接）时，首帧的
  // currentUser 还是 null。加载若只跑一次并被那一帧挡掉，会话返回后没有第二次
  // 机会，界面就永远停在「正在加载配置…」。所以这里记录「最后一次读到的身份」，
  // 身份从无到有的那一刻补发一次请求。
  const isAdmin = hasRole('admin');
  const loadedForAdminRef = useRef(false);

  const loadSettings = async () => {
    setLoadingSettings(true);
    setLoadSettingsError(null);
    setConflictError(false);
    setTokenConflictError(false);
    try {
      // 带上截止时间：请求悬着时给出可重试的失败，而不是无限转圈。
      const data = await fetchSettings(apiBase, boundedFetcher());
      setProxyTemplate(data.github_proxy_template || '');
      setSavedTemplate(data.github_proxy_template || '');
      setTokenConfigured(Boolean(data.github_token_configured));
      setTokenEncrypted(Boolean(data.github_token_encrypted));
      setTokenHint(data.github_token_hint || '');
      setTokenUsage(data.github_token_usage ?? null);
      setMasterKeyConfigured(Boolean(data.master_key_configured));
      setSyncMaxAge(data.github_sync_max_age || '');
      setSavedSyncMaxAge(data.github_sync_max_age || '');
      setSyncMaxAgeLocked(Boolean(data.github_sync_max_age_locked));
      setMinClientVersion(data.min_client_version || '');
      setSavedMinClientVersion(data.min_client_version || '');
      setMinClientVersionConflict(false);
      setSuggestVersion(data.suggest_client_version || '');
      setSavedSuggestVersion(data.suggest_client_version || '');
      const lag = suggestLagFromSettings(data);
      setSuggestLag(lag);
      setSavedSuggestLag(lag);
      setSuggestConflict(false);
      setTagCatalog(data.tag_catalog || []);
      setTagCatalogConflict(false);
      setRevision(data.revision || 0);
    } catch (err) {
      setLoadSettingsError(
        isRequestTimeout(err)
          ? t('common.requestTimeout', { seconds: String(requestTimeoutSeconds()) })
          : err instanceof Error ? err.message : 'failed_to_load_settings'
      );
    } finally {
      setLoadingSettings(false);
    }
  };

  useEffect(() => {
    if (!isAdmin) {
      // 退出登录或身份被收回：下次重新确认为管理员时要重新读一遍。
      loadedForAdminRef.current = false;
      return;
    }
    if (loadedForAdminRef.current) return;
    loadedForAdminRef.current = true;
    void loadSettings();
  }, [isAdmin]);

  if (!hasRole('admin')) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-20 text-center">
        <div className="inline-flex p-4 rounded-2xl bg-amber-950 border border-amber-800/60 mb-4 shadow-sm">
          <ShieldAlert className="w-8 h-8 text-amber-400" />
        </div>
        <h2 className="text-base font-bold text-neutral-100 mb-1">{t('admin.noAccessTitle')}</h2>
        <p className="text-xs text-neutral-400 max-w-sm mx-auto">
          {t('admin.noAccessBody')}
        </p>
      </div>
    );
  }

  // Handle Testing Proxy
  const handleTestProxy = async () => {
    if (testingProxy || !proxyTemplate.trim()) return;
    setTestingProxy(true);
    try {
      const session = await readSession(apiBase);
      const res = await testGitHubProxy(proxyTemplate.trim(), session.csrf_token, apiBase);
      setTestResult(res);
      if (res.api.ok && res.asset.ok) {
        showToast('success', t('admin.proxyTestOk'));
      } else {
        showToast('error', t('admin.proxyTestFailed'));
      }
    } catch (err) {
      showToast('error', t('admin.proxyTestError', { error: err instanceof Error ? err.message : 'unknown_error' }));
    } finally {
      setTestingProxy(false);
    }
  };

  // Handle Saving Settings
  const handleSaveSettings = async (templateToSave: string) => {
    if (savingSettings) return;
    setSavingSettings(true);
    setConflictError(false);
    try {
      const session = await readSession(apiBase);
      const updated = await updateSettings({ github_proxy_template: templateToSave.trim() }, revision, session.csrf_token, apiBase);
      setProxyTemplate(updated.github_proxy_template || '');
      setSavedTemplate(updated.github_proxy_template || '');
      setRevision(updated.revision);
      showToast('success', templateToSave.trim() ? t('admin.proxySaved') : t('admin.proxyCleared'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown_error';
      if (msg.includes('conflict') || msg.includes('409')) {
        setConflictError(true);
        showToast('error', t('admin.settingsConflict'));
      } else {
        showToast('error', t('admin.saveFailed', { error: msg }));
      }
    } finally {
      setSavingSettings(false);
    }
  };

  // Keep the cached revision in step with a catalog save so the next card save
  // does not fail with a stale revision conflict. Saving the catalog also prunes
  // tags off mods server-side, so the catalog cache has to be re-read too.
  const handleTagCatalogSaved = (updated: SiteSettings) => {
    setTagCatalog(updated.tag_catalog || []);
    setRevision(updated.revision);
    setTagCatalogConflict(false);
    void reloadCatalog();
  };

  /**
   * An import replaces every card on this page at once, so the cached revision,
   * proxy, token flags, refresh window and tag catalog all have to be re-read
   * from the response — otherwise the next card save fires with a stale revision
   * and fails with a conflict it just caused itself.
   */
  const handleSettingsImported = (updated: SiteSettings) => {
    setProxyTemplate(updated.github_proxy_template || '');
    setSavedTemplate(updated.github_proxy_template || '');
    setTokenConfigured(Boolean(updated.github_token_configured));
    setTokenEncrypted(Boolean(updated.github_token_encrypted));
    setTokenHint(updated.github_token_hint || '');
    setTokenUsage(updated.github_token_usage ?? null);
    setMasterKeyConfigured(Boolean(updated.master_key_configured));
    setSyncMaxAge(updated.github_sync_max_age || '');
    setSavedSyncMaxAge(updated.github_sync_max_age || '');
    setSyncMaxAgeLocked(Boolean(updated.github_sync_max_age_locked));
    setMinClientVersion(updated.min_client_version || '');
    setSavedMinClientVersion(updated.min_client_version || '');
    setMinClientVersionConflict(false);
    setSuggestVersion(updated.suggest_client_version || '');
    setSavedSuggestVersion(updated.suggest_client_version || '');
    const lag = suggestLagFromSettings(updated);
    setSuggestLag(lag);
    setSavedSuggestLag(lag);
    setSuggestConflict(false);
    setTagCatalog(updated.tag_catalog || []);
    setTagCatalogConflict(false);
    setRevision(updated.revision);
    setTokenInput('');
    setNodeReloadSignal((current) => current + 1);
    // Importing prunes tags off mods whose catalog entry disappeared, so the
    // public catalog cache must be fetched again as well.
    void reloadCatalog();
  };

  // Handle Saving / Clearing the GitHub API token
  const handleSaveToken = async (tokenToSave: string) => {
    if (savingToken) return;
    setSavingToken(true);
    setTokenConflictError(false);
    try {
      const session = await readSession(apiBase);
      const updated = await updateSettings({ github_token: tokenToSave.trim() }, revision, session.csrf_token, apiBase);
      setTokenConfigured(Boolean(updated.github_token_configured));
      setTokenEncrypted(Boolean(updated.github_token_encrypted));
      setTokenHint(updated.github_token_hint || '');
      setTokenUsage(updated.github_token_usage ?? null);
      setMasterKeyConfigured(Boolean(updated.master_key_configured));
      setRevision(updated.revision);
      setTokenInput('');
      showToast(
        'success',
        tokenToSave.trim()
          ? updated.github_token_encrypted
            ? t('admin.tokenSavedEncrypted')
            : t('admin.tokenSavedPlain')
          : t('admin.tokenCleared')
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown_error';
      if (msg.includes('conflict') || msg.includes('409')) {
        setTokenConflictError(true);
        showToast('error', t('admin.settingsConflict'));
      } else {
        showToast('error', t('admin.tokenSaveFailed', { error: msg }));
      }
    } finally {
      setSavingToken(false);
    }
  };

  // Handle Saving the refresh window
  const handleSaveSyncMaxAge = async (valueToSave: string) => {
    if (savingSyncMaxAge || syncMaxAgeLocked) return;
    setSavingSyncMaxAge(true);
    setSyncMaxAgeConflictError(false);
    try {
      const session = await readSession(apiBase);
      const updated = await updateSettings({ github_sync_max_age: valueToSave.trim() }, revision, session.csrf_token, apiBase);
      setSyncMaxAge(updated.github_sync_max_age || '');
      setSavedSyncMaxAge(updated.github_sync_max_age || '');
      setRevision(updated.revision);
      showToast(
        'success',
        updated.github_sync_max_age === '0s'
          ? t('admin.syncDisabledToast')
          : t('admin.syncApplied', { window: updated.github_sync_max_age })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown_error';
      if (msg.includes('conflict') || msg.includes('409')) {
        setSyncMaxAgeConflictError(true);
        showToast('error', t('admin.settingsConflict'));
      } else {
        showToast('error', t('admin.saveSyncFailed', { error: msg }));
      }
    } finally {
      setSavingSyncMaxAge(false);
    }
  };

  // Handle Saving the forced-update threshold. It is saved on its own because it
  // is the only setting whose mistake is visible to every client at once: the
  // server canonicalizes it, and the field is re-filled from the response so the
  // page shows what clients will actually compare against.
  const handleSaveMinClientVersion = async (valueToSave: string) => {
    if (savingMinClientVersion) return;
    setSavingMinClientVersion(true);
    setMinClientVersionConflict(false);
    try {
      const session = await readSession(apiBase);
      const updated = await updateSettings(
        { min_client_version: valueToSave.trim() },
        revision,
        session.csrf_token,
        apiBase
      );
      const saved = updated.min_client_version || '';
      setMinClientVersion(saved);
      setSavedMinClientVersion(saved);
      setRevision(updated.revision);
      showToast(
        'success',
        saved ? t('admin.minClientVersionSaved', { version: saved }) : t('admin.minClientVersionCleared')
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown_error';
      if (msg.includes('conflict') || msg.includes('409')) {
        setMinClientVersionConflict(true);
        showToast('error', t('admin.settingsConflict'));
      } else {
        showToast('error', t('admin.minClientVersionSaveFailed', { error: msg }));
      }
    } finally {
      setSavingMinClientVersion(false);
    }
  };

  // 建议更新：一次提交四个字段（指定版本 + 三个落后阈值）。它不拦人，因此没有
  // 「先试算影响面」那套；字段之间只有一条规则——填了指定版本，阈值就不参与判断。
  const handleSaveSuggestPolicy = async (
    versionToSave: string,
    lagToSave: { major: string; minor: string; patch: string }
  ) => {
    if (savingSuggest) return;
    setSavingSuggest(true);
    setSuggestConflict(false);
    try {
      const session = await readSession(apiBase);
      const updated = await updateSettings(
        {
          suggest_client_version: versionToSave.trim(),
          suggest_lag_major: normalizeLagInput(lagToSave.major),
          suggest_lag_minor: normalizeLagInput(lagToSave.minor),
          suggest_lag_patch: normalizeLagInput(lagToSave.patch),
        },
        revision,
        session.csrf_token,
        apiBase
      );
      setSuggestVersion(updated.suggest_client_version || '');
      setSavedSuggestVersion(updated.suggest_client_version || '');
      const lag = suggestLagFromSettings(updated);
      setSuggestLag(lag);
      setSavedSuggestLag(lag);
      setRevision(updated.revision);
      const savedVersion = updated.suggest_client_version || '';
      const lagOff = lagInputsEqual(lag, { major: '0', minor: '0', patch: '0' });
      showToast(
        'success',
        savedVersion
          ? t('admin.suggestSaved', { target: savedVersion })
          : lagOff
            ? t('admin.suggestCleared')
            : t('admin.suggestLagSaved', { major: lag.major, minor: lag.minor, patch: lag.patch })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown_error';
      if (msg.includes('conflict') || msg.includes('409')) {
        setSuggestConflict(true);
        showToast('error', t('admin.settingsConflict'));
      } else {
        showToast('error', t('admin.suggestSaveFailed', { error: msg }));
      }
    } finally {
      setSavingSuggest(false);
    }
  };

  // Role Submit
  const submitRoles = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingRoles) return;
    setSavingRoles(true);
    try {
      const session = await readSession(apiBase);
      if (!session.roles.includes('admin')) throw new Error('forbidden');
      const roles: Array<'author' | 'reviewer'> = [];
      if (author) roles.push('author');
      if (reviewer) roles.push('reviewer');
      const result = await setFlarumUserRoles(userID.trim(), roles, session.csrf_token, apiBase);
      setLastSavedRoles({ id: result.user_id, roles: result.roles });
      showToast('success', t('admin.rolesSaved'));
    } catch (error) {
      showToast('error', t('admin.rolesSaveFailed', { error: error instanceof Error ? error.message : 'unknown_error' }));
    } finally {
      setSavingRoles(false);
    }
  };

  // Role Load
  const loadUserRoles = async () => {
    if (loadingRoles || !/^[1-9]\d*$/.test(userID.trim())) return;
    setLoadingRoles(true);
    try {
      const session = await readSession(apiBase);
      if (!session.roles.includes('admin')) throw new Error('forbidden');
      const result = await getFlarumUserRoles(userID.trim(), apiBase);
      setAuthor(result.roles.includes('author'));
      setReviewer(result.roles.includes('reviewer'));
      setLastSavedRoles({ id: result.user_id, roles: result.roles });
    } catch (error) {
      showToast('error', t('admin.rolesLoadFailed', { error: error instanceof Error ? error.message : 'unknown_error' }));
    } finally {
      setLoadingRoles(false);
    }
  };

  const isProxyDirty = proxyTemplate.trim() !== savedTemplate.trim();
  const isSyncMaxAgeDirty = syncMaxAge.trim() !== savedSyncMaxAge.trim();
  const isMinClientVersionDirty = minClientVersion.trim() !== savedMinClientVersion.trim();
  const isSuggestDirty =
    suggestVersion.trim() !== savedSuggestVersion.trim() || !lagInputsEqual(suggestLag, savedSuggestLag);
  const savedSuggestLagOff = lagInputsEqual(savedSuggestLag, { major: '0', minor: '0', patch: '0' });
  // `__APP_VERSION__` 由构建注入；jsdom 测试里没有这个全局，退化成不带版本号的提示。
  const buildVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* 管理页内部分区：站点设置与多语言各自独立，避免把十来张卡片串成一页长滚动 */}
      <div
        role="tablist"
        aria-label={t('admin.tabsAria')}
        className="flex flex-wrap items-center gap-1 rounded-xl border border-neutral-800/90 bg-neutral-900 p-1 shadow-xs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'site'}
          onClick={() => setTab('site')}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
            tab === 'site' ? 'bg-neutral-800 text-neutral-100 shadow-xs ring-1 ring-inset ring-neutral-600' : 'text-neutral-300 hover:bg-neutral-800/60'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          {t('admin.tabSite')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'i18n'}
          onClick={() => setTab('i18n')}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
            tab === 'i18n' ? 'bg-neutral-800 text-neutral-100 shadow-xs ring-1 ring-inset ring-neutral-600' : 'text-neutral-300 hover:bg-neutral-800/60'
          }`}
        >
          <Languages className="w-3.5 h-3.5" />
          {t('admin.tabI18n')}
        </button>
      </div>

      {tab === 'site' ? (
        <>
          {/* Main Download Delivery Nodes Section */}
          <DownloadNodeSettings apiBase={apiBase} reloadSignal={nodeReloadSignal} />

          {/* Tag Catalog: the only place tags can be created, renamed or removed */}
          {tagCatalogConflict ? (
            <div className="rounded-xl border border-amber-800 bg-amber-950 px-4 py-3 text-xs text-amber-300 flex flex-wrap items-center justify-between gap-2">
              <span>{t('admin.tagCatalogConflict')}</span>
              <button type="button" onClick={() => void loadSettings()} className="rounded px-1 py-0.5 transition-colors underline font-medium hover:bg-neutral-800 active:bg-neutral-700 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">{t('admin.reload')}</button>
            </div>
          ) : null}
          <TagCatalogSettings
            apiBase={apiBase}
            groups={tagCatalog}
            revision={revision}
            onSaved={handleTagCatalogSaved}
            onConflict={() => setTagCatalogConflict(true)}
            onToast={showToast}
          />

          {/* Grid of Secondary Settings: GitHub Proxy & API Token */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* GitHub Proxy Settings Card */}
            <section className="bg-neutral-900 border border-neutral-800/90 rounded-xl shadow-xs hover:shadow-sm transition-shadow p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="flex items-start justify-between border-b border-neutral-800 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-emerald-950 text-emerald-400 border border-emerald-900/80">
                      <Globe className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-neutral-100">{t('admin.proxyTitle')}</h2>
                      <p className="text-xs text-neutral-400">{t('admin.proxySubtitle')}</p>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-neutral-800 text-neutral-300">
                    rev {revision}
                  </span>
                </div>

                <p className="text-xs text-neutral-300 leading-relaxed">
                  {t('admin.proxyBody')}
                </p>

                {loadSettingsError ? (
                  <div className="p-3.5 rounded-lg bg-rose-950 border border-rose-800 text-xs text-rose-400 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                      <span>{t('admin.loadFailed', { error: loadSettingsError })}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadSettings()}
                      className="px-2.5 py-1 rounded bg-rose-900 text-rose-300 hover:bg-rose-800 font-medium transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                    >
                      {t('common.retry')}
                    </button>
                  </div>
                ) : loadingSettings ? (
                  <div className="py-12 text-center text-xs text-neutral-500 flex flex-col items-center justify-center gap-2">
                    <RefreshCw className="w-5 h-5 animate-spin text-neutral-500" />
                    <span>{t('admin.loading')}</span>
                  </div>
                ) : (
                  <div className="space-y-4 pt-1">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="proxy-template-input" className="text-xs font-semibold text-neutral-100">
                          {t('admin.proxyLabel')}
                        </label>
                        {isProxyDirty && (
                          <span className="text-[11px] font-medium text-amber-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            {t('admin.unsavedChanges')}
                          </span>
                        )}
                      </div>
                      <div className="relative">
                        <input
                          id="proxy-template-input"
                          type="text"
                          value={proxyTemplate}
                          onChange={(e) => {
                            setProxyTemplate(e.target.value);
                            setTestResult(null);
                          }}
                          placeholder={t('admin.proxyPlaceholder')}
                          className="w-full rounded-lg border border-neutral-700 bg-neutral-950/40 px-3.5 py-2.5 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15 font-mono transition-all"
                        />
                      </div>
                      <span className="block text-[11px] text-neutral-500 leading-normal">
                        {t('admin.proxyHint')}
                      </span>
                    </div>

                    {/* Status Indicator Bar */}
                    <div className="rounded-lg p-3 bg-neutral-950 border border-neutral-800/80 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            savedTemplate ? 'bg-emerald-600 ring-2 ring-emerald-800' : 'bg-neutral-500'
                          }`}
                        />
                        <span className="text-neutral-300">
                          {savedTemplate ? (
                            <>
                              {t('admin.proxyActive')}<span className="font-mono font-medium text-emerald-300">{savedTemplate}</span>
                            </>
                          ) : (
                            t('admin.proxyDirect')
                          )}
                        </span>
                      </div>
                    </div>

                    {/* Conflict Error Notice */}
                    {conflictError && (
                      <div className="p-3.5 rounded-lg bg-amber-950 border border-amber-800 text-xs text-amber-300 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>{t('admin.conflict')}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void loadSettings()}
                          className="px-2.5 py-1 rounded bg-amber-800/80 hover:bg-amber-700 text-amber-300 font-medium shrink-0 ml-2 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                        >
                          {t('admin.takeLatest')}
                        </button>
                      </div>
                    )}

                    {/* Test Results Card */}
                    {testResult && (
                      <div className="p-3.5 rounded-lg bg-neutral-950/80 border border-neutral-800 space-y-2 text-xs">
                        <div className="font-semibold text-neutral-200 flex items-center gap-1.5 pb-1 border-b border-neutral-800/60">
                          <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                          {t('admin.testReport')}
                        </div>
                        <div className="flex items-center justify-between py-0.5">
                          <span className="flex items-center gap-2 text-neutral-200">
                            {testResult.api.ok ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            ) : (
                              <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                            )}
                            {t('admin.apiEndpoint')}
                          </span>
                          <span className={`font-mono ${testResult.api.ok ? 'text-emerald-400 font-medium' : 'text-rose-400'}`}>
                            {testResult.api.ok ? `${testResult.api.elapsed_ms} ms` : t('admin.testFailed', { code: testResult.api.error_code || 'error' })}
                          </span>
                        </div>
                        <div className="flex items-center justify-between py-0.5">
                          <span className="flex items-center gap-2 text-neutral-200">
                            {testResult.asset.ok ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            ) : (
                              <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                            )}
                            {t('admin.assetEndpoint')}
                          </span>
                          <span className={`font-mono ${testResult.asset.ok ? 'text-emerald-400 font-medium' : 'text-rose-400'}`}>
                            {testResult.asset.ok ? `${testResult.asset.elapsed_ms} ms` : t('admin.testFailed', { code: testResult.asset.error_code || 'error' })}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              {!loadingSettings && !loadSettingsError && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-neutral-800">
                  <button
                    type="button"
                    onClick={() => void handleTestProxy()}
                    disabled={testingProxy || savingSettings || !proxyTemplate.trim()}
                    className="px-3.5 py-2 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-950 disabled:opacity-40 text-neutral-200 text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {testingProxy ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-neutral-400" />
                    ) : (
                      <Globe className="w-3.5 h-3.5 text-neutral-400" />
                    )}
                    {testingProxy ? t('admin.testing') : t('admin.testProxy')}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveSettings('')}
                      disabled={savingSettings || testingProxy || (!proxyTemplate && !savedTemplate)}
                      className="px-3 py-2 rounded-lg border border-neutral-800 text-neutral-300 hover:text-rose-400 hover:border-rose-800 hover:bg-rose-950/50 disabled:opacity-40 text-xs font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                    >
                      {t('admin.clearDirect')}
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleSaveSettings(proxyTemplate)}
                      disabled={savingSettings || testingProxy}
                      className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                    >
                      {savingSettings ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      {savingSettings ? t('admin.saving') : t('admin.saveProxy')}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* GitHub API Token Card */}
            <section className="bg-neutral-900 border border-neutral-800/90 rounded-xl shadow-xs hover:shadow-sm transition-shadow p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="flex items-start justify-between border-b border-neutral-800 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-neutral-800 text-white border border-neutral-200">
                      <KeyRound className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-neutral-100">{t('admin.tokenTitle')}</h2>
                      <p className="text-xs text-neutral-400">{t('admin.tokenSubtitle')}</p>
                    </div>
                  </div>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded font-medium border ${
                      tokenConfigured
                        ? 'bg-emerald-950 text-emerald-300 border-emerald-800/60'
                        : 'bg-amber-950 text-amber-300 border-amber-800/60'
                    }`}
                  >
                    {tokenConfigured ? t('admin.tokenConfigured') : t('admin.tokenAnonymous')}
                  </span>
                </div>

                <p className="text-xs text-neutral-300 leading-relaxed">
                  {t('admin.tokenIntro')}
                </p>

                {loadSettingsError ? (
                  <div className="p-3.5 rounded-lg bg-rose-950 border border-rose-800 text-xs text-rose-400 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                    <span>{t('admin.loadFailedProxyHint', { error: loadSettingsError })}</span>
                  </div>
                ) : loadingSettings ? (
                  <div className="py-12 text-center text-xs text-neutral-500 flex flex-col items-center justify-center gap-2">
                    <RefreshCw className="w-5 h-5 animate-spin text-neutral-500" />
                    <span>{t('admin.loading')}</span>
                  </div>
                ) : (
                  <div className="space-y-4 pt-1">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label htmlFor="github-token-input" className="text-xs font-semibold text-neutral-100">
                          {tokenConfigured ? t('admin.tokenReplaceLabel') : t('admin.tokenLabel')}
                        </label>
                        <a
                          href="https://github.com/settings/tokens"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300 hover:underline active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                        >
                          {t('admin.tokenCreateLink')}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                      <input
                        id="github-token-input"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={tokenInput}
                        onChange={(e) => setTokenInput(e.target.value)}
                        placeholder={tokenConfigured ? t('admin.tokenPlaceholderReplace') : 'ghp_... 或 github_pat_...'}
                        className="w-full rounded-lg border border-neutral-700 bg-neutral-950/40 px-3.5 py-2.5 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15 font-mono transition-all"
                      />
                      <div className="space-y-1 text-[11px] text-neutral-500 leading-normal">
                        <div>
                          <a
                            href="https://github.com/settings/personal-access-tokens/new"
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-emerald-400 hover:underline active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                          >
                            Fine-grained
                          </a>
                          {t('admin.tokenFineGrainedHint')}
                        </div>
                        <div>
                          <a
                            href="https://github.com/settings/tokens/new"
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-emerald-400 hover:underline active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                          >
                            Classic
                          </a>
                          {t('admin.tokenClassicHint')}
                        </div>
                        <div>{t('admin.tokenPrivateHint')}</div>
                      </div>
                    </div>

                    <div className="rounded-lg p-3 bg-neutral-950 border border-neutral-800/80 space-y-1.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            tokenConfigured ? 'bg-emerald-600 ring-2 ring-emerald-800' : 'bg-neutral-500'
                          }`}
                        />
                        <span className="text-neutral-300">
                          {tokenConfigured ? (
                            <>
                              {t('admin.tokenCurrent')}<span className="font-mono font-medium text-neutral-100">••••••••{tokenHint}</span>
                              <span className="ml-2 text-neutral-500">
                                {tokenEncrypted ? t('admin.tokenEncrypted') : t('admin.tokenPlain')}
                              </span>
                            </>
                          ) : (
                            t('admin.tokenAnonymousState')
                          )}
                        </span>
                      </div>
                      {tokenConfigured && tokenUsage && <GitHubTokenUsageRow usage={tokenUsage} />}
                      {tokenConfigured && !tokenEncrypted && (
                        <div className="flex items-start gap-1.5 pt-1 text-[11px] text-amber-300 bg-amber-950 border border-amber-800 rounded p-2">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            {t('admin.tokenPlainWarning')}
                          </span>
                        </div>
                      )}
                      {!masterKeyConfigured && !tokenConfigured && (
                        <div className="text-[11px] text-neutral-400 pt-0.5">
                          {t('admin.tokenNoMasterKey')}
                        </div>
                      )}
                    </div>

                    {tokenConflictError && (
                      <div className="p-3.5 rounded-lg bg-amber-950 border border-amber-800 text-xs text-amber-300 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>{t('admin.conflict')}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void loadSettings()}
                          className="px-2.5 py-1 rounded bg-amber-800/80 hover:bg-amber-700 text-amber-300 font-medium shrink-0 ml-2 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                        >
                          {t('admin.takeLatest')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {!loadingSettings && !loadSettingsError && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-neutral-800">
                  <button
                    type="button"
                    onClick={() => void handleSaveToken('')}
                    disabled={savingToken || !tokenConfigured}
                    className="px-3 py-2 rounded-lg border border-neutral-800 text-neutral-300 hover:text-rose-400 hover:border-rose-800 hover:bg-rose-950/50 disabled:opacity-40 text-xs font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {t('admin.tokenClear')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveToken(tokenInput)}
                    disabled={savingToken || !tokenInput.trim()}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {savingToken ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    {savingToken ? t('admin.saving') : t('admin.saveToken')}
                  </button>
                </div>
              )}
            </section>

            {/* GitHub Refresh Window Card */}
            <section className="lg:col-span-2 bg-neutral-900 border border-neutral-800/90 rounded-xl shadow-xs hover:shadow-sm transition-shadow p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="flex items-start justify-between border-b border-neutral-800 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-sky-950 text-sky-400 border border-sky-900/80">
                      <Timer className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-neutral-100">{t('admin.syncTitle')}</h2>
                      <p className="text-xs text-neutral-400">{t('admin.syncSubtitle')}</p>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-neutral-800 text-neutral-300">
                    {savedSyncMaxAge === '0s' ? t('admin.syncOff') : savedSyncMaxAge || t('admin.syncDefault')}
                  </span>
                </div>

                <p className="text-xs text-neutral-300 leading-relaxed">
                  {syncMaxAgeLocked ? t('admin.syncLocked') : t('admin.syncBody')}<strong>{savedSyncMaxAge === '0s' ? t('admin.syncOff') : savedSyncMaxAge || '1h0m0s'}</strong>。
                </p>

                {loadSettingsError ? (
                  <div className="p-3.5 rounded-lg bg-rose-950 border border-rose-800 text-xs text-rose-400 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                    <span>{t('admin.loadFailedProxyHint', { error: loadSettingsError })}</span>
                  </div>
                ) : loadingSettings ? (
                  <div className="py-8 text-center text-xs text-neutral-500 flex flex-col items-center justify-center gap-2">
                    <RefreshCw className="w-5 h-5 animate-spin text-neutral-500" />
                    <span>{t('admin.loading')}</span>
                  </div>
                ) : (
                  <div className="space-y-4 pt-1">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="sync-max-age-input" className="text-xs font-semibold text-neutral-100">
                          {t('admin.syncPeriod')}
                        </label>
                        {isSyncMaxAgeDirty && (
                          <span className="text-[11px] font-medium text-amber-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            {t('admin.unsavedChanges')}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <input
                          id="sync-max-age-input"
                          type="text"
                          value={syncMaxAge}
                          onChange={(e) => setSyncMaxAge(e.target.value)}
                          disabled={syncMaxAgeLocked}
                          placeholder="60m"
                          className="flex-1 min-w-[12rem] rounded-lg border border-neutral-700 bg-neutral-950/40 px-3.5 py-2.5 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15 font-mono transition-all"
                        />
                        {['30m', '60m', '6h', '24h'].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            disabled={syncMaxAgeLocked}
                            onClick={() => setSyncMaxAge(preset)}
                            className={`px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                              syncMaxAge.trim() === preset
                                ? 'border-emerald-600 bg-emerald-950 text-emerald-300'
                                : 'border-neutral-700 bg-neutral-900 text-neutral-200 hover:bg-neutral-950'
                            } active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
                          >
                            {preset === '30m' ? t('admin.syncPreset30m') : preset === '60m' ? t('admin.syncPreset60m') : preset === '6h' ? t('admin.syncPreset6h') : t('admin.syncPreset24h')}
                          </button>
                        ))}
                      </div>
                      <span className="block text-[11px] text-neutral-500 leading-normal">
                        {t('admin.syncHint')}
                      </span>
                    </div>

                    <div className="rounded-lg p-3 bg-neutral-950 border border-neutral-800/80 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            savedSyncMaxAge === '0s' ? 'bg-neutral-500' : 'bg-emerald-600 ring-2 ring-emerald-800'
                          }`}
                        />
                        <span className="text-neutral-300">
                          {savedSyncMaxAge === '0s' ? (
                            t('admin.syncOffState')
                          ) : (
                            <>
                              {t('admin.syncEffectiveBefore')}<span className="font-mono font-medium text-emerald-300">{savedSyncMaxAge || '1h0m0s'}</span>{t('admin.syncEffectiveAfter')}
                            </>
                          )}
                        </span>
                      </div>
                    </div>

                    {syncMaxAgeConflictError && (
                      <div className="p-3.5 rounded-lg bg-amber-950 border border-amber-800 text-xs text-amber-300 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>{t('admin.conflict')}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void loadSettings()}
                          className="px-2.5 py-1 rounded bg-amber-800/80 hover:bg-amber-700 text-amber-300 font-medium shrink-0 ml-2 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                        >
                          {t('admin.takeLatest')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {!loadingSettings && !loadSettingsError && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-neutral-800">
                  <button
                    type="button"
                    onClick={() => void handleSaveSyncMaxAge('')}
                    disabled={syncMaxAgeLocked || savingSyncMaxAge || savedSyncMaxAge === '1h0m0s'}
                    className="px-3 py-2 rounded-lg border border-neutral-800 text-neutral-300 hover:text-neutral-100 hover:bg-neutral-950 disabled:opacity-40 text-xs font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {t('admin.syncReset')}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveSyncMaxAge('0')}
                      disabled={syncMaxAgeLocked || savingSyncMaxAge || savedSyncMaxAge === '0s'}
                      className="px-3 py-2 rounded-lg border border-neutral-800 text-neutral-300 hover:text-rose-400 hover:border-rose-800 hover:bg-rose-950/50 disabled:opacity-40 text-xs font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                    >
                      {t('admin.syncDisable')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveSyncMaxAge(syncMaxAge)}
                      disabled={syncMaxAgeLocked || savingSyncMaxAge || !isSyncMaxAgeDirty}
                      className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                    >
                      {savingSyncMaxAge ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      {savingSyncMaxAge ? t('admin.saving') : t('admin.syncSave')}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Forced Update Threshold Card */}
            <section className="lg:col-span-2 bg-neutral-900 border border-neutral-800/90 rounded-xl shadow-xs hover:shadow-sm transition-shadow p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3 border-b border-neutral-800 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-amber-950 text-amber-400 border border-amber-900/80">
                      <ShieldAlert className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-neutral-100">{t('admin.minClientVersionTitle')}</h2>
                      <p className="text-xs text-neutral-400">{t('admin.minClientVersionSubtitle')}</p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded font-mono border ${
                      savedMinClientVersion
                        ? 'bg-amber-950 text-amber-300 border-amber-800/60'
                        : 'bg-neutral-800 text-neutral-300 border-neutral-800/60'
                    }`}
                  >
                    {savedMinClientVersion || t('admin.minClientVersionOff')}
                  </span>
                </div>

                <p className="text-xs text-neutral-300 leading-relaxed">
                  {t('admin.minClientVersionBody')}
                </p>

                {loadSettingsError ? (
                  <div className="p-3.5 rounded-lg bg-rose-950 border border-rose-800 text-xs text-rose-400 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                    <span>{t('admin.minClientVersionLoadFailed', { error: loadSettingsError })}</span>
                  </div>
                ) : loadingSettings ? (
                  <div className="py-8 text-center text-xs text-neutral-500 flex flex-col items-center justify-center gap-2">
                    <RefreshCw className="w-5 h-5 animate-spin text-neutral-500" />
                    <span>{t('admin.loading')}</span>
                  </div>
                ) : (
                  <div className="space-y-3 pt-1">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="min-client-version-input" className="text-xs font-semibold text-neutral-100">
                          {t('admin.minClientVersionLabel')}
                        </label>
                        {isMinClientVersionDirty && (
                          <span className="text-[11px] font-medium text-amber-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            {t('admin.unsavedChanges')}
                          </span>
                        )}
                      </div>
                      <input
                        id="min-client-version-input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        spellCheck={false}
                        value={minClientVersion}
                        onChange={(event) => setMinClientVersion(event.target.value)}
                        placeholder={t('admin.minClientVersionPlaceholder')}
                        className="w-full rounded-lg border border-neutral-700 bg-neutral-950/40 px-3.5 py-2.5 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15 font-mono transition-all"
                      />
                      <span className="block text-[11px] text-neutral-500 leading-normal">
                        {buildVersion
                          ? t('admin.minClientVersionHint', { version: buildVersion })
                          : t('admin.minClientVersionHintNoBuild')}
                      </span>
                    </div>

                    {/* 这一条是真正的护栏：声明值高于已发布版本时，所有客户端都会
                        被挡在强制更新窗口里，且无法从客户端内部解除。 */}
                    <div className="rounded-lg p-3 bg-amber-950/70 border border-amber-800/70 text-[11px] text-amber-300 flex items-start gap-2">
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      <span className="leading-normal">{t('admin.minClientVersionWarn')}</span>
                    </div>

                    {minClientVersionConflict && (
                      <div className="p-3.5 rounded-lg bg-amber-950 border border-amber-800 text-xs text-amber-300 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>{t('admin.conflict')}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void loadSettings()}
                          className="px-2.5 py-1 rounded bg-amber-800/80 hover:bg-amber-700 text-amber-300 font-medium shrink-0 ml-2 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                        >
                          {t('admin.takeLatest')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {!loadingSettings && !loadSettingsError && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-neutral-800">
                  <button
                    type="button"
                    onClick={() => void handleSaveMinClientVersion('')}
                    disabled={savingMinClientVersion || !savedMinClientVersion}
                    className="px-3 py-2 rounded-lg border border-neutral-800 text-neutral-300 hover:text-rose-400 hover:border-rose-800 hover:bg-rose-950/50 disabled:opacity-40 text-xs font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {t('admin.minClientVersionClear')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveMinClientVersion(minClientVersion)}
                    disabled={savingMinClientVersion || !isMinClientVersionDirty}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {savingMinClientVersion ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    {savingMinClientVersion ? t('admin.saving') : t('admin.minClientVersionSave')}
                  </button>
                </div>
              )}
            </section>

            {/* Suggested Update Card */}
            <section className="lg:col-span-2 bg-neutral-900 border border-neutral-800/90 rounded-xl shadow-xs hover:shadow-sm transition-shadow p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3 border-b border-neutral-800 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-emerald-950 text-emerald-400 border border-emerald-900/80">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-neutral-100">{t('admin.suggestTitle')}</h2>
                      <p className="text-xs text-neutral-400">{t('admin.suggestSubtitle')}</p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded font-mono border ${
                      savedSuggestVersion || !savedSuggestLagOff
                        ? 'bg-emerald-950 text-emerald-300 border-emerald-800/60'
                        : 'bg-neutral-800 text-neutral-300 border-neutral-800/60'
                    }`}
                  >
                    {savedSuggestVersion
                      ? t('admin.suggestBadgeVersion', { version: savedSuggestVersion })
                      : savedSuggestLagOff
                        ? t('admin.suggestOff')
                        : t('admin.suggestBadgeLag', {
                            major: savedSuggestLag.major,
                            minor: savedSuggestLag.minor,
                            patch: savedSuggestLag.patch,
                          })}
                  </span>
                </div>

                <p className="text-xs text-neutral-300 leading-relaxed">{t('admin.suggestBody')}</p>

                {loadSettingsError ? (
                  <div className="p-3.5 rounded-lg bg-rose-950 border border-rose-800 text-xs text-rose-400 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                    <span>{t('admin.minClientVersionLoadFailed', { error: loadSettingsError })}</span>
                  </div>
                ) : loadingSettings ? (
                  <div className="py-8 text-center text-xs text-neutral-500 flex flex-col items-center justify-center gap-2">
                    <RefreshCw className="w-5 h-5 animate-spin text-neutral-500" />
                    <span>{t('admin.loading')}</span>
                  </div>
                ) : (
                  <div className="space-y-3 pt-1">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="suggest-version-input" className="text-xs font-semibold text-neutral-100">
                          {t('admin.suggestVersionLabel')}
                        </label>
                        {isSuggestDirty && (
                          <span className="text-[11px] font-medium text-amber-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            {t('admin.unsavedChanges')}
                          </span>
                        )}
                      </div>
                      <input
                        id="suggest-version-input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        spellCheck={false}
                        value={suggestVersion}
                        onChange={(event) => setSuggestVersion(event.target.value)}
                        placeholder={t('admin.suggestVersionPlaceholder')}
                        className="w-full rounded-lg border border-neutral-700 bg-neutral-950/40 px-3.5 py-2.5 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15 font-mono transition-all"
                      />
                      <span className="block text-[11px] text-neutral-500 leading-normal">
                        {t('admin.suggestVersionHint')}
                      </span>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <LagInput
                        id="suggest-lag-major"
                        label={t('admin.suggestLagMajor')}
                        value={suggestLag.major}
                        onChange={(value) => setSuggestLag((prev) => ({ ...prev, major: value }))}
                      />
                      <LagInput
                        id="suggest-lag-minor"
                        label={t('admin.suggestLagMinor')}
                        value={suggestLag.minor}
                        onChange={(value) => setSuggestLag((prev) => ({ ...prev, minor: value }))}
                      />
                      <LagInput
                        id="suggest-lag-patch"
                        label={t('admin.suggestLagPatch')}
                        value={suggestLag.patch}
                        onChange={(value) => setSuggestLag((prev) => ({ ...prev, patch: value }))}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-neutral-500 leading-normal">{t('admin.suggestLagHint')}</span>
                      <button
                        type="button"
                        onClick={() => setSuggestLag({ major: '1', minor: '1', patch: '10' })}
                        className="px-2.5 py-1 rounded border border-neutral-800 text-neutral-300 hover:text-neutral-100 hover:bg-neutral-950 text-[11px] font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                      >
                        {t('admin.suggestDefaults')}
                      </button>
                    </div>

                    {/* 两种口径不能同时生效，否则「到底按哪个判」没人说得清。 */}
                    <div className="rounded-lg p-3 bg-sky-950/70 border border-sky-800/70 text-[11px] text-sky-300 flex items-start gap-2">
                      <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                      <span className="leading-normal">{t('admin.suggestPriorityWarning')}</span>
                    </div>

                    {suggestConflict && (
                      <div className="p-3.5 rounded-lg bg-amber-950 border border-amber-800 text-xs text-amber-300 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                          <span>{t('admin.conflict')}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void loadSettings()}
                          className="px-2.5 py-1 rounded bg-amber-800/80 hover:bg-amber-700 text-amber-300 font-medium shrink-0 ml-2 transition-colors active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                        >
                          {t('admin.takeLatest')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {!loadingSettings && !loadSettingsError && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-neutral-800">
                  <button
                    type="button"
                    onClick={() => void handleSaveSuggestPolicy('', { major: '0', minor: '0', patch: '0' })}
                    disabled={savingSuggest || (savedSuggestVersion === '' && savedSuggestLagOff)}
                    className="px-3 py-2 rounded-lg border border-neutral-800 text-neutral-300 hover:text-rose-400 hover:border-rose-800 hover:bg-rose-950/50 disabled:opacity-40 text-xs font-medium transition-colors cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {t('admin.suggestDisable')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveSuggestPolicy(suggestVersion, suggestLag)}
                    disabled={savingSuggest || !isSuggestDirty}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {savingSuggest ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    {savingSuggest ? t('admin.saving') : t('admin.suggestSave')}
                  </button>
                </div>
              )}
            </section>

            {/* Backup & migration: whole-configuration JSON export/import */}
            <div className="lg:col-span-2">
              <SettingsTransferCard
                apiBase={apiBase}
                revision={revision}
                onImported={handleSettingsImported}
                onConflict={() => setTagCatalogConflict(true)}
                onToast={showToast}
              />
            </div>

            {/* User Role Authorization Card — spans both columns, its form is wide */}
            <section className="lg:col-span-2 bg-neutral-900 border border-neutral-800/90 rounded-xl shadow-xs hover:shadow-sm transition-shadow p-6 flex flex-col justify-between space-y-6">
              <form onSubmit={(event) => void submitRoles(event)} className="space-y-5">
                <div className="flex items-start justify-between border-b border-neutral-800 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-neutral-800 text-neutral-100 border border-neutral-800/80">
                      <UserRoundCog className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-neutral-100">{t('admin.roleTitle')}</h2>
                      <p className="text-xs text-neutral-400">{t('admin.roleSubtitle')}</p>
                    </div>
                  </div>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 font-medium border border-emerald-800/60">
                    {t('admin.roleBadge')}
                  </span>
                </div>

                <p className="text-xs text-neutral-300 leading-relaxed">
                  {t('admin.roleBody')}
                </p>

                <div className="space-y-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-neutral-100">{t('admin.roleUserId')}</span>
                    <div className="flex gap-2">
                      <input
                        value={userID}
                        onChange={(event) => setUserID(event.target.value)}
                        inputMode="numeric"
                        pattern="[1-9][0-9]*"
                        required
                        placeholder={t('admin.roleUserIdPlaceholder')}
                        className="flex-1 rounded-lg border border-neutral-700 bg-neutral-950/40 px-3.5 py-2 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-600 focus:bg-neutral-900 focus:ring-2 focus:ring-emerald-400/15 font-mono transition-all"
                      />
                      <button
                        type="button"
                        onClick={() => void loadUserRoles()}
                        disabled={loadingRoles || !/^[1-9]\d*$/.test(userID.trim())}
                        className="px-3.5 py-2 rounded-lg border border-neutral-700 bg-neutral-900 hover:bg-neutral-950 disabled:opacity-40 text-neutral-200 text-xs font-medium flex items-center gap-1.5 transition-colors shadow-2xs shrink-0 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                      >
                        {loadingRoles ? <RefreshCw className="w-3 h-3 animate-spin text-neutral-400" /> : <KeyRound className="w-3.5 h-3.5 text-neutral-400" />}
                        {loadingRoles ? t('admin.roleQuerying') : t('admin.roleQuery')}
                      </button>
                    </div>
                  </label>

                  {/* Roles selection boxes */}
                  <div className="pt-2">
                    <span className="text-xs font-semibold text-neutral-100 block mb-2">{t('admin.roleAssign')}</span>
                    <div className="grid grid-cols-2 gap-3">
                      <label
                        className={`flex items-start gap-3 p-3 rounded-xl border transition-all cursor-pointer ${
                          author
                            ? 'border-emerald-500 bg-emerald-950/50 shadow-2xs'
                            : 'border-neutral-800 bg-neutral-950/50 hover:bg-neutral-950'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={author}
                          onChange={(event) => setAuthor(event.target.checked)}
                          className="mt-0.5 w-4 h-4 rounded text-emerald-400 focus:ring-emerald-400 accent-emerald-500"
                        />
                        <div className="space-y-0.5">
                          <span className="text-xs font-semibold text-neutral-100 block">{t('admin.roleAuthor')}</span>
                          <span className="text-[11px] text-neutral-400 block">{t('admin.roleAuthorHint')}</span>
                        </div>
                      </label>

                      <label
                        className={`flex items-start gap-3 p-3 rounded-xl border transition-all cursor-pointer ${
                          reviewer
                            ? 'border-emerald-500 bg-emerald-950/50 shadow-2xs'
                            : 'border-neutral-800 bg-neutral-950/50 hover:bg-neutral-950'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={reviewer}
                          onChange={(event) => setReviewer(event.target.checked)}
                          className="mt-0.5 w-4 h-4 rounded text-emerald-400 focus:ring-emerald-400 accent-emerald-500"
                        />
                        <div className="space-y-0.5">
                          <span className="text-xs font-semibold text-neutral-100 block">{t('admin.roleReviewer')}</span>
                          <span className="text-[11px] text-neutral-400 block">{t('admin.roleReviewerHint')}</span>
                        </div>
                      </label>
                    </div>
                  </div>

                  <div className="rounded-lg bg-neutral-950 border border-neutral-800/80 p-3 text-[11px] text-neutral-400 flex items-start gap-2 leading-relaxed">
                    <Info className="w-4 h-4 text-neutral-500 shrink-0 mt-0.5" />
                    <span>
                      {t('admin.roleNote')}
                    </span>
                  </div>

                  {lastSavedRoles && (
                    <div className="p-3 rounded-lg bg-emerald-950/80 border border-emerald-800/80 text-xs text-emerald-300 flex items-center justify-between">
                      <div className="flex items-center gap-1.5 font-mono">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        <span>{t('admin.roleSavedUser', { id: lastSavedRoles.id })}</span>
                      </div>
                      <span className="font-semibold">
                        {lastSavedRoles.roles.length ? lastSavedRoles.roles.join(t('common.listSeparator')) : t('admin.roleCleared')}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end pt-4 border-t border-neutral-800">
                  <button
                    type="submit"
                    disabled={savingRoles || !userID.trim()}
                    className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {savingRoles ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    {savingRoles ? t('admin.rolesSaving') : t('admin.rolesSave')}
                  </button>
                </div>
              </form>
            </section>
          </div>
        </>
      ) : (
        <I18nSettings
          apiBase={apiBase}
          revision={revision}
          onSaved={(state) => setRevision(state.revision)}
          // 冲突说明页面持有的 revision 已经落后：重新读一遍设置，让下一次保存
          // 带上最新的那个号，而不是让管理员在两张卡片之间反复撞冲突。
          onConflict={() => void loadSettings()}
          onToast={showToast}
        />
      )}
    </div>
  );
};
