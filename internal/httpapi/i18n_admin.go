package httpapi

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// ── 界面文案覆盖（Linguist 式） ──────────────────────────────────────
//
// 站点的界面文案有两层来源：
//
//   1. 前端字典（web/src/i18n/messages/*.ts）——随代码发布，是基线；
//   2. 服务端保存的覆盖文档（本文件）——管理员在管理页「多语言」标签里改的
//      那几条，运行时盖在基线之上。
//
// 基线永远在代码里，覆盖只存「被改过的键」，所以一次发布新增的键不会因为
// 覆盖文档里没有记录而消失；删掉一条覆盖就等于退回基线。
//
// 服务端不认识字典键集合（那在前端 bundle 里），因此这里只做形状与预算校验：
// 键的形状、语言标识、每条长度、整份文档大小。占位符一致性由前端校验，因为
// 只有它手里有基线原文。

// I18nOverrides 是「字典键 → 各语言替换文本」的存储形状。
//
// 值里可以有 AllLanguages 这个伪语言：它表示「所有语言都用这一句」，语义与
// Flarum Linguist 的同名字段一致。具体语言优先于 all。
type I18nOverrides map[string]LocalizedText

// AllLanguages 是「所有语言通用」的伪语言标识，不与真实语言冲突。
const AllLanguages = "all"

const (
	// maxI18nOverrideKeys 是覆盖条数上限。现有字典约 1136 条，这个上限等于
	// 「可以全部改掉」，同时挡住把这份文档当成数据库使的用法。
	maxI18nOverrideKeys = 1200
	// maxI18nOverrideRunes 是一条覆盖文本的长度上限（按语言分别计）。
	maxI18nOverrideRunes = 600
	// maxI18nOverrideKeyRunes 是键长度上限，现有最长键 44 个字符。
	maxI18nOverrideKeyRunes = 120
	// maxI18nOverridesBytes 是整份覆盖文档 JSON 序列化后的大小上限。它决定了
	// 每次页面加载要下载多少字节，所以必须是一个硬预算而不是「看起来很小」。
	maxI18nOverridesBytes = 256 * 1024
)

