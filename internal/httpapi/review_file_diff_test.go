package httpapi

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	packagezip "github.com/reze/submodhub/internal/package"
)

// contentDiffFixture builds a mod with a published baseline (v1) and a pending
// build (v2), each with a real archive on disk: a content diff has to read the
// bytes, not only the reports.
//
// `files` names the install targets of each build and the text inside them; a
// target that appears on only one side is a file that build added or dropped.
func contentDiffFixture(t *testing.T, baseline, pending map[string]string) *Store {
	t.Helper()
	dir := t.TempDir()
	baselineArchive := multiEntryZip(t, baseline)
	pendingArchive := multiEntryZip(t, pending)
	baselinePath := writeReviewArchive(t, dir, "v1.zip", baselineArchive)
	pendingPath := writeReviewArchive(t, dir, "v2.zip", pendingArchive)

	store, err := NewStore(dir, Catalog{
		Mods: []Mod{{ID: "m1", Title: "Mod", Category: "submod", Author: Author{ID: "author"}, LatestVersionID: "v1"}},
		Versions: map[string]Version{
			"v1": {ID: "v1", ModID: "m1", Version: "1.0.0", State: "published",
				ArchivePath: baselinePath, SizeBytes: int64(len(baselineArchive)), SHA256: sha256Hex(baselineArchive)},
			"v2": {ID: "v2", ModID: "m1", Version: "1.1.0", State: "ready_for_review", ScanReportID: "scan_v2",
				ArchivePath: pendingPath, SizeBytes: int64(len(pendingArchive)), SHA256: sha256Hex(pendingArchive)},
		},
		Submissions: []Submission{{
			ID: "sub_2", ModID: "m1", VersionID: "v2", AuthorID: "author", State: "ready_for_review", CreatedAt: time.Now(),
		}},
		ScanReports: map[string]packagezip.Report{
			"scan_v1": {Files: reportFilesOf(baseline)},
			"scan_v2": {Files: reportFilesOf(pending)},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	seedReviewSession(store, adminReviewToken, "admin")
	return store
}

func reportFilesOf(entries map[string]string) []packagezip.File {
	files := make([]packagezip.File, 0, len(entries))
	for target, body := range entries {
		files = append(files, packagezip.File{
			Source: target, Target: target, Class: "script",
			Size: uint64(len(body)), SHA256: sha256Hex([]byte(body)),
		})
	}
	return files
}

// multiEntryZip writes each target as its own archive entry.
func multiEntryZip(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for name, body := range entries {
		f, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// entryZip builds a one-entry archive; the entry name is written verbatim so a
// test can reproduce the Windows backslash spelling a real release uses.
func entryZip(t *testing.T, name, body string) []byte {
	t.Helper()
	return multiEntryZip(t, map[string]string{name: body})
}

func fileDiffOf(t *testing.T, server *httptest.Server, submissionID, target string) map[string]any {
	t.Helper()
	res := reviewArchiveGet(t, server, "/api/v1/review/submissions/"+submissionID+"/file-diff?target="+target, adminReviewToken)
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("file-diff status = %d: %s", res.StatusCode, body)
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatal(err)
	}
	return payload
}

// hunkText flattens the hunks back into the unified spelling the page renders,
// so the assertion reads like the diff a reviewer sees.
func hunkText(t *testing.T, payload map[string]any) string {
	t.Helper()
	hunks, ok := payload["hunks"].([]any)
	if !ok {
		t.Fatalf("hunks is %T", payload["hunks"])
	}
	out := ""
	for _, raw := range hunks {
		hunk := raw.(map[string]any)
		out += hunk["header"].(string) + "\n"
		for _, rowRaw := range hunk["rows"].([]any) {
			row := rowRaw.(map[string]any)
			switch row["kind"] {
			case "added":
				out += "+"
			case "removed":
				out += "-"
			default:
				out += " "
			}
			out += row["text"].(string) + "\n"
		}
	}
	return out
}

// The change list already says "a.rpy was modified"; this route has to say what
// the lines became, otherwise a rewrite that starts reading a credential reads
// exactly like a typo fix.
func TestReviewFileDiffShowsChangedLines(t *testing.T) {
	const target = "game/Submods/mod/a.rpy"
	store := contentDiffFixture(t,
		map[string]string{target: "init python:\n    note = \"old\"\n    pass\n    pass\n    pass\n    pass\n"},
		map[string]string{target: "init python:\n    note = \"new\"\n    pass\n    pass\n    pass\n    pass\n"},
	)
	server := newReviewArchiveServer(store)
	defer server.Close()

	payload := fileDiffOf(t, server, "sub_2", target)
	if payload["status"] != "text" {
		t.Fatalf("status = %v", payload["status"])
	}
	if payload["change"] != "modified" {
		t.Fatalf("change = %v", payload["change"])
	}
	if payload["added"] != float64(1) || payload["removed"] != float64(1) {
		t.Fatalf("added/removed = %v/%v", payload["added"], payload["removed"])
	}
	// Three context lines on each side, the git default: the hunk starts at the
	// top because the edit sits on line 2.
	want := "@@ -1,5 +1,5 @@\n init python:\n-    note = \"old\"\n+    note = \"new\"\n     pass\n     pass\n     pass\n"
	if got := hunkText(t, payload); got != want {
		t.Fatalf("diff:\n%q\nwant:\n%q", got, want)
	}
}

// A dropped script is the change a reviewer most needs to read: removing a guard
// the game relies on leaves an empty change list entry otherwise.
func TestReviewFileDiffReadsADroppedFile(t *testing.T) {
	const dropped = "game/Submods/mod/old.rpy"
	store := contentDiffFixture(t,
		map[string]string{dropped: "init python:\n    guard = True\n"},
		map[string]string{"game/Submods/mod/kept.rpy": "init python:\n    pass\n"},
	)
	server := newReviewArchiveServer(store)
	defer server.Close()

	payload := fileDiffOf(t, server, "sub_2", dropped)
	if payload["change"] != "removed" {
		t.Fatalf("change = %v, want removed", payload["change"])
	}
	if payload["status"] != "text" {
		t.Fatalf("status = %v", payload["status"])
	}
	if payload["removed"] != float64(2) || payload["added"] != float64(0) {
		t.Fatalf("added/removed = %v/%v", payload["added"], payload["removed"])
	}
	want := "@@ -1,2 +0,0 @@\n-init python:\n-    guard = True\n"
	if got := hunkText(t, payload); got != want {
		t.Fatalf("dropped file diff:\n%q\nwant:\n%q", got, want)
	}
}

// The archive's original entry spelling (Windows backslashes) is what the report
// recorded, and that is the name the entry must be found under.
func TestReviewFileDiffReadsWindowsSpelledEntries(t *testing.T) {
	const target = "game/Submods/mod/a.rpy"
	dir := t.TempDir()
	baselineArchive := entryZip(t, `game\Submods\mod\a.rpy`, "a\n")
	pendingArchive := entryZip(t, `game\Submods\mod\a.rpy`, "b\n")
	baselinePath := writeReviewArchive(t, dir, "v1.zip", baselineArchive)
	pendingPath := writeReviewArchive(t, dir, "v2.zip", pendingArchive)
	store, err := NewStore(dir, Catalog{
		Mods: []Mod{{ID: "m1", Title: "Mod", Category: "submod", Author: Author{ID: "author"}, LatestVersionID: "v1"}},
		Versions: map[string]Version{
			"v1": {ID: "v1", ModID: "m1", Version: "1.0.0", State: "published", ArchivePath: baselinePath},
			"v2": {ID: "v2", ModID: "m1", Version: "1.1.0", State: "ready_for_review", ScanReportID: "scan_v2", ArchivePath: pendingPath},
		},
		Submissions: []Submission{{
			ID: "sub_2", ModID: "m1", VersionID: "v2", AuthorID: "author", State: "ready_for_review", CreatedAt: time.Now(),
		}},
		ScanReports: map[string]packagezip.Report{
			"scan_v1": {Files: []packagezip.File{{Source: `game\Submods\mod\a.rpy`, Target: target, Class: "script", Size: 2, SHA256: sha256Hex([]byte("a\n"))}}},
			"scan_v2": {Files: []packagezip.File{{Source: `game\Submods\mod\a.rpy`, Target: target, Class: "script", Size: 2, SHA256: sha256Hex([]byte("b\n"))}}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	seedReviewSession(store, adminReviewToken, "admin")
	server := newReviewArchiveServer(store)
	defer server.Close()

	payload := fileDiffOf(t, server, "sub_2", target)
	if payload["status"] != "text" {
		t.Fatalf("status = %v — the backslash-spelled entry was not found", payload["status"])
	}
	if got, want := hunkText(t, payload), "@@ -1,1 +1,1 @@\n-a\n+b\n"; got != want {
		t.Fatalf("diff:\n%q\nwant:\n%q", got, want)
	}
}

// A file with no readable lines has no line diff. Claiming "0 changed lines"
// would read as "the bytes are the same", which is the opposite of the truth.
func TestReviewFileDiffRefusesToInventALineDiffForBinaryOrMissingBytes(t *testing.T) {
	const target = "game/Submods/mod/a.rpy"
	store := contentDiffFixture(t, map[string]string{target: "a\nb\n"}, map[string]string{target: "a\nc\n"})
	// Binary classes never reach the archive reader.
	store.mu.Lock()
	report := store.Catalog.ScanReports["scan_v2"]
	report.Files[0].Class = "binary"
	store.Catalog.ScanReports["scan_v2"] = report
	store.mu.Unlock()
	server := newReviewArchiveServer(store)
	defer server.Close()

	if payload := fileDiffOf(t, server, "sub_2", target); payload["status"] != "binary" {
		t.Fatalf("binary class status = %v", payload["status"])
	}

	// Losing the baseline archive makes the change unknowable, not empty.
	store.mu.Lock()
	report.Files[0].Class = "script"
	store.Catalog.ScanReports["scan_v2"] = report
	baselineVersion := store.Catalog.Versions["v1"]
	baselineVersion.ArchivePath = baselineVersion.ArchivePath + ".gone"
	store.Catalog.Versions["v1"] = baselineVersion
	store.mu.Unlock()
	payload := fileDiffOf(t, server, "sub_2", target)
	if payload["status"] != "unavailable" {
		t.Fatalf("missing baseline bytes status = %v", payload["status"])
	}
	if hunks := payload["hunks"].([]any); len(hunks) != 0 {
		t.Fatalf("a missing baseline still produced hunks: %v", hunks)
	}
}

// An unchanged file has nothing to show, and that is a different answer from
// "the bytes are gone" — the page must state the first and never the second.
func TestReviewFileDiffLeavesUnchangedFileWithoutHunks(t *testing.T) {
	const target = "game/Submods/mod/a.rpy"
	store := contentDiffFixture(t, map[string]string{target: "a\nb\n"}, map[string]string{target: "a\nb\n"})
	server := newReviewArchiveServer(store)
	defer server.Close()
	payload := fileDiffOf(t, server, "sub_2", target)
	if payload["status"] != "identical" {
		t.Fatalf("unchanged file status = %v", payload["status"])
	}
	if hunks := payload["hunks"].([]any); len(hunks) != 0 {
		t.Fatalf("an unchanged file produced hunks: %v", hunks)
	}
}

// A line-ending rewrite changes the bytes and the hash without changing a single
// line. Reporting it as a diff would show an empty body under a "+0 / -0" count.
func TestReviewFileDiffTreatsLineEndingRewriteAsIdenticalLines(t *testing.T) {
	const target = "game/Submods/mod/a.rpy"
	store := contentDiffFixture(t, map[string]string{target: "a\nb\n"}, map[string]string{target: "a\r\nb\r\n"})
	server := newReviewArchiveServer(store)
	defer server.Close()
	payload := fileDiffOf(t, server, "sub_2", target)
	if payload["status"] != "identical" {
		t.Fatalf("CRLF-only rewrite status = %v", payload["status"])
	}
}

// Only the submission's own targets can be asked for: the route reads stored
// archives, so an arbitrary path must never turn into a file browser.
func TestReviewFileDiffRejectsUnknownTargetAndMissingAdmin(t *testing.T) {
	const target = "game/Submods/mod/a.rpy"
	store := contentDiffFixture(t, map[string]string{target: "a\nb\n"}, map[string]string{target: "a\nc\n"})
	seedReviewSession(store, repeatToken('b'), "user")
	server := newReviewArchiveServer(store)
	defer server.Close()

	res := reviewArchiveGet(t, server, "/api/v1/review/submissions/sub_2/file-diff?target=game/Submods/mod/other.rpy", adminReviewToken)
	res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown target status = %d, want 404", res.StatusCode)
	}

	res = reviewArchiveGet(t, server, "/api/v1/review/submissions/sub_2/file-diff?target="+target, repeatToken('b'))
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin status = %d, want 403", res.StatusCode)
	}

	res = reviewArchiveGet(t, server, "/api/v1/review/submissions/sub_2/file-diff", adminReviewToken)
	res.Body.Close()
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("platform-less target status = %d, want 400", res.StatusCode)
	}
}

func repeatToken(fill byte) string {
	out := make([]byte, 64)
	for i := range out {
		out[i] = fill
	}
	return string(out)
}
