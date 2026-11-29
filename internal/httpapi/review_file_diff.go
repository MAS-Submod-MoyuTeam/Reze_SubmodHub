package httpapi

import (
	"archive/zip"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"unicode/utf8"

	packagezip "github.com/reze/submodhub/internal/package"
	"github.com/reze/submodhub/internal/textdiff"
)

// The change list answers "which files moved". A reviewer deciding on a script
// rewrite also has to read the lines, otherwise a build that quietly starts
// reading a credential reads exactly like one that fixed a typo.
//
// This route is that second half: it opens the two archives the reports
// describe, finds the same install target on both sides, and returns a unified
// diff. Everything the page cannot honestly diff — a binary, a file whose bytes
// this server no longer stores, a file too large to be worth reading inline —
// comes back as an explicit status instead of an empty hunk list.

const (
	// maxDiffContentBytes caps one side of a comparison. Beyond it the response
	// says `too_large`; a reviewer reads large packages by downloading them.
	maxDiffContentBytes = 1 << 20
	// diffContextLines mirrors git's default: enough surrounding lines to see
	// what the change sits inside, not the whole file.
	diffContextLines = 3
	// diffMaxRows caps the rows one response may carry. A large diff is exactly
	// what the page folds, so the server reports how much it left out instead of
	// pushing thousands of rows into a review screen.
	diffMaxRows = 400
)

// errEntryTooLarge means the ZIP entry exists but is past the inline budget.
var errEntryTooLarge = errors.New("archive entry is too large to compare inline")

// reviewFileContentDiff is one file's before/after comparison.
//
// `status` is the honest description of what the page may render:
//   - `text`: hunks carry the lines;
//   - `identical`: both sides hold the same bytes, so there is nothing to show;
//   - `binary`: native code, media or compiled bytecode, so there are no
//     readable lines — the size and hash change is the whole story;
//   - `too_large`: the entry exceeds maxDiffContentBytes;
//   - `unavailable`: the archive of one side is gone or the baseline report was
//     retired, which is not the same as "no change".
//
// `change` says which side of the comparison owns the file: `added` (only the
// new build has it), `removed` (only the previous build had it) or `modified`.
type reviewFileContentDiff struct {
	Target    string          `json:"target"`
	Class     string          `json:"class"`
	Change    string          `json:"change"`
	Status    string          `json:"status"`
	Added     int             `json:"added"`
	Removed   int             `json:"removed"`
	Truncated bool            `json:"truncated,omitempty"`
	WholeFile bool            `json:"whole_file,omitempty"`
	Hunks     []textdiff.Hunk `json:"hunks"`
}

// reviewSubmissionFileDiff serves one file's content diff inside a submission.
func (s *Store) reviewSubmissionFileDiff(w http.ResponseWriter, r *http.Request, submissionID string) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method is not supported")
		return
	}
	target := strings.TrimSpace(r.URL.Query().Get("target"))
	if target == "" {
		writeError(w, 400, "validation_failed", "target is required")
		return
	}

	s.mu.RLock()
	var sub Submission
	found := false
	for _, candidate := range s.Catalog.Submissions {
		if candidate.ID == submissionID {
			sub, found = candidate, true
			break
		}
	}
	if !found {
		s.mu.RUnlock()
		writeError(w, http.StatusNotFound, "not_found", "submission was not found")
		return
	}
	version, _ := sub.reviewVersion(s.Catalog.Versions[sub.VersionID], s.Catalog.ScanReports)
	rawPlatform := strings.TrimSpace(r.URL.Query().Get("platform"))
	platform := normalizePlatform(rawPlatform)
	if rawPlatform != "" && platform == "" {
		s.mu.RUnlock()
		writeError(w, 404, "platform_not_found", "unknown platform")
		return
	}
	if len(version.PlatformAssets) > 0 && platform == "" {
		// The page shows the summary platform until the reviewer switches, so an
		// omitted platform means that build, not "any build".
		platform = version.platformFiles()[0].Platform
	}

	currentReport, currentOK := s.reviewReportFor(version, platform, sub)
	baseline := reviewBaselineVersion(s.Catalog, sub.ModID, version.ID)
	baselineReport, baselineOK := baselineScanReport(s.Catalog, baseline, platform)
	currentPath := versionArchivePath(version, platform)
	baselinePath := versionArchivePath(baseline, platform)
	hasBaseline := baseline.ID != "" && baseline.ID != version.ID
	s.mu.RUnlock()

	if !currentOK {
		writeError(w, http.StatusNotFound, "not_found", "this submission has no scan report for the requested platform")
		return
	}
	currentFile, inCurrent := reportFileByTarget(currentReport, target)
	baselineFile, inBaseline := reportFileByTarget(baselineReport, target)
	if !hasBaseline || !baselineOK {
		inBaseline = false
	}
	if !inCurrent && !inBaseline {
		// Neither build installs this target: the request named a path that is not
		// part of the comparison, not a file that disappeared.
		writeError(w, http.StatusNotFound, "not_found", "this target is neither in the submission nor in its baseline")
		return
	}

	detail := reviewFileContentDiff{
		Target: target,
		Class:  currentFile.Class,
		Change: "modified",
		Hunks:  []textdiff.Hunk{},
	}
	switch {
	case !inCurrent:
		// Only the old build had it: a dropped script is exactly the change a
		// reviewer needs to read, because it can remove a guard the game relies on.
		detail.Change = "removed"
		detail.Class = baselineFile.Class
		detail.Status = diffContentStatus(baselineFile.Class, baselineFile.Size)
	case !inBaseline:
		// Nothing on the old side: either the file is new in this build, or the
		// baseline is unknown. A first release and a new file both render as an
		// all-added diff, which is what the reviewer would see in git.
		detail.Change = "added"
		detail.Status = diffContentStatus(currentFile.Class, currentFile.Size)
		if hasBaseline && !baselineOK {
			// The previous build exists but its report was retired: the change is
			// unknown, and rendering the file as "added" would be a lie.
			detail.Status = "unavailable"
			writeJSON(w, http.StatusOK, detail)
			return
		}
	default:
		detail.Status = diffContentStatus(currentFile.Class, maxOf(currentFile.Size, baselineFile.Size))
		if baselineFile.SHA256 == currentFile.SHA256 && baselineFile.Size == currentFile.Size {
			// The same bytes under the same target: nothing to read, and that is the
			// truth rather than a failure to load anything.
			detail.Status = "identical"
			writeJSON(w, http.StatusOK, detail)
			return
		}
	}

	if detail.Status != "text" {
		writeJSON(w, http.StatusOK, detail)
		return
	}

	currentBytes := []byte(nil)
	if inCurrent {
		var err error
		if currentBytes, err = readArchiveEntry(currentPath, currentFile.Source); err != nil {
			detail.Status = "unavailable"
			writeJSON(w, http.StatusOK, detail)
			return
		}
	}
	baselineBytes := []byte(nil)
	if inBaseline {
		var err error
		if baselineBytes, err = readArchiveEntry(baselinePath, baselineFile.Source); err != nil {
			detail.Status = "unavailable"
			writeJSON(w, http.StatusOK, detail)
			return
		}
	}
	if (inCurrent && !textLooksReadable(currentBytes)) || (inBaseline && !textLooksReadable(baselineBytes)) {
		detail.Status = "binary"
		writeJSON(w, http.StatusOK, detail)
		return
	}

	hunks, added, removed, wholeFile, truncated := textdiff.Unified(
		textdiff.SplitLines(baselineBytes),
		textdiff.SplitLines(currentBytes),
		diffContextLines,
		diffMaxRows,
	)
	if hunks == nil {
		hunks = []textdiff.Hunk{}
	}
	if len(hunks) == 0 {
		// Different bytes but identical lines — a line ending or encoding rewrite.
		// Calling that "changed lines" would be false; the size/hash move is the
		// only real change.
		detail.Status = "identical"
		writeJSON(w, http.StatusOK, detail)
		return
	}
	detail.Hunks, detail.Added, detail.Removed = hunks, added, removed
	detail.WholeFile, detail.Truncated = wholeFile, truncated
	writeJSON(w, http.StatusOK, detail)
}

