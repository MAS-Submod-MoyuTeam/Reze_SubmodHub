package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/reze/submodhub/internal/version"
)

// clientPolicyPayload mirrors the public contract the startup guard reads.
// It is decoded from the wire on purpose: the guard ships inside clients that
// were built long before this server, so the JSON names are the contract.
type clientPolicyPayload struct {
	ServerVersion    string `json:"server_version"`
	MinClientVersion string `json:"min_client_version"`
	Enforced         bool   `json:"enforced"`
	ReleaseURL       string `json:"release_url"`
}

func readClientPolicy(t *testing.T, h http.Handler) (clientPolicyPayload, *http.Response) {
	t.Helper()
	w := transferCall(h, http.MethodGet, "/api/v1/client-policy", "", nil, "", "")
	if w.Code != http.StatusOK {
		t.Fatalf("client-policy = %d %s", w.Code, w.Body.String())
	}
	var payload clientPolicyPayload
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode client-policy: %v", err)
	}
	return payload, w.Result()
}

// settingsRevision reads the revision the next settings PATCH has to carry.
func settingsRevision(t *testing.T, h http.Handler, cookie *http.Cookie) uint64 {
	t.Helper()
	w := transferCall(h, http.MethodGet, "/api/v1/admin/settings", "", cookie, "", "")
	if w.Code != http.StatusOK {
		t.Fatalf("read settings = %d %s", w.Code, w.Body.String())
	}
	var payload struct {
		Revision uint64 `json:"revision"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	return payload.Revision
}

func TestClientPolicyDisabledByDefault(t *testing.T) {
	_, _, _, h := transferFixture(t)

	payload, res := readClientPolicy(t, h)
	if payload.Enforced {
		t.Fatalf("expected the check to be off by default, got %+v", payload)
	}
	if payload.MinClientVersion != "" {
		t.Fatalf("expected an empty threshold, got %q", payload.MinClientVersion)
	}
	if payload.ServerVersion != version.Version {
		t.Fatalf("server_version = %q, want %q", payload.ServerVersion, version.Version)
	}
	wantRelease := "https://github.com/" + version.RepoOwner + "/" + version.RepoName + "/releases/latest"
	if payload.ReleaseURL != wantRelease {
		t.Fatalf("release_url = %q, want %q", payload.ReleaseURL, wantRelease)
	}
	// The threshold moves from the settings page at any time; a cached answer
	// would keep an old client past the window it needs to see.
	if got := res.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
}

func TestClientPolicyFollowsAdminThreshold(t *testing.T) {
	s, admin, csrf, h := transferFixture(t)

	w := transferCall(h, http.MethodPatch, "/api/v1/admin/settings",
		`{"min_client_version":"v0.10.20","revision":`+fmt.Sprint(settingsRevision(t, h, admin))+`}`, admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("patch threshold = %d %s", w.Code, w.Body.String())
	}
	// The stored value is canonical: the settings page and the public policy
	// must never disagree about what was declared.
	payload, _ := readClientPolicy(t, h)
	if !payload.Enforced || payload.MinClientVersion != "0.10.20" {
		t.Fatalf("policy after patch = %+v", payload)
	}

	s.mu.RLock()
	stored := s.Catalog.Settings.MinClientVersion
	audit := s.Catalog.SettingsAudit[len(s.Catalog.SettingsAudit)-1]
	s.mu.RUnlock()
	if stored != "0.10.20" {
		t.Fatalf("stored threshold = %q", stored)
	}
	if !audit.MinClientVersionChanged || audit.PreviousMinClientVersion != "" || audit.NewMinClientVersion != "0.10.20" {
		t.Fatalf("audit event did not record the threshold change: %+v", audit)
	}

	// Clearing it turns the check off again instead of pinning clients to "0".
	w = transferCall(h, http.MethodPatch, "/api/v1/admin/settings",
		`{"min_client_version":"","revision":`+fmt.Sprint(settingsRevision(t, h, admin))+`}`, admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("clear threshold = %d %s", w.Code, w.Body.String())
	}
	payload, _ = readClientPolicy(t, h)
	if payload.Enforced || payload.MinClientVersion != "" {
		t.Fatalf("policy after clearing = %+v", payload)
	}
}

func TestMinClientVersionNormalization(t *testing.T) {
	valid := map[string]string{
		"0.10.20":  "0.10.20",
		"v0.10.20": "0.10.20",
		"0.10":     "0.10.0",
		"1":        "1.0.0",
		" 0.9.1 ":  "0.9.1",
		"007.01.2": "7.1.2",
		"":         "",
	}
	for raw, want := range valid {
		got, err := normalizeMinClientVersion(raw)
		if err != nil {
			t.Fatalf("normalizeMinClientVersion(%q) failed: %v", raw, err)
		}
		if got != want {
			t.Fatalf("normalizeMinClientVersion(%q) = %q, want %q", raw, got, want)
		}
	}

	invalid := []string{"1.2.3.4", "1.2.x", "..", "1..2", "v", "-1.0.0", "1234567.0.0", "latest"}
	for _, raw := range invalid {
		if got, err := normalizeMinClientVersion(raw); err == nil {
			t.Fatalf("normalizeMinClientVersion(%q) = %q, want an error", raw, got)
		}
	}
}

func TestInvalidMinClientVersionIsRejectedBeforeItIsStored(t *testing.T) {
	s, admin, csrf, h := transferFixture(t)

	revision := settingsRevision(t, h, admin)
	w := transferCall(h, http.MethodPatch, "/api/v1/admin/settings",
		`{"min_client_version":"1.2.x","revision":`+fmt.Sprint(revision)+`}`, admin, csrf, "")
	if w.Code != http.StatusBadRequest {
		t.Fatalf("invalid threshold = %d %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "invalid_min_client_version") {
		t.Fatalf("expected invalid_min_client_version, got %s", w.Body.String())
	}

	s.mu.RLock()
	stored := s.Catalog.Settings.MinClientVersion
	after := s.Catalog.Settings.Revision
	s.mu.RUnlock()
	if stored != "" || after != revision {
		t.Fatalf("a rejected value reached the settings: stored=%q revision=%d (was %d)", stored, after, revision)
	}
}

// TestMinClientVersionSurvivesExportImport keeps the threshold inside the
// "settings are recoverable" promise: an export carries it, and importing a
// document written before the field existed leaves the deployed value alone
// instead of quietly switching the forced update off.
func TestMinClientVersionSurvivesExportImport(t *testing.T) {
	_, admin, csrf, h := transferFixture(t)

	w := transferCall(h, http.MethodPatch, "/api/v1/admin/settings",
		`{"min_client_version":"0.10.20","revision":`+fmt.Sprint(settingsRevision(t, h, admin))+`}`, admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("patch threshold = %d %s", w.Code, w.Body.String())
	}

	doc, raw := exportTransferDocument(t, h, admin)
	if doc.Settings.MinClientVersion == nil || *doc.Settings.MinClientVersion != "0.10.20" {
		t.Fatalf("export lost the threshold: %+v", doc.Settings.MinClientVersion)
	}

	// An older document has no such field: the deployed threshold must survive.
	var legacy map[string]any
	if err := json.Unmarshal(raw, &legacy); err != nil {
		t.Fatal(err)
	}
	delete(legacy["settings"].(map[string]any), "min_client_version")
	body, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	w = transferCall(h, http.MethodPost, "/api/v1/admin/settings/import", string(body), admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("legacy import = %d %s", w.Code, w.Body.String())
	}
	if payload, _ := readClientPolicy(t, h); payload.MinClientVersion != "0.10.20" {
		t.Fatalf("legacy import changed the threshold: %+v", payload)
	}

	// An explicit "" in a document disables the check, which is the only way an
	// operator can turn it off from a restored file.
	legacy["settings"].(map[string]any)["min_client_version"] = ""
	body, err = json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	w = transferCall(h, http.MethodPost, "/api/v1/admin/settings/import", string(body), admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("clearing import = %d %s", w.Code, w.Body.String())
	}
	if payload, _ := readClientPolicy(t, h); payload.Enforced || payload.MinClientVersion != "" {
		t.Fatalf("explicit empty threshold did not disable the check: %+v", payload)
	}
}

// readSuggestionPolicy mirrors the non-blocking half of the client contract.
type suggestionPolicy struct {
	SuggestClientVersion string `json:"suggest_client_version"`
	SuggestLagMajor      int    `json:"suggest_lag_major"`
	SuggestLagMinor      int    `json:"suggest_lag_minor"`
	SuggestLagPatch      int    `json:"suggest_lag_patch"`
}

func readSuggestionPolicy(t *testing.T, h http.Handler) suggestionPolicy {
	t.Helper()
	w := transferCall(h, http.MethodGet, "/api/v1/client-policy", "", nil, "", "")
	if w.Code != http.StatusOK {
		t.Fatalf("client-policy = %d %s", w.Code, w.Body.String())
	}
	var payload suggestionPolicy
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode client-policy: %v", err)
	}
	return payload
}

func TestSuggestionPolicyIsOffUntilDeclared(t *testing.T) {
	_, _, _, h := transferFixture(t)

	got := readSuggestionPolicy(t, h)
	if got.SuggestClientVersion != "" || got.SuggestLagMajor != 0 || got.SuggestLagMinor != 0 || got.SuggestLagPatch != 0 {
		t.Fatalf("a fresh deployment should suggest nothing, got %+v", got)
	}
}

func TestSuggestionPolicyRoundTrip(t *testing.T) {
	_, admin, csrf, h := transferFixture(t)

	body := `{"suggest_lag_major":1,"suggest_lag_minor":1,"suggest_lag_patch":10,"revision":` +
		fmt.Sprint(settingsRevision(t, h, admin)) + `}`
	w := transferCall(h, http.MethodPatch, "/api/v1/admin/settings", body, admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("patch suggestion policy = %d %s", w.Code, w.Body.String())
	}
	got := readSuggestionPolicy(t, h)
	if got.SuggestLagMajor != 1 || got.SuggestLagMinor != 1 || got.SuggestLagPatch != 10 {
		t.Fatalf("lag rule did not reach the public policy: %+v", got)
	}
	// The lag rule never blocks: the forced-update threshold is still unset.
	if payload, _ := readClientPolicy(t, h); payload.Enforced {
		t.Fatalf("a lag rule must not enforce anything: %+v", payload)
	}

	// An explicit version is stored canonicalized and wins over the lag rule on
	// the client; the server only has to report both faithfully.
	w = transferCall(h, http.MethodPatch, "/api/v1/admin/settings",
		`{"suggest_client_version":"v0.12","revision":`+fmt.Sprint(settingsRevision(t, h, admin))+`}`, admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("patch suggestion version = %d %s", w.Code, w.Body.String())
	}
	got = readSuggestionPolicy(t, h)
	if got.SuggestClientVersion != "0.12.0" {
		t.Fatalf("suggestion version = %q, want 0.12.0", got.SuggestClientVersion)
	}
	if got.SuggestLagMajor != 1 || got.SuggestLagPatch != 10 {
		t.Fatalf("switching mode must not lose the stored lag numbers: %+v", got)
	}
}

func TestSuggestionPolicyValidation(t *testing.T) {
	s, admin, csrf, h := transferFixture(t)

	rejected := []struct {
		body string
		code string
	}{
		{`{"suggest_lag_major":-1}`, "invalid_suggest_lag"},
		{`{"suggest_lag_patch":1000}`, "invalid_suggest_lag"},
		{`{"suggest_client_version":"1.2.x"}`, "invalid_suggest_client_version"},
	}
	for _, item := range rejected {
		body := strings.TrimSuffix(item.body, "}") + `,"revision":` + fmt.Sprint(settingsRevision(t, h, admin)) + `}`
		w := transferCall(h, http.MethodPatch, "/api/v1/admin/settings", body, admin, csrf, "")
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d %s, want 400", item.body, w.Code, w.Body.String())
		}
		if !strings.Contains(w.Body.String(), item.code) {
			t.Fatalf("%s: expected %s, got %s", item.body, item.code, w.Body.String())
		}
	}

	s.mu.RLock()
	settings := s.Catalog.Settings
	s.mu.RUnlock()
	if settings.SuggestClientVersion != "" || settings.SuggestLagMajor != 0 || settings.SuggestLagPatch != 0 {
		t.Fatalf("a rejected suggestion policy reached the settings: %+v", settings)
	}
}

func TestSuggestionPolicySurvivesExportImport(t *testing.T) {
	_, admin, csrf, h := transferFixture(t)

	w := transferCall(h, http.MethodPatch, "/api/v1/admin/settings",
		`{"suggest_lag_major":2,"suggest_lag_minor":0,"suggest_lag_patch":7,"suggest_client_version":"0.11.0","revision":`+
			fmt.Sprint(settingsRevision(t, h, admin))+`}`, admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("patch suggestion policy = %d %s", w.Code, w.Body.String())
	}

	doc, raw := exportTransferDocument(t, h, admin)
	settings := doc.Settings
	if settings.SuggestClientVersion == nil || *settings.SuggestClientVersion != "0.11.0" ||
		settings.SuggestLagMajor == nil || *settings.SuggestLagMajor != 2 ||
		settings.SuggestLagMinor == nil || *settings.SuggestLagMinor != 0 ||
		settings.SuggestLagPatch == nil || *settings.SuggestLagPatch != 7 {
		t.Fatalf("export lost part of the suggestion policy: %+v", settings)
	}

	// An older document has none of these fields: the deployed policy must survive.
	var legacy map[string]any
	if err := json.Unmarshal(raw, &legacy); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"suggest_client_version", "suggest_lag_major", "suggest_lag_minor", "suggest_lag_patch"} {
		delete(legacy["settings"].(map[string]any), key)
	}
	body, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	w = transferCall(h, http.MethodPost, "/api/v1/admin/settings/import", string(body), admin, csrf, "")
	if w.Code != http.StatusOK {
		t.Fatalf("legacy import = %d %s", w.Code, w.Body.String())
	}
	if got := readSuggestionPolicy(t, h); got.SuggestClientVersion != "0.11.0" || got.SuggestLagPatch != 7 {
		t.Fatalf("legacy import changed the deployed suggestion policy: %+v", got)
	}
}
