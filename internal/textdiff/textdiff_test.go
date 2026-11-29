package textdiff

import (
	"strings"
	"testing"
)

// render turns the hunks back into the unified text git offers, so a test can
// assert on the whole picture instead of counting structs.
func render(hunks []Hunk) string {
	var b strings.Builder
	for _, hunk := range hunks {
		b.WriteString(hunk.Header)
		b.WriteByte('\n')
		for _, row := range hunk.Rows {
			switch row.Kind {
			case "added":
				b.WriteByte('+')
			case "removed":
				b.WriteByte('-')
			default:
				b.WriteByte(' ')
			}
			b.WriteString(row.Text)
			b.WriteByte('\n')
		}
	}
	return b.String()
}

func TestUnifiedReportsOneModifiedLineWithContext(t *testing.T) {
	before := SplitLines([]byte("a\nb\nc\nd\ne\n"))
	after := SplitLines([]byte("a\nb\nC\nd\ne\n"))
	hunks, added, removed, wholeFile, truncated := Unified(before, after, 1, 0)
	if wholeFile || truncated {
		t.Fatalf("small edit reported wholeFile=%v truncated=%v", wholeFile, truncated)
	}
	if added != 1 || removed != 1 {
		t.Fatalf("added/removed = %d/%d", added, removed)
	}
	want := "@@ -2,3 +2,3 @@\n b\n-c\n+C\n d\n"
	if got := render(hunks); got != want {
		t.Fatalf("hunks:\n%q\nwant:\n%q", got, want)
	}
	if row := hunks[0].Rows[1]; row.OldLine != 3 || row.NewLine != 0 {
		t.Fatalf("removed row gutters = %+v", row)
	}
	if row := hunks[0].Rows[2]; row.OldLine != 0 || row.NewLine != 3 {
		t.Fatalf("added row gutters = %+v", row)
	}
}

// An identical file produces no hunk at all: the page must not render an empty
// diff body that could be mistaken for "nothing to read".
func TestUnifiedEqualFilesProduceNoHunks(t *testing.T) {
	lines := SplitLines([]byte("init python:\n    pass\n"))
	hunks, added, removed, wholeFile, truncated := Unified(lines, lines, 3, 0)
	if hunks != nil || added != 0 || removed != 0 || wholeFile || truncated {
		t.Fatalf("equal files: hunks=%v added=%d removed=%d whole=%v truncated=%v", hunks, added, removed, wholeFile, truncated)
	}
}

// A new file is all added lines and its header points at the line before it,
// exactly like `git diff --no-index /dev/null new.rpy`.
func TestUnifiedNewFileIsAllAdded(t *testing.T) {
	hunks, added, removed, _, _ := Unified(nil, SplitLines([]byte("one\ntwo\n")), 3, 0)
	if added != 2 || removed != 0 {
		t.Fatalf("added/removed = %d/%d", added, removed)
	}
	if got, want := render(hunks), "@@ -0,0 +1,2 @@\n+one\n+two\n"; got != want {
		t.Fatalf("new file diff:\n%q\nwant:\n%q", got, want)
	}
}

// Windows-built releases store CRLF. Treating the trailing \r as content would
// report every single line as changed, which is the loudest possible false
// positive on a review screen.
func TestSplitLinesIgnoresCarriageReturns(t *testing.T) {
	lines := SplitLines([]byte("a\r\nb\r\nc"))
	if len(lines) != 3 || lines[0] != "a" || lines[2] != "c" {
		t.Fatalf("lines = %q", lines)
	}
	if got := SplitLines([]byte("")); got != nil {
		t.Fatalf("empty file produced %q", got)
	}
}

// Two edits far apart become two hunks, and edits close together share one.
func TestUnifiedSplitsDistantEditsIntoSeparateHunks(t *testing.T) {
	var before, after []string
	for i := 1; i <= 20; i++ {
		line := strings.Repeat("x", i)
		before = append(before, line)
		after = append(after, line)
	}
	after[1] = "changed-top"
	after[18] = "changed-bottom"
	hunks, _, _, _, _ := Unified(before, after, 1, 0)
	if len(hunks) != 2 {
		t.Fatalf("hunks = %d, want 2:\n%s", len(hunks), render(hunks))
	}
	if !strings.HasPrefix(hunks[0].Header, "@@ -1,") || !strings.HasPrefix(hunks[1].Header, "@@ -18,") {
		t.Fatalf("headers = %q / %q", hunks[0].Header, hunks[1].Header)
	}

	after = append([]string(nil), before...)
	after[9] = "changed-a"
	after[11] = "changed-b"
	hunks, _, _, _, _ = Unified(before, after, 3, 0)
	if len(hunks) != 1 {
		t.Fatalf("two edits inside the context radius should merge, got %d hunks", len(hunks))
	}
}

// The row budget must cut the body without shrinking the summary: a reviewer
// reads "12 added" and scrolls; they must not be told 3.
func TestUnifiedTruncatesRowsButKeepsRealCounts(t *testing.T) {
	var after []string
	for i := 0; i < 50; i++ {
		after = append(after, strings.Repeat("n", i+1))
	}
	hunks, added, removed, _, truncated := Unified(nil, after, 3, 10)
	if !truncated {
		t.Fatal("row budget was not reported")
	}
	if added != 50 || removed != 0 {
		t.Fatalf("added/removed = %d/%d, want the whole comparison", added, removed)
	}
	total := 0
	for _, hunk := range hunks {
		total += len(hunk.Rows)
	}
	if total > 10 {
		t.Fatalf("rendered %d rows past a 10-row budget", total)
	}
}

// Files that differ in nearly every line are reported as a replacement rather
// than fed to an unbounded search: the answer is still true, just coarse.
func TestUnifiedFallsBackToWholeFileForDissimilarFiles(t *testing.T) {
	before := make([]string, 1200)
	after := make([]string, 1200)
	for i := range before {
		before[i] = "old-" + strings.Repeat("a", i%7)
		after[i] = "new-" + strings.Repeat("b", i%5) + "-" + strings.Repeat("c", i%3)
	}
	_, added, removed, wholeFile, _ := Unified(before, after, 3, 0)
	if !wholeFile {
		t.Fatal("dissimilar files were diffed line by line")
	}
	if added != len(after) || removed != len(before) {
		t.Fatalf("added/removed = %d/%d", added, removed)
	}
}