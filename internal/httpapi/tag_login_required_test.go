package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// restrictedCatalog is one normal group plus one login-required group that owns a
// child tag. The child is where the inheritance rule shows up: a mod tagged only
// with the child must be treated exactly like a mod tagged with the parent.
func restrictedCatalog() []TagGroup {
	return []TagGroup{
		{Name: "工具", DisplayName: LocalizedText{"zh": "工具"}},
		{Name: "限制", LoginRequired: true, Children: []TagChild{{Name: "限制子项"}}},
	}
}

func seedRestrictedMods(t *testing.T, store *Store) {
	t.Helper()
	store.Catalog.Mods = []Mod{
		{ID: "mod_open", Title: "Open", Category: "submod", Tags: []string{"工具"}, LatestVersionID: "v_open"},
		{ID: "mod_child", Title: "Child only", Category: "submod", Tags: []string{"限制", "限制子项"}, LatestVersionID: "v_child"},
		{ID: "mod_parent", Title: "Parent only", Category: "submod", Tags: []string{"限制"}, LatestVersionID: "v_parent"},
	}
	store.Catalog.Versions = map[string]Version{
		"v_open":   {ID: "v_open", ModID: "mod_open", State: "published"},
		"v_child":  {ID: "v_child", ModID: "mod_child", State: "published"},
		"v_parent": {ID: "v_parent", ModID: "mod_parent", State: "published"},
	}
}

