/**
 * 语言 context 与 hook。
 *
 * 这里是唯一的语言状态来源：`lang`、`setLang`，以及两个取值入口
 * - `t(key, vars)`     界面文案（来自 dictionary）
 * - `resolve(text)`    服务端下发的模组/标签多语言文本
 *
 * 纯逻辑（初始语言判定、插值、回退链）都在 languagePreference.ts /
 * translate.ts 里，本文件只做 React 接线，方便测试纯函数。
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LANG_STORAGE_KEY, DEFAULT_LANG, type Lang, type LocalizedText, type TVars } from './types';
import {
  browserLanguages,
  defaultStorage,
  normalizeLangTag,
  persistLang,
  readStoredLang,
  resolveLangPreference,
} from './languagePreference';
import { parseOverrideMap, type OverrideMap } from './overrides';
import { applyDocumentLang, resolveLocalized, translate } from './translate';
import { apiBase } from '../apiBase';
import { fetchI18nOverrides } from '../../../ui/i18n-api';

export interface I18nContextValue {
  /** 当前界面语言。 */
  lang: Lang;
  /** 切换语言；会持久化到 localStorage。 */
  setLang: (lang: Lang) => void;
  /** 文案查表 + `{name}` 插值。查找顺序：服务端覆盖 → 当前语言 → 中文 → 键名本身。 */
  t: (key: string, vars?: TVars) => string;
  /** 渲染服务端多语言文本的唯一入口：请求语言 → 中文 → 第一个非空值 → ''。 */
  resolve: (text: LocalizedText | string | null | undefined) => string;
  /** `t` 的别名糖：format(template, vars) 与 t(key, vars) 完全等价。 */
  format: (key: string, vars?: TVars) => string;
  /** 服务端保存的界面文案覆盖；加载完成前为空对象（此时一切走代码里的基线）。 */
  overrides: OverrideMap;
  /** 重新拉取覆盖文档。管理页保存译文后调用，本页立即生效。 */
  reloadOverrides: () => Promise<void>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

/** 首帧就定好语言，避免先渲染中文再闪一下英文。 */
function initialLang(): Lang {
  return resolveLangPreference({
    stored: readStoredLang(defaultStorage()),
    languages: browserLanguages(),
  });
}

export const LangProvider: React.FC<{
  children: React.ReactNode;
  initialLang?: Lang;
  /**
   * 首屏闸门已经取到的覆盖文档。
   *
   * 给出时它就是首帧的值，并且不再自己发一次 `/i18n`：首屏的关键请求只该有一次，
   * 第二次也不会更快，只会让「已经确认过的译文」再被一份更晚的响应覆盖。
   * 未给出（组件测试、不经首屏闸门的单独挂载）时仍按原来的方式在挂载后拉取。
   */
  initialOverrides?: OverrideMap;
}> = ({ children, initialLang: initial, initialOverrides }) => {
  const [lang, setLangState] = useState<Lang>(initial ?? initialLang);
  // 覆盖文档是[基线之外的增量]：拿不到就继续用基线，界面不该因为一次网络失败
  // 变成键名。因此失败时保持空对象，不写错误状态。
  const [overrides, setOverrides] = useState<OverrideMap>(() => initialOverrides ?? {});
  const overridesPrefetched = useRef(initialOverrides !== undefined);

  const reloadOverrides = useCallback(async () => {
    try {
      const state = await fetchI18nOverrides(apiBase());
      setOverrides(parseOverrideMap(state.overrides));
    } catch {
      /* 保持现有覆盖：一次失败的刷新不该把已经生效的译文撤掉 */
    }
  }, []);

  // 首帧先按基线渲染，覆盖文档到达后再刷新文案；比页面上少一段内容要可接受。
  // 闸门已经取过覆盖文档时跳过这一跳：首屏关键请求只发一次。
  useEffect(() => {
    if (overridesPrefetched.current) return;
    void reloadOverrides();
  }, [reloadOverrides]);

  // `<html lang>` 同时决定读屏发音与 CJK 字体的字形选择，必须跟着语言走。
  // 标题与 meta 描述一并改写：`index.html` 里只能写死一种语言，而浏览器标签页
  // 和分享卡片都是用户可见的。
  useEffect(() => {
    applyDocumentLang(lang, (key) => translate(lang, key, undefined, overrides));
  }, [lang, overrides]);

  // 同一浏览器多标签页时保持一致：另一个标签切换语言，这里跟着变。
  useEffect(() => {
    const storage = defaultStorage();
    if (typeof window === 'undefined' || !storage) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LANG_STORAGE_KEY) return;
      const next = normalizeLangTag(event.newValue);
      if (next) setLangState(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    persistLang(defaultStorage(), next);
  }, []);

  const value = useMemo<I18nContextValue>(() => {
    const t = (key: string, vars?: TVars) => translate(lang, key, vars, overrides);
    return {
      lang,
      setLang,
      t,
      resolve: (text) => resolveLocalized(text, lang),
      format: t,
      overrides,
      reloadOverrides,
    };
  }, [lang, setLang, overrides, reloadOverrides]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

/**
 * 取当前语言与取值函数。
 *
 * Provider 之外调用会直接返回一个以默认语言（中文）工作的实现，
 * 而不是抛错：这能让只关心 `t()` 的组件在孤立测试里直接渲染。
 */
export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (ctx) return ctx;
  const t = (key: string, vars?: TVars) => translate(DEFAULT_LANG, key, vars);
  return {
    lang: DEFAULT_LANG,
    setLang: () => {},
    t,
    resolve: (text) => resolveLocalized(text, DEFAULT_LANG),
    format: t,
    overrides: {},
    reloadOverrides: async () => {},
  };
}