// i18nKeyPattern 描述字典键的形状：`命名空间.键`，全部 ASCII，与
// web/src/i18n/dictionary.ts 的命名约定一致（1136 个现有键全部匹配）。
var i18nKeyPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$`)

// isOverrideLanguage 报告某个语言标识是否可以作为覆盖的键。
func isOverrideLanguage(lang string) bool {
	return lang == AllLanguages || isSupportedLanguage(lang)
}

// overrideLanguages 是错误信息里列出的合法语言标识。
func overrideLanguages() string {
	return strings.Join(append(append([]string{}, SupportedLanguages...), AllLanguages), "/")
}

// normalizeI18nKey 校验一个字典键：去空白、限长、必须是点分命名空间形式。
func normalizeI18nKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if key == "" {
		return "", violation("invalid_i18n_key", "文案键不能为空")
	}
	if utf8.RuneCountInString(key) > maxI18nOverrideKeyRunes {
		return "", violation("invalid_i18n_key", "文案键 %q 超过 %d 个字符", key, maxI18nOverrideKeyRunes)
	}
	if !i18nKeyPattern.MatchString(key) {
		return "", violation("invalid_i18n_key", "文案键 %q 不是「命名空间.键」形式", key)
	}
	return key, nil
}

// normalizeI18nValues 校验一条覆盖的各语言文本。
//
// 规则与标签文案一致：语言标识必须原样是受支持的小写形式（`EN` 是录入错误而
// 不是别名，直接拒绝），空白条目的语义是「这一语言没写」而不是空串，换行是允许
// 的（界面里有整段说明文案），其他控制字符一律拒绝。
func normalizeI18nValues(code, key string, input LocalizedText) (LocalizedText, error) {
	if len(input) == 0 {
		return nil, nil
	}
	out := make(LocalizedText, len(input))
	for lang, raw := range input {
		normalized := strings.ToLower(strings.TrimSpace(lang))
		text := strings.TrimSpace(raw)
		if normalized == "" || text == "" {
			continue
		}
		if normalized != lang {
			return nil, violation(code, "文案 %s 的语言标识 %q 无效（支持 %s）", key, lang, overrideLanguages())
		}
		if !isOverrideLanguage(normalized) {
			return nil, violation(code, "文案 %s 的语言 %q 不受支持（支持 %s）", key, lang, overrideLanguages())
		}
		if utf8.RuneCountInString(text) > maxI18nOverrideRunes {
			return nil, violation(code, "文案 %s（%s）超过 %d 个字符", key, normalized, maxI18nOverrideRunes)
		}
		for _, r := range text {
			if r == '\n' {
				continue
			}
			if unicode.IsControl(r) {
				return nil, violation(code, "文案 %s 不能包含制表符等控制字符", key)
			}
		}
		out[normalized] = text
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// normalizeI18nOverrides 校验一整份覆盖文档，用于设置导入这条入口。
// 单键编辑走 normalizeI18nKey + normalizeI18nValues。
func normalizeI18nOverrides(input I18nOverrides) (I18nOverrides, error) {
	if len(input) == 0 {
		return nil, nil
	}
	if len(input) > maxI18nOverrideKeys {
		return nil, violation("invalid_i18n_overrides", "覆盖条数 %d 超过上限 %d", len(input), maxI18nOverrideKeys)
	}
	out := make(I18nOverrides, len(input))
	for rawKey, rawValues := range input {
		key, err := normalizeI18nKey(rawKey)
		if err != nil {
			return nil, err
		}
		values, err := normalizeI18nValues("invalid_i18n_overrides", key, rawValues)
		if err != nil {
			return nil, err
		}
		if values == nil {
			continue
		}
		out[key] = values
	}
	if len(out) == 0 {
		return nil, nil
	}
	if err := checkI18nOverrideBudget(out); err != nil {
		return nil, err
	}
	return out, nil
}

// checkI18nOverrideBudget 用序列化后的字节数判定预算：这份文档每次页面加载都
// 要下载一次，所以「字节数」才是真实成本，而不是条数。
func checkI18nOverrideBudget(overrides I18nOverrides) error {
	if len(overrides) == 0 {
		return nil
	}
	encoded, err := json.Marshal(overrides)
	if err != nil {
		return violation("invalid_i18n_overrides", "覆盖文档无法序列化")
	}
	if len(encoded) > maxI18nOverridesBytes {
		return violation(
			"i18n_overrides_too_large",
			"覆盖文档约 %d KiB，超过上限 %d KiB",
			(len(encoded)+1023)/1024,
			maxI18nOverridesBytes/1024,
		)
	}
	return nil
}

// cloneI18nOverrides 深拷贝：map 是引用，直接把存储里的那份交给响应处理会让
// 调用方的改动写回持久化设置。
func cloneI18nOverrides(overrides I18nOverrides) I18nOverrides {
	if overrides == nil {
		return nil
	}
	out := make(I18nOverrides, len(overrides))
	for key, values := range overrides {
		entry := make(LocalizedText, len(values))
		for lang, text := range values {
			entry[lang] = text
		}
		out[key] = entry
	}
	return out
}

// overridePointer 供导出使用：导出的文档总是带上这个字段（没有覆盖时是 `{}`），
// 这样把导出文件重新导入就能还原成同一份覆盖集合，而不是「保留现状」。
func overridePointer(overrides I18nOverrides) *I18nOverrides {
	cloned := cloneI18nOverrides(overrides)
	if cloned == nil {
		cloned = I18nOverrides{}
	}
	return &cloned
}

// ── 响应形状 ────────────────────────────────────────────────────────

// i18nOverridesResponse 是公开读取与保存响应共用的部分：前端拿它合进字典。
// Revision 就是设置修订号——覆盖文档是设置的一部分，两个管理员同时改不同卡片
// 时也必须串行。
type i18nOverridesResponse struct {
	Revision        uint64        `json:"revision"`
	DefaultLanguage string        `json:"default_language"`
	Locales         []string      `json:"locales"`
	Overrides       I18nOverrides `json:"overrides"`
}

// i18nCoverage 是「内容侧还有多少没翻」的快照。界面文案的覆盖在上面，这里统计
// 的是模组与标签这些服务端内容：只有中文时英文读者只能看到中文，管理员需要
// 知道这个欠账有多大。
type i18nCoverage struct {
	ModsTotal                 int `json:"mods_total"`
	ModsMissingEnglishSummary int `json:"mods_missing_english_summary"`
	TagsTotal                 int `json:"tags_total"`
	TagsMissingEnglishName    int `json:"tags_missing_english_name"`
	OverrideKeys              int `json:"override_keys"`
}

type i18nAdminResponse struct {
	i18nOverridesResponse
	Coverage      i18nCoverage `json:"coverage"`
	OverrideBytes int          `json:"override_bytes"`
	LimitBytes    int          `json:"override_limit_bytes"`
}

func (s *Store) i18nOverridesLocked() i18nOverridesResponse {
	// 空覆盖也序列化成 `{}` 而不是 `null`：前端与客户端都按「对象里查键」使用，
	// 收到 null 的客户端如果忘了判空就会在 Object.entries 上直接崩。
	overrides := cloneI18nOverrides(s.Catalog.Settings.I18nOverrides)
	if overrides == nil {
		overrides = I18nOverrides{}
	}
	return i18nOverridesResponse{
		Revision:        s.Catalog.Settings.Revision,
		DefaultLanguage: DefaultLanguage,
		Locales:         append([]string{}, SupportedLanguages...),
		Overrides:       overrides,
	}
}

// hasTranslation 报告这条文本是否有该语言的显式内容。统计「缺英文」时必须用它
// 而不是 For("en")：For 会把中文原文当成英文读者的回退，回退不是翻译。
func (t LocalizedText) hasTranslation(lang string) bool {
	return strings.TrimSpace(t[lang]) != ""
}

// i18nCoverageLocked 统计可公开访问的内容里缺英文的那些条数。判定口径与公开
// 目录一致：未发布或没有已发布版本的模组不算内容，标签则以「有英文显示名」为准。
func (s *Store) i18nCoverageLocked() i18nCoverage {
	coverage := i18nCoverage{OverrideKeys: len(s.Catalog.Settings.I18nOverrides)}
	for i := range s.Catalog.Mods {
		mod := &s.Catalog.Mods[i]
		if mod.Unpublished {
			continue
		}
		latest, ok := s.Catalog.Versions[mod.LatestVersionID]
		if !ok || latest.ModID != mod.ID || latest.State != "published" {
			continue
		}
		coverage.ModsTotal++
		if !mod.Summary.hasTranslation("en") {
			coverage.ModsMissingEnglishSummary++
		}
	}
	for _, group := range s.effectiveTagCatalogLocked() {
		coverage.TagsTotal++
		if !group.DisplayName.hasTranslation("en") {
			coverage.TagsMissingEnglishName++
		}
		for _, child := range group.Children {
			coverage.TagsTotal++
			if !child.DisplayName.hasTranslation("en") {
				coverage.TagsMissingEnglishName++
			}
		}
	}
	return coverage
}

func (s *Store) i18nAdminResponseLocked() i18nAdminResponse {
	encoded, _ := json.Marshal(s.Catalog.Settings.I18nOverrides)
	return i18nAdminResponse{
		i18nOverridesResponse: s.i18nOverridesLocked(),
		Coverage:              s.i18nCoverageLocked(),
		OverrideBytes:         len(encoded),
		LimitBytes:            maxI18nOverridesBytes,
	}
}

// ── 读取：公开端点 ──────────────────────────────────────────────────

// handlePublicI18n 把覆盖文档发给任何访客：它是界面文案的一部分，登录与否都要
// 能拿到。响应带 ETag 且 `no-cache`，所以浏览器每次会回来问一次，但常态是 304。
func (s *Store) handlePublicI18n(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	s.mu.RLock()
	resp := s.i18nOverridesLocked()
	s.mu.RUnlock()

	body, err := json.Marshal(resp)
	if err != nil {
		writeError(w, 500, "storage_error", "failed to encode translations")
		return
	}
	etag := fmt.Sprintf(`"%d-%d"`, resp.Revision, len(body))
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	if match := strings.TrimSpace(r.Header.Get("If-None-Match")); match != "" && match == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(200)
	_, _ = w.Write(body)
}

// ── 读写：管理端点 ──────────────────────────────────────────────────

// i18nEdit 是一次 PATCH 里对某个键的改动。Values 里没出现的语言表示「这一语言
// 退回基线」，整份为空表示删掉这条覆盖。
type i18nEdit struct {
	Key    string        `json:"key"`
	Values LocalizedText `json:"values"`
}

func (s *Store) handleAdminI18n(w http.ResponseWriter, r *http.Request) {
	session, ok := s.readSession(r)
	if !ok {
		writeError(w, 401, "unauthenticated", "login required")
		return
	}
	if !containsRole(s.effectiveRoles(session), "admin") {
		writeError(w, 403, "forbidden", "administrator role required")
		return
	}

	switch r.Method {
	case http.MethodGet:
		s.mu.RLock()
		resp := s.i18nAdminResponseLocked()
		s.mu.RUnlock()
		writeJSON(w, 200, resp)

	case http.MethodPatch:
		s.patchI18nOverrides(w, r, session)

	default:
		writeError(w, 405, "method_not_allowed", "method is not supported")
	}
}

func (s *Store) patchI18nOverrides(w http.ResponseWriter, r *http.Request, session authSession) {
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(session.CSRF)) != 1 {
		writeError(w, 403, "csrf_invalid", "invalid CSRF token")
		return
	}
	if !isSameOrigin(r) {
		writeError(w, 403, "cross_origin_forbidden", "cross-origin requests are forbidden")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxI18nOverridesBytes)
	var payload struct {
		Revision *uint64    `json:"revision"`
		Edits    []i18nEdit `json:"edits"`
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil || payload.Revision == nil {
		writeError(w, 400, "validation_failed", "revision and edits are required")
		return
	}
	if len(payload.Edits) == 0 {
		writeError(w, 400, "validation_failed", "at least one edit is required")
		return
	}
	if len(payload.Edits) > maxI18nOverrideKeys {
		writeError(w, 400, "validation_failed", fmt.Sprintf("at most %d edits are accepted per request", maxI18nOverrideKeys))
		return
	}

	// 全部校验在做任何改动之前完成：一次请求里的第 3 条非法不该让前 2 条落盘。
	type preparedEdit struct {
		key    string
		values LocalizedText
	}
	prepared := make([]preparedEdit, 0, len(payload.Edits))
	for _, edit := range payload.Edits {
		key, err := normalizeI18nKey(edit.Key)
		if err != nil {
			writeTagError(w, err)
			return
		}
		values, err := normalizeI18nValues("invalid_i18n_values", key, edit.Values)
		if err != nil {
			writeTagError(w, err)
			return
		}
		prepared = append(prepared, preparedEdit{key: key, values: values})
	}

	s.mu.Lock()
	if *payload.Revision != s.Catalog.Settings.Revision {
		s.mu.Unlock()
		writeError(w, 409, "settings_conflict", "settings revision conflict")
		return
	}

	next := cloneI18nOverrides(s.Catalog.Settings.I18nOverrides)
	if next == nil {
		next = I18nOverrides{}
	}
	changed := 0
	for _, edit := range prepared {
		if edit.values == nil {
			if _, existed := next[edit.key]; existed {
				delete(next, edit.key)
				changed++
			}
			continue
		}
		if !localizedEqual(next[edit.key], edit.values) {
			changed++
		}
		next[edit.key] = edit.values
	}
	if len(next) > maxI18nOverrideKeys {
		s.mu.Unlock()
		writeError(w, 400, "invalid_i18n_overrides", fmt.Sprintf("覆盖条数超过上限 %d", maxI18nOverrideKeys))
		return
	}
	if err := checkI18nOverrideBudget(next); err != nil {
		s.mu.Unlock()
		writeTagError(w, err)
		return
	}
	if len(next) == 0 {
		next = nil
	}

	prev := s.Catalog.Settings.I18nOverrides
	prevAuditLen := len(s.Catalog.SettingsAudit)
	prevRevision := s.Catalog.Settings.Revision
	s.Catalog.Settings.I18nOverrides = next
	s.Catalog.Settings.Revision = prevRevision + 1
	s.Catalog.SettingsAudit = append(s.Catalog.SettingsAudit, SettingsAuditEvent{
		ActorID:        session.User.ID,
		At:             time.Now().UTC(),
		I18nChanged:    changed > 0,
		I18nEditCount:  changed,
		I18nOverrideNo: len(next),
		Revision:       s.Catalog.Settings.Revision,
	})
	if err := s.saveLocked(); err != nil {
		s.Catalog.Settings.I18nOverrides = prev
		s.Catalog.Settings.Revision = prevRevision
		s.Catalog.SettingsAudit = s.Catalog.SettingsAudit[:prevAuditLen]
		s.mu.Unlock()
		writeError(w, 500, "storage_error", "failed to save translations")
		return
	}
	resp := s.i18nAdminResponseLocked()
	s.mu.Unlock()

	writeJSON(w, 200, resp)
}

// i18nOverridesEqual 比较两份覆盖文档是否逐键逐语言相同（用于审计里判断这次
// 导入是不是真的动了译文）。
func i18nOverridesEqual(a, b I18nOverrides) bool {
	if len(a) != len(b) {
		return false
	}
	for key, values := range a {
		if !localizedEqual(values, b[key]) {
			return false
		}
	}
	return true
}