// reviewReportFor resolves the report of one build, following the same choice
// the detail payload makes: a rejected submission's report is the frozen
// snapshot, and a per-platform version is filed under its platform key.
func (s *Store) reviewReportFor(version Version, platform string, sub Submission) (packagezip.Report, bool) {
	if sub.VersionSnapshot != nil && sub.ScanReportSnapshot != nil && version.ID == sub.VersionSnapshot.ID {
		return *sub.ScanReportSnapshot, true
	}
	if report, ok := s.Catalog.ScanReports[scanReportKey(version.ID, platform)]; ok {
		return report, true
	}
	if version.ScanReportID != "" {
		if report, ok := s.Catalog.ScanReports[version.ScanReportID]; ok {
			return report, true
		}
	}
	return packagezip.Report{}, false
}

// versionArchivePath names the ZIP of one build. A per-platform version stores
// one file per platform, so the comparison must read the platform's own bytes.
func versionArchivePath(v Version, platform string) string {
	if len(v.PlatformAssets) == 0 {
		return v.ArchivePath
	}
	if file, ok := v.platformFileFor(platform); ok {
		return file.ArchivePath
	}
	return ""
}

// diffContentStatus says whether a file can be shown as lines at all.
func diffContentStatus(class string, size uint64) string {
	switch class {
	case "script", "sprite_json", "gift", "other":
	default:
		// media, binary and python_package (.pyc in particular) have no readable
		// line diff; their hash and size change is what a reviewer can check.
		return "binary"
	}
	if size > maxDiffContentBytes {
		return "too_large"
	}
	return "text"
}

// textLooksReadable rejects bytes that would render as mojibake: invalid UTF-8
// or an embedded NUL means the file is not a script a reviewer can read.
func textLooksReadable(data []byte) bool {
	if !utf8.Valid(data) {
		return false
	}
	for _, b := range data {
		if b == 0 {
			return false
		}
	}
	return true
}

// readArchiveEntry reads one member by the name the report recorded. File.source
// keeps the archive's original spelling (Windows tools write backslashes), so the
// entry is matched by that exact name.
func readArchiveEntry(path, source string) ([]byte, error) {
	if path == "" {
		return nil, os.ErrNotExist
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	archive, err := zip.NewReader(file, info.Size())
	if err != nil {
		return nil, err
	}
	for _, member := range archive.File {
		if member.Name != source {
			continue
		}
		if member.UncompressedSize64 > maxDiffContentBytes {
			return nil, errEntryTooLarge
		}
		stream, err := member.Open()
		if err != nil {
			return nil, err
		}
		defer stream.Close()
		return io.ReadAll(io.LimitReader(stream, maxDiffContentBytes+1))
	}
	return nil, os.ErrNotExist
}

func reportFileByTarget(report packagezip.Report, target string) (packagezip.File, bool) {
	for _, file := range report.Files {
		if file.Target == target {
			return file, true
		}
	}
	return packagezip.File{}, false
}

// maxOf keeps the inline budget decision on the larger side: a rewrite that
// shrinks a big file is still a big file to read.
func maxOf(a, b uint64) uint64 {
	if a > b {
		return a
	}
	return b
}
