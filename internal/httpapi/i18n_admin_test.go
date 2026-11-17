package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// patchAdminI18n posts one PATCH with the given body and returns the response
// plus the decoded payload.
func patchAdminI18n(t *testing.T, url string, cookie *http.Cookie, csrf, body string) (*http.Response, map[string]any) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPatch, url+"/api/v1/admin/i18n", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if csrf != "" {
		req.Header.Set("X-CSRF-Token", csrf)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var decoded map[string]any
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &decoded)
	}
	return res, decoded
}

func getJSON(t *testing.T, url string, cookie *http.Cookie, headers map[string]string) (*http.Response, map[string]any) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var decoded map[string]any
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &decoded)
	}
	return res, decoded
}

// A key has to look like `namespace.key`; a language has to be one the hub
// stores, or the "all" pseudo-locale Linguist also exposes.
func TestNormalizeI18nOverrides(t *testing.T) {
	got, err := normalizeI18nOverrides(I18nOverrides{
		"catalog.title":   {"zh": "  模组目录  ", "en": "", "all": "  "},
		"admin.saveProxy": {"all": "Save"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got["catalog.title"]["zh"] != "模组目录" || len(got["catalog.title"]) != 1 {
		t.Fatalf("blank entries must be dropped, got %+v", got["catalog.title"])
	}
	if got["admin.saveProxy"]["all"] != "Save" {
		t.Fatalf("the all pseudo-locale must survive, got %+v", got["admin.saveProxy"])
	}

	for _, tc := range []struct {
		name  string
		input I18nOverrides
		code  string
	}{
		{"no namespace", I18nOverrides{"catalog": {"zh": "目录"}}, "invalid_i18n_key"},
		{"empty segment", I18nOverrides{"catalog..title": {"zh": "目录"}}, "invalid_i18n_key"},
		{"unknown language", I18nOverrides{"catalog.title": {"ja": "カタログ"}}, "invalid_i18n_overrides"},
		{"case variant", I18nOverrides{"catalog.title": {"EN": "Catalog"}}, "invalid_i18n_overrides"},
		{"control character", I18nOverrides{"catalog.title": {"zh": "目\u0000录"}}, "invalid_i18n_overrides"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := normalizeI18nOverrides(tc.input)
			var v *tagViolation
			if err == nil || !asViolation(err, &v) {
				t.Fatalf("expected a violation, got %v", err)
			}
			if v.code != tc.code {
				t.Fatalf("code = %q, want %q", v.code, tc.code)
			}
		})
	}

	// A single entry over the per-language budget is rejected.
	long := strings.Repeat("长", maxI18nOverrideRunes+1)
	if _, err := normalizeI18nOverrides(I18nOverrides{"catalog.title": {"zh": long}}); err == nil {
		t.Fatal("expected the rune budget to reject the value")
	}

	// The whole-document byte budget is enforced with its own error code so the
	// panel can explain why a big batch was refused.
	big := I18nOverrides{}
	for i := 0; i < maxI18nOverrideKeys; i++ {
		key := "catalog.key" + strings.Repeat("x", i%5) + string(rune('a'+i%26)) + itoa(i)
		big[key] = LocalizedText{"zh": strings.Repeat("长", maxI18nOverrideRunes), "en": strings.Repeat("x", maxI18nOverrideRunes)}
	}
	_, err = normalizeI18nOverrides(big)
	var v *tagViolation
	if err == nil || !asViolation(err, &v) || v.code != "i18n_overrides_too_large" {
		t.Fatalf("expected the byte budget to reject the map, got %v", err)
	}
}

func asViolation(err error, target **tagViolation) bool {
	v, ok := err.(*tagViolation)
	if ok {
		*target = v
	}
	return ok
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

// The override map is public copy, but only admins may change it, and a write
// without the CSRF token is refused before it reaches the store.
func TestAdminI18nPermissions(t *testing.T) {
	store, adminCookie, _, userCookie, userCSRF := createTestStoreWithAdmin(t)
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	if res, _ := getJSON(t, server.URL+"/api/v1/admin/i18n", nil, nil); res.StatusCode != 401 {
		t.Fatalf("anonymous read = %d, want 401", res.StatusCode)
	}
	if res, _ := getJSON(t, server.URL+"/api/v1/admin/i18n", userCookie, nil); res.StatusCode != 403 {
		t.Fatalf("non-admin read = %d, want 403", res.StatusCode)
	}

	body := `{"revision":0,"edits":[{"key":"catalog.title","values":{"zh":"目录"}}]}`
	if res, _ := patchAdminI18n(t, server.URL, userCookie, userCSRF, body); res.StatusCode != 403 {
		t.Fatalf("non-admin write = %d, want 403", res.StatusCode)
	}
	if res, _ := patchAdminI18n(t, server.URL, adminCookie, "", body); res.StatusCode != 403 {
		t.Fatalf("missing CSRF = %d, want 403", res.StatusCode)
	}
}

// Editing copy bumps the settings revision (the map is part of the settings
// document), the public endpoint serves the result, and deleting the edit puts
// the dictionary back on its baseline.
func TestAdminI18nEditLifecycle(t *testing.T) {
	store, adminCookie, adminCSRF, _, _ := createTestStoreWithAdmin(t)
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	_, state := getJSON(t, server.URL+"/api/v1/admin/i18n", adminCookie, nil)
	rev := uint64(state["revision"].(float64))
	if locales, ok := state["locales"].([]any); !ok || len(locales) != 2 {
		t.Fatalf("locales = %v", state["locales"])
	}
	if state["default_language"] != "zh" {
		t.Fatalf("default_language = %v", state["default_language"])
	}

	body := `{"revision":` + itoa(int(rev)) + `,"edits":[` +
		`{"key":"catalog.title","values":{"zh":"模组库","en":"Mod library"}},` +
		`{"key":"admin.saveProxy","values":{"all":"Apply"}}` + `]}`
	res, saved := patchAdminI18n(t, server.URL, adminCookie, adminCSRF, body)
	if res.StatusCode != 200 {
		t.Fatalf("patch = %d", res.StatusCode)
	}
	newRev := uint64(saved["revision"].(float64))
	if newRev != rev+1 {
		t.Fatalf("revision = %d, want %d", newRev, rev+1)
	}
	overrides, _ := saved["overrides"].(map[string]any)
	if len(overrides) != 2 {
		t.Fatalf("overrides = %v", overrides)
	}

	// Public read is anonymous and carries the same map.
	public, payload := getJSON(t, server.URL+"/api/v1/i18n", nil, nil)
	if public.StatusCode != 200 {
		t.Fatalf("public read = %d", public.StatusCode)
	}
	publicOverrides, _ := payload["overrides"].(map[string]any)
	if len(publicOverrides) != 2 {
		t.Fatalf("public overrides = %v", publicOverrides)
	}
	etag := public.Header.Get("ETag")
	if etag == "" {
		t.Fatal("public read must be revalidatable with an ETag")
	}
	if cache := public.Header.Get("Cache-Control"); cache != "no-cache" {
		t.Fatalf("Cache-Control = %q", cache)
	}
	if res, _ := getJSON(t, server.URL+"/api/v1/i18n", nil, map[string]string{"If-None-Match": etag}); res.StatusCode != 304 {
		t.Fatalf("revalidation = %d, want 304", res.StatusCode)
	}

	// A stale revision is a conflict, not a silent overwrite.
	stale := `{"revision":` + itoa(int(rev)) + `,"edits":[{"key":"catalog.title","values":{"zh":"旧"}}]}`
	if res, _ := patchAdminI18n(t, server.URL, adminCookie, adminCSRF, stale); res.StatusCode != 409 {
		t.Fatalf("stale revision = %d, want 409", res.StatusCode)
	}

	// An empty values object removes the override.
	remove := `{"revision":` + itoa(int(newRev)) + `,"edits":[{"key":"catalog.title","values":{}}]}`
	res, after := patchAdminI18n(t, server.URL, adminCookie, adminCSRF, remove)
	if res.StatusCode != 200 {
		t.Fatalf("delete = %d", res.StatusCode)
	}
	remaining, _ := after["overrides"].(map[string]any)
	if _, ok := remaining["catalog.title"]; ok || len(remaining) != 1 {
		t.Fatalf("overrides after delete = %v", remaining)
	}

	// The audit trail records the edit without exposing copy.
	store.mu.RLock()
	audit := store.Catalog.SettingsAudit
	store.mu.RUnlock()
	if len(audit) != 2 || !audit[1].I18nChanged || audit[1].I18nEditCount != 1 {
		t.Fatalf("audit = %+v", audit)
	}
}

// An invalid edit anywhere in the batch leaves the stored map untouched.
func TestAdminI18nRejectsInvalidBatchAtomically(t *testing.T) {
	store, adminCookie, adminCSRF, _, _ := createTestStoreWithAdmin(t)
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	_, state := getJSON(t, server.URL+"/api/v1/admin/i18n", adminCookie, nil)
	rev := int(state["revision"].(float64))
	body := `{"revision":` + itoa(rev) + `,"edits":[` +
		`{"key":"catalog.title","values":{"zh":"目录"}},` +
		`{"key":"not a key","values":{"zh":"坏键"}}]}`
	res, _ := patchAdminI18n(t, server.URL, adminCookie, adminCSRF, body)
	if res.StatusCode != 400 {
		t.Fatalf("invalid batch = %d, want 400", res.StatusCode)
	}
	store.mu.RLock()
	overrides := store.Catalog.Settings.I18nOverrides
	revision := store.Catalog.Settings.Revision
	store.mu.RUnlock()
	if len(overrides) != 0 || revision != uint64(rev) {
		t.Fatalf("a rejected batch changed state: %v rev=%d", overrides, revision)
	}
}

// Coverage counts only catalog-visible content: an unpublished mod or one
// without a published version is not "untranslated content" an admin can act on.
func TestI18nCoverageCounts(t *testing.T) {
	store, _, _, _, _ := createTestStoreWithAdmin(t)
	store.Catalog.Versions = map[string]Version{
		"v1": {ID: "v1", ModID: "m1", State: "published"},
		"v2": {ID: "v2", ModID: "m2", State: "draft"},
		"v3": {ID: "v3", ModID: "m3", State: "published"},
	}
	store.Catalog.Mods = []Mod{
		{ID: "m1", LatestVersionID: "v1", Summary: LocalizedText{"zh": "只有中文"}},
		{ID: "m2", LatestVersionID: "v2"},
		{ID: "m3", LatestVersionID: "v3", Summary: LocalizedText{"zh": "中文", "en": "English"}},
		{ID: "m4", LatestVersionID: "v1", Unpublished: true},
	}
	store.Catalog.Settings.TagCatalog = []TagGroup{
		{Name: "工具", DisplayName: LocalizedText{"zh": "工具"}, Children: []TagChild{
			{Name: "绘图", DisplayName: LocalizedText{"zh": "绘图", "en": "Drawing"}},
		}},
		{Name: "音乐", DisplayName: LocalizedText{"zh": "音乐", "en": "Music"}},
	}

	store.mu.RLock()
	coverage := store.i18nCoverageLocked()
	store.mu.RUnlock()

	if coverage.ModsTotal != 2 || coverage.ModsMissingEnglishSummary != 1 {
		t.Fatalf("mod coverage = %+v", coverage)
	}
	if coverage.TagsTotal != 3 || coverage.TagsMissingEnglishName != 1 {
		t.Fatalf("tag coverage = %+v", coverage)
	}
}

// 空覆盖要序列化成 `{}`：客户端按「对象里查键」使用，收到 null 会直接崩。
func TestPublicI18nEmptyOverridesIsObject(t *testing.T) {
	store, _, _, _, _ := createTestStoreWithAdmin(t)
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	res, err := http.Get(server.URL + "/api/v1/i18n")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"overrides":{}`) {
		t.Fatalf("empty overrides encoded as %s", raw)
	}
}
