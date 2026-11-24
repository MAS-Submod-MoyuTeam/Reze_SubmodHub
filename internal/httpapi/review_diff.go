package httpapi

import (
	packagezip "github.com/reze/submodhub/internal/package"
	"sort"
)

// The reviewer's "file changes" line used to be the submitted build's own file
// count: it said how many files the package holds, and nothing about what the
// new build does differently from the one users can already install. A version
// that quietly drops a script, or swaps a binary under an unchanged path, then
// reads exactly like one that adds a translation file.
//
// So the comparison is against the previous build of the same mod: the currently
// published version when it is not the one under review, else the highest
// published label. Files are keyed by install target, because that is what the
// game ends up with; the ZIP entry name only matters for display.

// reviewFileChange is one entry of a diff. Size/previous_size are for the
// reviewer's orientation only — the modification test is the hash.
type reviewFileChange struct {
	Source       string `json:"source"`
	Target       string `json:"target"`
	Class        string `json:"class"`
	Size         int64  `json:"size"`
	PreviousSize int64  `json:"previous_size,omitempty"`
	PreviousSHA  string `json:"previous_sha256,omitempty"`
}

// reviewFileDiff is the change set of one report against its baseline.
//
// BaselineVersionID is empty for a first release: there is nothing to compare
// with, and saying so is the honest answer. BaselineReportMissing covers the
// other gap — the baseline exists but this server no longer holds its report
// (retired spritepacks drop reports with their archives), so an empty diff must
// not be mistaken for "nothing changed".
type reviewFileDiff struct {
	Platform              string             `json:"platform,omitempty"`
	BaselineVersionID     string             `json:"baseline_version_id,omitempty"`
	BaselineVersion       string             `json:"baseline_version,omitempty"`
	BaselineReportMissing bool               `json:"baseline_report_missing,omitempty"`
	Added                 []reviewFileChange `json:"added"`
	Removed               []reviewFileChange `json:"removed"`
	Modified              []reviewFileChange `json:"modified"`
}

// highestPublishedVersion is the published build of a mod with the highest
// version label, ignoring `excludeID` (the submission under review). Labels are
// compared numerically, so 1.10.0 outranks 1.9.0 — a raw string sort would pick
// the older build — and equal labels fall back to the larger ID so the answer
// cannot change with map iteration order.
func highestPublishedVersion(c Catalog, modID, excludeID string) Version {
	var best Version
	for id, candidate := range c.Versions {
		if candidate.ID != id || candidate.ModID != modID || candidate.ID == excludeID || candidate.State != "published" {
			continue
		}
		if best.ID == "" {
			best = candidate
			continue
		}
		switch order := compareVersionLabels(candidate.Version, best.Version); {
		case order > 0:
			best = candidate
		case order == 0 && candidate.ID > best.ID:
			best = candidate
		}
	}
	return best
}

// reviewBaselineVersion is the build a reviewer compares a submission against.
// The live version is the one users have today, so that is the baseline; a mod
// whose latest pointer is stale (or points at the reviewed build itself) falls
// back to the highest published label.
func reviewBaselineVersion(c Catalog, modID, currentID string) Version {
	if modID == "" {
		return Version{}
	}
	for _, mod := range c.Mods {
		if mod.ID != modID {
			continue
		}
		if latest, ok := c.Versions[mod.LatestVersionID]; ok && latest.ID != currentID && latest.State == "published" {
			return latest
		}
		break
	}
	return highestPublishedVersion(c, modID, currentID)
}

// baselineScanReport looks up the report of the baseline build for one platform.
//
// A per-platform baseline is compared platform to platform: a windows build
// against an android report would produce a diff of two different packages. The
// only exception is a single-archive baseline, which by definition covers every
// platform, so its one report is the right (and only) answer.
func baselineScanReport(c Catalog, baseline Version, platform string) (packagezip.Report, bool) {
	if baseReport, ok := c.ScanReports[scanReportKey(baseline.ID, platform)]; ok {
		return baseReport, true
	}
	if platform != "" && len(baseline.PlatformAssets) > 0 {
		return packagezip.Report{}, false
	}
	if baseReport, ok := c.ScanReports[scanReportKey(baseline.ID, "")]; ok {
		return baseReport, true
	}
	if baseline.ScanReportID != "" {
		if baseReport, ok := c.ScanReports[baseline.ScanReportID]; ok {
			return baseReport, true
		}
	}
	return packagezip.Report{}, false
}

