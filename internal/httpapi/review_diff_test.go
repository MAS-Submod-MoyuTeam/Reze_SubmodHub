package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"

	packagezip "github.com/reze/submodhub/internal/package"
)

// fileOf builds one reported file. The hash is the payload's identity here, so
// these fixtures read as "same target, different bytes" rather than as copies.
func fileOf(source, target, class, sha string, size uint64) packagezip.File {
	return packagezip.File{Source: source, Target: target, Class: class, SHA256: sha, Size: size}
}

// reviewDiffFixture returns a store with a published baseline (v1) and a pending
// build (v2) of the same mod, plus its review server.
func reviewDiffFixture(t *testing.T, baselineFiles, pendingFiles []packagezip.File) *Store {
	t.Helper()
	store, err := NewStore(t.TempDir(), Catalog{
		Mods: []Mod{{ID: "m1", Title: "Mod", Category: "submod", Author: Author{ID: "author"}, LatestVersionID: "v1"}},
		Versions: map[string]Version{
			"v1": {ID: "v1", ModID: "m1", Version: "1.0.0", State: "published"},
			"v2": {ID: "v2", ModID: "m1", Version: "1.1.0", State: "ready_for_review", ScanReportID: "scan_v2"},
		},
		Submissions: []Submission{{
			ID: "sub_2", ModID: "m1", VersionID: "v2", AuthorID: "author", State: "ready_for_review", CreatedAt: time.Now(),
		}},
		ScanReports: map[string]packagezip.Report{
			"scan_v1": {Files: baselineFiles},
			"scan_v2": {Files: pendingFiles},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	seedReviewSession(store, adminReviewToken, "admin")
	return store
}

func reviewDetailPayload(t *testing.T, store *Store, submissionID string) map[string]any {
	t.Helper()
	server := newReviewArchiveServer(store)
	defer server.Close()
	res := reviewArchiveGet(t, server, "/api/v1/review/submissions/"+submissionID, adminReviewToken)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("detail status = %d: %s", res.StatusCode, body)
	}
	var payload map[string]any
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return payload
}

func diffOf(t *testing.T, payload map[string]any, key string) map[string]any {
	t.Helper()
	diffs, ok := payload["file_diffs"].(map[string]any)
	if !ok {
		t.Fatalf("file_diffs missing from %v", payload)
	}
	diff, ok := diffs[key].(map[string]any)
	if !ok {
		t.Fatalf("file_diffs[%q] missing from %v", key, diffs)
	}
	return diff
}

func targetList(t *testing.T, diff map[string]any, field string) []string {
	t.Helper()
	raw, ok := diff[field].([]any)
	if !ok {
		t.Fatalf("diff[%q] is %T, want array", field, diff[field])
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		entry, ok := item.(map[string]any)
		if !ok {
			t.Fatalf("diff[%q] entry is %T, want object", field, item)
		}
		target, _ := entry["target"].(string)
		out = append(out, target)
	}
	return out
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// The summary line used to reprint the submitted build's own file count, so a
// build that rewrote one script and dropped another looked the same as one that
// added a translation file. It has to answer "what changed against the previous
// version" instead.
func TestReviewFileDiffReportsAddRemoveAndModify(t *testing.T) {
	store := reviewDiffFixture(t,
		[]packagezip.File{
			fileOf("a.rpy", "game/Submods/mod/a.rpy", "script", "sha-a-old", 10),
			fileOf("b.rpy", "game/Submods/mod/b.rpy", "script", "sha-b", 20),
			fileOf("old.rpy", "game/Submods/mod/old.rpy", "script", "sha-old", 30),
		},
		[]packagezip.File{
			// Same target, different bytes: the reviewer must see a modification, not
			// a new file plus a stale one.
			fileOf("a.rpy", "game/Submods/mod/a.rpy", "script", "sha-a-new", 11),
			// Unchanged files must not clutter the change list.
			fileOf("b.rpy", "game/Submods/mod/b.rpy", "script", "sha-b", 20),
			fileOf("new.rpy", "game/Submods/mod/new.rpy", "script", "sha-new", 40),
		})
	payload := reviewDetailPayload(t, store, "sub_2")
	diff := diffOf(t, payload, "scan_v2")

	if got := targetList(t, diff, "added"); !equalStrings(got, []string{"game/Submods/mod/new.rpy"}) {
		t.Fatalf("added = %v", got)
	}
	if got := targetList(t, diff, "removed"); !equalStrings(got, []string{"game/Submods/mod/old.rpy"}) {
		t.Fatalf("removed = %v", got)
	}
	if got := targetList(t, diff, "modified"); !equalStrings(got, []string{"game/Submods/mod/a.rpy"}) {
		t.Fatalf("modified = %v", got)
	}
	modified := diff["modified"].([]any)[0].(map[string]any)
	if modified["previous_sha256"] != "sha-a-old" {
		t.Fatalf("previous_sha256 = %v, want the baseline hash", modified["previous_sha256"])
	}
	if diff["baseline_version"] != "1.0.0" {
		t.Fatalf("baseline_version = %v", diff["baseline_version"])
	}
	if _, missing := diff["baseline_report_missing"]; missing {
		t.Fatalf("baseline_report_missing set although the baseline report exists")
	}
	baseline, _ := payload["baseline_version"].(map[string]any)
	if baseline["id"] != "v1" {
		t.Fatalf("top-level baseline_version = %v, want v1", payload["baseline_version"])
	}
}

// A first release has nothing to compare against. An empty diff would read as
// "nothing changed", which is a different and wrong statement.
func TestReviewFileDiffFirstReleaseHasNoBaseline(t *testing.T) {
	store, err := NewStore(t.TempDir(), Catalog{
		Mods:     []Mod{{ID: "m1", Title: "Mod", Category: "submod", Author: Author{ID: "author"}}},
		Versions: map[string]Version{"v1": {ID: "v1", ModID: "m1", Version: "1.0.0", State: "ready_for_review", ScanReportID: "scan_v1"}},
		Submissions: []Submission{{
			ID: "sub_1", ModID: "m1", VersionID: "v1", AuthorID: "author", State: "ready_for_review", CreatedAt: time.Now(),
		}},
		ScanReports: map[string]packagezip.Report{
			"scan_v1": {Files: []packagezip.File{fileOf("a.rpy", "game/Submods/mod/a.rpy", "script", "sha-a", 10)}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	seedReviewSession(store, adminReviewToken, "admin")
	payload := reviewDetailPayload(t, store, "sub_1")
	diff := diffOf(t, payload, "scan_v1")
	if _, ok := diff["baseline_version_id"]; ok {
		t.Fatalf("first release reported a baseline: %v", diff["baseline_version_id"])
	}
	if _, ok := payload["baseline_version"]; ok {
		t.Fatalf("first release reported a top-level baseline: %v", payload["baseline_version"])
	}
	if got := targetList(t, diff, "added"); len(got) != 0 {
		t.Fatalf("first release added = %v, want none", got)
	}
}

// A retired spritepack build keeps its submission but loses its report. The page
// must be able to say "unknown", because an empty diff would be a claim that the
// builds are identical.
func TestReviewFileDiffMarksMissingBaselineReport(t *testing.T) {
	store := reviewDiffFixture(t,
		[]packagezip.File{fileOf("a.rpy", "game/Submods/mod/a.rpy", "script", "sha-a", 10)},
		[]packagezip.File{fileOf("a.rpy", "game/Submods/mod/a.rpy", "script", "sha-a2", 11)},
	)
	// Drop the baseline report the way retiring a version does.
	store.mu.Lock()
	delete(store.Catalog.ScanReports, "scan_v1")
	store.mu.Unlock()

	diff := diffOf(t, reviewDetailPayload(t, store, "sub_2"), "scan_v2")
	if diff["baseline_report_missing"] != true {
		t.Fatalf("baseline_report_missing = %v, want true", diff["baseline_report_missing"])
	}
	if got := targetList(t, diff, "modified"); len(got) != 0 {
		t.Fatalf("diff against a missing report invented changes: %v", got)
	}
}

// A per-platform submission is decided build by build, so the comparison has to
// follow the platform the reviewer switched to and use that platform's baseline
// report — never the other platform's.
func TestReviewFileDiffPerPlatformUsesMatchingBaseline(t *testing.T) {
	store, err := NewStore(t.TempDir(), Catalog{
		Mods: []Mod{{ID: "m1", Title: "Mod", Category: "submod", Author: Author{ID: "author"}, LatestVersionID: "v1"}},
		Versions: map[string]Version{
			"v1": {ID: "v1", ModID: "m1", Version: "1.0.0", State: "published", PlatformAssets: []PlatformAssetRule{
				{Platform: "windows", SHA256: "w1", SizeBytes: 1},
				{Platform: "android", SHA256: "a1", SizeBytes: 1},
			}},
			"v2": {ID: "v2", ModID: "m1", Version: "1.1.0", State: "ready_for_review", PlatformAssets: []PlatformAssetRule{
				{Platform: "windows", SHA256: "w2", SizeBytes: 1},
				{Platform: "android", SHA256: "a2", SizeBytes: 1},
			}},
		},
		Submissions: []Submission{{
			ID: "sub_2", ModID: "m1", VersionID: "v2", AuthorID: "author", State: "ready_for_review", CreatedAt: time.Now(),
		}},
		ScanReports: map[string]packagezip.Report{
			"scan_v1-windows": {Files: []packagezip.File{fileOf("shared.rpy", "game/Submods/mod/shared.rpy", "script", "w-shared-1", 10)}},
			"scan_v1-android": {Files: []packagezip.File{fileOf("shared.rpy", "game/Submods/mod/shared.rpy", "script", "a-shared-1", 10)}},
			"scan_v2-windows": {Files: []packagezip.File{
				fileOf("shared.rpy", "game/Submods/mod/shared.rpy", "script", "w-shared-2", 12),
				fileOf("win.rpy", "game/Submods/mod/win.rpy", "script", "w-new", 5),
			}},
			"scan_v2-android": {Files: []packagezip.File{
				fileOf("shared.rpy", "game/Submods/mod/shared.rpy", "script", "a-shared-2", 12),
			}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	seedReviewSession(store, adminReviewToken, "admin")
	payload := reviewDetailPayload(t, store, "sub_2")

	windows := diffOf(t, payload, "scan_v2-windows")
	if windows["platform"] != "windows" {
		t.Fatalf("windows diff platform = %v", windows["platform"])
	}
	if got := targetList(t, windows, "added"); !equalStrings(got, []string{"game/Submods/mod/win.rpy"}) {
		t.Fatalf("windows added = %v — the windows report was not used as the current side", got)
	}
	if got := targetList(t, windows, "modified"); !equalStrings(got, []string{"game/Submods/mod/shared.rpy"}) {
		t.Fatalf("windows modified = %v — the windows baseline was not used", got)
	}

	android := diffOf(t, payload, "scan_v2-android")
	if android["platform"] != "android" {
		t.Fatalf("android diff platform = %v", android["platform"])
	}
	if got := targetList(t, android, "added"); len(got) != 0 {
		t.Fatalf("android added = %v, want none — the windows report leaked in", got)
	}
	if got := targetList(t, android, "modified"); !equalStrings(got, []string{"game/Submods/mod/shared.rpy"}) {
		t.Fatalf("android modified = %v", got)
	}
}

// Repacking the same content under another archive folder is not a change a
// reviewer has to re-read: the game installs by target.
func TestReviewFileDiffIgnoresSourceOnlyRenames(t *testing.T) {
	added, removed, modified := diffScanReports(
		packagezip.Report{Files: []packagezip.File{fileOf("old/dir/a.rpy", "game/Submods/mod/a.rpy", "script", "sha-a", 10)}},
		packagezip.Report{Files: []packagezip.File{fileOf("a.rpy", "game/Submods/mod/a.rpy", "script", "sha-a", 10)}},
	)
	if len(added)+len(removed)+len(modified) != 0 {
		t.Fatalf("rename reported as a change: added=%v removed=%v modified=%v", added, removed, modified)
	}
}

// The baseline is the version users install today. A stale `latest_version_id`
// must not silently compare against something else, so the highest published
// label wins when the pointer does not resolve.
func TestReviewBaselineFallsBackToHighestPublishedLabel(t *testing.T) {
	catalog := Catalog{
		Mods: []Mod{{ID: "m1", LatestVersionID: "missing"}},
		Versions: map[string]Version{
			"v1": {ID: "v1", ModID: "m1", Version: "1.2.0", State: "published"},
			"v2": {ID: "v2", ModID: "m1", Version: "1.10.0", State: "published"},
			"v3": {ID: "v3", ModID: "m1", Version: "1.9.0", State: "ready_for_review"},
			"v4": {ID: "v4", ModID: "m1", Version: "2.0.0", State: "archived"},
			"v9": {ID: "v9", ModID: "m1", Version: "1.10.0", State: "published"},
			// A key that disagrees with the record's own ID is a corrupt catalog
			// entry, not a candidate baseline.
			"ghost": {ID: "v8", ModID: "m1", Version: "9.9.9", State: "published"},
		},
	}
	got := reviewBaselineVersion(catalog, "m1", "v3")
	// 1.10.0 outranks 1.9.0 numerically; the raw string order would pick 1.9.0.
	if got.Version != "1.10.0" {
		t.Fatalf("baseline = %q (%s), want 1.10.0", got.Version, got.ID)
	}
	// Equal labels fall back to the larger ID so the answer cannot flip between
	// requests on map iteration order.
	if got.ID != "v9" {
		t.Fatalf("baseline tie-break = %q, want v9", got.ID)
	}
	// A pointer at the reviewed build itself is not a baseline.
	catalog.Mods[0].LatestVersionID = "v3"
	if got := reviewBaselineVersion(catalog, "m1", "v3"); got.ID != "v9" {
		t.Fatalf("self-baseline = %q, want v9", got.ID)
	}
}

// Unpublishing the latest build re-points the mod at its highest published
// version. That pointer is also the review baseline, so it must order labels
// numerically: a raw string sort ranks "1.4.2.2" above "1.4.10.0".
func TestLatestPublishedVersionIDSortsLabelsNumerically(t *testing.T) {
	catalog := Catalog{Versions: map[string]Version{
		"a": {ID: "a", ModID: "m1", Version: "1.4.2.2", State: "published"},
		"b": {ID: "b", ModID: "m1", Version: "1.4.10.0", State: "published"},
		"c": {ID: "c", ModID: "m1", Version: "1.5.0", State: "unpublished"},
	}}
	if got := latestPublishedVersionID(catalog, "m1"); got != "b" {
		t.Fatalf("latest published = %q, want b (1.4.10.0)", got)
	}
	catalog.Versions["d"] = Version{ID: "d", ModID: "m1", Version: "2.0.0", State: "archived"}
	if got := latestPublishedVersionID(catalog, "m1"); got != "b" {
		t.Fatalf("latest published = %q, want b — an archived version is not installable", got)
	}
	if got := latestPublishedVersionID(catalog, "other"); got != "" {
		t.Fatalf("latest published of an unknown mod = %q, want empty", got)
	}
}