func readPublicGroups(t *testing.T, url string, cookie *http.Cookie) []publicTagWire {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url+"/api/v1/tags", nil)
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var payload struct {
		Groups []publicTagWire `json:"groups"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return payload.Groups
}

func readCatalogIDs(t *testing.T, url string, cookie *http.Cookie) []string {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url+"/api/v1/mods", nil)
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var page struct {
		Items []Mod `json:"items"`
	}
	if err := json.NewDecoder(res.Body).Decode(&page); err != nil {
		t.Fatal(err)
	}
	ids := make([]string, 0, len(page.Items))
	for _, item := range page.Items {
		ids = append(ids, item.ID)
	}
	return ids
}

// The tag catalog has two viewers now: an anonymous reader never learns that a
// login-required tag exists, while a logged-in reader gets the tag back with the
// flag that lets the UI default it to "excluded".
func TestPublicTagCatalogHidesLoginRequiredFromAnonymous(t *testing.T) {
	store, _, _, userCookie, _ := createTestStoreWithAdmin(t)
	store.Catalog.Settings.TagCatalog = restrictedCatalog()
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	anonymous := readPublicGroups(t, server.URL, nil)
	if len(anonymous) != 1 || anonymous[0].Name != "工具" {
		t.Fatalf("anonymous catalog = %+v, want only the unrestricted group", anonymous)
	}

	loggedIn := readPublicGroups(t, server.URL, userCookie)
	if len(loggedIn) != 2 {
		t.Fatalf("logged-in catalog = %+v, want both groups", loggedIn)
	}
	restricted := loggedIn[1]
	if restricted.Name != "限制" || !restricted.LoginRequired {
		t.Fatalf("restricted group lost its flag: %+v", restricted)
	}
	if len(restricted.Children) != 1 || restricted.Children[0].Name != "限制子项" {
		t.Fatalf("restricted children = %+v", restricted.Children)
	}
}

// A mod carrying the tag (or any child of it) is invisible to anonymous readers
// but still listed for logged-in ones, who hide it by default in the UI instead.
// Detail stays reachable by id: the client can only ever arrive there through a
// shared link.
func TestCatalogListHidesLoginRequiredModsFromAnonymous(t *testing.T) {
	store, _, _, userCookie, _ := createTestStoreWithAdmin(t)
	store.Catalog.Settings.TagCatalog = restrictedCatalog()
	seedRestrictedMods(t, store)
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	anonymous := readCatalogIDs(t, server.URL, nil)
	if len(anonymous) != 1 || anonymous[0] != "mod_open" {
		t.Fatalf("anonymous catalog = %v, want only mod_open", anonymous)
	}
	if got := readCatalogIDs(t, server.URL, userCookie); len(got) != 3 {
		t.Fatalf("logged-in catalog = %v, want all three mods", got)
	}

	// Detail by id is the link path: it must answer for a restricted mod even
	// without a session, otherwise "open in client" and shared links break.
	for _, id := range []string{"mod_child", "mod_parent"} {
		res, err := http.Get(server.URL + "/api/v1/mods/" + id)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Fatalf("%s detail status = %d, want 200", id, res.StatusCode)
		}
	}
}

// A camelCase payload is the failure mode that produced the misleading
// "revision required": the admin page echoed `loginRequired` back to a decoder
// that only knows `login_required`. The error must name the real cause, while a
// genuinely missing revision keeps its own message.
func TestAdminSettingsDecodeErrorNamesItself(t *testing.T) {
	store, adminCookie, adminCSRF, _, _ := createTestStoreWithAdmin(t)
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	res, decoded := patchAdminSettingsJSON(t, server.URL, adminCookie, adminCSRF,
		`{"tag_catalog":[{"name":"工具","loginRequired":true}],"revision":0}`)
	if res.StatusCode != 400 || decoded["code"] != "invalid_settings_payload" {
		t.Fatalf("unknown field: %d %v, want 400 invalid_settings_payload", res.StatusCode, decoded)
	}

	res, decoded = patchAdminSettingsJSON(t, server.URL, adminCookie, adminCSRF, `{"tag_catalog":[{"name":"工具"}]}`)
	if res.StatusCode != 400 || decoded["code"] != "validation_failed" || decoded["message"] != "revision required" {
		t.Fatalf("missing revision: %d %v", res.StatusCode, decoded)
	}
}

// The flag round-trips through the settings document: an admin save keeps it,
// and a reload of the stored snapshot still hides the tag from anonymous readers.
func TestTagLoginRequiredPersistsAndRoundTrips(t *testing.T) {
	store, adminCookie, adminCSRF, _, _ := createTestStoreWithAdmin(t)
	server := httptest.NewServer(NewStoreHandler(store))
	defer server.Close()

	res, decoded := patchAdminSettingsJSON(t, server.URL, adminCookie, adminCSRF,
		`{"tag_catalog":[{"name":"工具"},{"name":"限制","login_required":true,"children":[{"name":"限制子项"}]}],"revision":0}`)
	if res.StatusCode != 200 {
		t.Fatalf("save tag catalog = %d %+v", res.StatusCode, decoded)
	}
	store.mu.RLock()
	saved := store.Catalog.Settings.TagCatalog
	store.mu.RUnlock()
	if len(saved) != 2 || !saved[1].LoginRequired {
		t.Fatalf("stored catalog lost the flag: %+v", saved)
	}

	reopened, err := NewStore(store.DataDir, Catalog{})
	if err != nil {
		t.Fatal(err)
	}
	reopened.mu.RLock()
	persisted := reopened.effectiveTagCatalogLocked()
	reopened.mu.RUnlock()
	if len(persisted) != 2 || !persisted[1].LoginRequired {
		t.Fatalf("reloaded catalog lost the flag: %+v", persisted)
	}

	// Editing only the flag still counts as a catalog change (audit + revision),
	// otherwise an admin could turn a hidden tag visible without any record.
	res, decoded = patchAdminSettingsJSON(t, server.URL, adminCookie, adminCSRF,
		`{"tag_catalog":[{"name":"工具"},{"name":"限制"}],"revision":1}`)
	if res.StatusCode != 200 {
		t.Fatalf("save without the flag = %d %+v", res.StatusCode, decoded)
	}
	store.mu.RLock()
	cleared := store.Catalog.Settings.TagCatalog
	audit := store.Catalog.SettingsAudit
	store.mu.RUnlock()
	if len(cleared) != 2 || cleared[1].LoginRequired {
		t.Fatalf("flag was not cleared: %+v", cleared)
	}
	if len(audit) == 0 || !audit[len(audit)-1].TagsChanged {
		t.Fatalf("flag-only edit was not recorded as a tag change: %+v", audit)
	}
}