// diffScanReports compares two reports by install target. A target that changed
// bytes is "modified"; the ZIP entry name is not part of the test, because
// repackaging the same files under another folder prefix is not a content
// change a reviewer needs to re-read.
func diffScanReports(before, after packagezip.Report) (added, removed, modified []reviewFileChange) {
	beforeByTarget := make(map[string]packagezip.File, len(before.Files))
	for _, file := range before.Files {
		if _, seen := beforeByTarget[file.Target]; !seen {
			beforeByTarget[file.Target] = file
		}
	}
	added, removed, modified = []reviewFileChange{}, []reviewFileChange{}, []reviewFileChange{}
	seen := make(map[string]bool, len(after.Files))
	for _, file := range after.Files {
		if seen[file.Target] {
			continue
		}
		seen[file.Target] = true
		change := reviewFileChange{Source: file.Source, Target: file.Target, Class: file.Class, Size: int64(file.Size)}
		previous, ok := beforeByTarget[file.Target]
		if !ok {
			added = append(added, change)
			continue
		}
		if previous.SHA256 != file.SHA256 || previous.Size != file.Size || previous.Class != file.Class {
			change.PreviousSize = int64(previous.Size)
			change.PreviousSHA = previous.SHA256
			modified = append(modified, change)
		}
	}
	removedTargets := make(map[string]bool, len(before.Files))
	for _, file := range before.Files {
		if seen[file.Target] || removedTargets[file.Target] {
			continue
		}
		removedTargets[file.Target] = true
		removed = append(removed, reviewFileChange{Source: file.Source, Target: file.Target, Class: file.Class, Size: int64(file.Size)})
	}
	byTarget := func(items []reviewFileChange) {
		sort.Slice(items, func(i, j int) bool { return items[i].Target < items[j].Target })
	}
	byTarget(added)
	byTarget(removed)
	byTarget(modified)
	return added, removed, modified
}

// reviewFileDiffs builds the per-report diffs the review page shows, keyed
// exactly like `scan_reports` so the workspace resolves both with one lookup.
//
// `reports` is what the page will display. A rejected submission's reports are a
// frozen snapshot rather than catalog entries, and the caller passes that one
// report in — a diff against the wrong build would be worse than none.
func reviewFileDiffs(c Catalog, version Version, baseline Version, reports map[string]packagezip.Report) map[string]reviewFileDiff {
	out := map[string]reviewFileDiff{}
	for key, current := range reports {
		platform := reportPlatformOf(version, key)
		diff := reviewFileDiff{
			Platform:          platform,
			BaselineVersionID: baseline.ID,
			BaselineVersion:   baseline.Version,
			Added:             []reviewFileChange{},
			Removed:           []reviewFileChange{},
			Modified:          []reviewFileChange{},
		}
		if baseline.ID != "" && baseline.ID != version.ID {
			if baseReport, ok := baselineScanReport(c, baseline, platform); ok {
				diff.Added, diff.Removed, diff.Modified = diffScanReports(baseReport, current)
			} else {
				diff.BaselineReportMissing = true
			}
		}
		out[key] = diff
	}
	return out
}

// reportPlatformOf names the platform whose build a report key describes, or ""
// for the single archive that serves every platform.
func reportPlatformOf(version Version, key string) string {
	if len(version.PlatformAssets) == 0 {
		return ""
	}
	for _, file := range version.platformFiles() {
		if scanReportKey(version.ID, file.Platform) == key {
			return file.Platform
		}
	}
	return ""
}
