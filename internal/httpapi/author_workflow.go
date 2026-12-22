package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
)

// AuthorWorkflowPath is where the generated workflow must live in a repository.
// GitHub only runs workflows from this exact directory.
const AuthorWorkflowPath = ".github/workflows/rezehub-notify.yml"

// workflowNotifyPath is the hub endpoint the generated workflow calls. It is a
// constant so the generator and the route registration cannot drift apart.
const workflowNotifyPath = "/api/v1/github-release-notify"

// workflowPlatformRules is the per-platform matcher set a repository's release
// must satisfy, embedded into the generated workflow as a JSON object.
//
// The rules travel with the notification instead of living only in the hub for
// one reason: the author is editing them on the same screen that generates this
// file. Sending them makes the file the single record of "what this repository
// considers a release", so changing an asset name means editing the file the
// author already owns rather than a second, invisible copy inside the hub.
type workflowPlatformRules struct {
	// Shared matches one archive that serves every platform.
	Shared string `json:"shared,omitempty"`
	// Windows and Android match per-platform archives when split delivery is on.
	Windows string `json:"windows,omitempty"`
	Android string `json:"android,omitempty"`
	MacOS   string `json:"macos,omitempty"`
	// The *_source_code flags record that the scope may publish the release's
	// auto-generated source archive (zipball) instead of an uploaded asset.
	// They belong in the file for the same reason the patterns do: a repository
	// that only ships source has no file name to match, and an empty rule set
	// alone would read as an unfinished configuration rather than "the source
	// archive is the package".
	SharedSourceCode  bool `json:"shared_source_code,omitempty"`
	WindowsSourceCode bool `json:"windows_source_code,omitempty"`
	AndroidSourceCode bool `json:"android_source_code,omitempty"`
	MacOSSourceCode   bool `json:"macos_source_code,omitempty"`
}

// hasMatcher reports whether any scope restricts the release to a file name.
func (r workflowPlatformRules) hasMatcher() bool {
	return strings.TrimSpace(r.Shared) != "" || strings.TrimSpace(r.Windows) != "" || strings.TrimSpace(r.Android) != "" || strings.TrimSpace(r.MacOS) != ""
}

// usesSourceArchive reports whether any scope allows the release zipball.
func (r workflowPlatformRules) usesSourceArchive() bool {
	return r.SharedSourceCode || r.WindowsSourceCode || r.AndroidSourceCode || r.MacOSSourceCode
}

// workflowRuleSet builds the matcher set a mod's current configuration implies.
func workflowRuleSet(mod Mod) workflowPlatformRules {
	if len(mod.GitHubPlatformAssets) == 0 {
		return workflowPlatformRules{Shared: mod.GitHubAssetRegex, SharedSourceCode: mod.GitHubSourceCode}
	}
	rules := workflowPlatformRules{}
	for _, rule := range mod.GitHubPlatformAssets {
		switch rule.Platform {
		case "windows":
			rules.Windows, rules.WindowsSourceCode = rule.Regex, rule.SourceCode
		case "android":
			rules.Android, rules.AndroidSourceCode = rule.Regex, rule.SourceCode
		case "macos":
			rules.MacOS, rules.MacOSSourceCode = rule.Regex, rule.SourceCode
		}
	}
	return rules
}

// renderAuthorWorkflow returns the workflow an author copies into their
// repository unchanged. It is generated rather than hand-written in the docs so
// the hub URL, endpoint path, and matchers always match the configuration that
// produced it: a stale snippet is the one failure an author cannot diagnose from
// the outside.
//
// It embeds the platform regexes because the notification's job is to tell the
// hub "this specific release has an asset I consider publishable". Without them
// every release would look like news, including releases that only ship docs or
// notes. When the mod publishes the Release source archive instead, the flags
// travel too: there is no file name to embed, so the file has to say which
// fallback makes a release publishable.
func renderAuthorWorkflow(hubURL string, rules workflowPlatformRules) string {
	rulesJSON, _ := json.Marshal(rules)
	rulesLine := strings.TrimSpace(string(rulesJSON))
	if rulesLine == "" {
		rulesLine = "{}"
	}

	// The env comment is generated from the same rules, so a source-only
	// repository is not told to look for patterns it does not have.
	rulesNote := `# Which file names count as this repository's build. "shared" serves
          # every platform; windows/android/macos apply when the platforms ship apart.`
	switch {
	case !rules.hasMatcher() && rules.usesSourceArchive():
		rulesNote = `# No file name pattern is set: this repository takes the Release
          # source archive recorded below.`
	case rules.usesSourceArchive():
		rulesNote += `
          # A scope with *_source_code set falls back to the Release source
          # archive when it matches no asset.`
	}

	body := fmt.Sprintf(`# Generated by RezeHub. Copy this file to %s in your repository.
#
# It tells RezeHub that a new release exists, so the mod page updates within
# seconds instead of waiting for the periodic check.
#
%s
name: Notify RezeHub

on:
  release:
    # `+"`published`"+` fires only when a release actually goes out. `+"`created`"+` would
    # also fire for drafts, which have no downloadable assets yet.
    types: [published]
  # Run the job by hand from the Actions tab to re-send a notification whose
  # first attempt failed (redirect, DNS, outage) or to refresh the mod page
  # after editing this file. A manual run carries the branch name instead of a
  # release tag as the version, which the hub ignores: the owner/repo pair is
  # the whole signal.
  workflow_dispatch:

# Nothing is written back to this repository.
permissions: {}

jobs:
  notify:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Notify RezeHub of the release
        continue-on-error: true
        env:
          %s
          # A literal block keeps backslashes exact: inside this JSON, "\d" is
          # a regex digit class, and no YAML quoting layer may touch it.
          REZEHUB_RULES: |-
            %s
        run: |
          set -euo pipefail
          curl --fail-with-body --silent --show-error --max-time 20 \
            --retry 3 --retry-delay 5 --retry-all-errors \
            -H 'Content-Type: application/json' \
            --data "{\"owner\":\"${GITHUB_REPOSITORY%%/*}\",\"repo\":\"${GITHUB_REPOSITORY#*/}\",\"version\":\"${GITHUB_REF_NAME}\",\"rules\":${REZEHUB_RULES}}" \
            "%s%s"
`, AuthorWorkflowPath, describeConfiguration(rules), rulesNote, rulesLine, strings.TrimRight(hubURL, "/"), workflowNotifyPath)
	return body
}

// describeConfiguration is the paragraph that tells the author what this
// repository treats as a publishable release. It is derived from the embedded
// rules because a source-only repository has no pattern to show: keeping the
// stock "the patterns below are the ones you configured" paragraph there would
// describe a configuration the author never entered.
func describeConfiguration(rules workflowPlatformRules) string {
	const tail = `
# RezeHub matches the repository it is bound to, so the file contains no
# secret.`
	switch {
	case rules.usesSourceArchive() && !rules.hasMatcher():
		return `# This repository relies on GitHub's source archive: when a release has no
# usable ZIP asset, RezeHub imports its zipball instead, so no file name
# pattern is needed here. (Several unmatched ZIPs stay ambiguous and are
# skipped.) The rules below record that fallback.` + tail
	case rules.usesSourceArchive():
		return `# The PC/Android patterns below are the ones you configured on RezeHub. Edit them
# here if your asset names change; this file is the record of what counts as a
# publishable release for this repository. A scope marked *_source_code falls
# back to its source archive (zipball) when no asset matches, as configured.` + tail
	default:
		return `# The PC/Android patterns below are the ones you configured on RezeHub. Edit them
# here if your asset names change; this file is the record of what counts as a
# publishable release for this repository.` + tail
	}
}

// authorWorkflow serves the copy-ready workflow for one mod. It is author-only
// and only meaningful for GitHub-backed mods: a local mod has nothing to be
// notified about.
func (s *Store) authorWorkflow(w http.ResponseWriter, r *http.Request, modID, userID string, isAdmin bool) {
	if r.Method != http.MethodGet {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	s.mu.RLock()
	var mod *Mod
	for i := range s.Catalog.Mods {
		if s.Catalog.Mods[i].ID == modID {
			m := s.Catalog.Mods[i]
			mod = &m
			break
		}
	}
	s.mu.RUnlock()
	if mod == nil {
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	if mod.Author.ID != userID && !isAdmin {
		writeError(w, 403, "forbidden", "administrator or author permission required")
		return
	}
	if mod.GetSourceType() != "github_releases" {
		writeError(w, 400, "not_github_source", "mod is not configured for github_releases")
		return
	}
	hubURL := hubURLForRequest(r)
	rules := workflowRuleSet(*mod)
	writeJSON(w, http.StatusOK, map[string]any{
		"mod_id":     mod.ID,
		"path":       AuthorWorkflowPath,
		"owner":      mod.GitHubOwner,
		"repo":       mod.GitHubRepo,
		"rules":      rules,
		"content":    renderAuthorWorkflow(hubURL, rules),
		"notify_url": hubURL + workflowNotifyPath,
	})
}

// authorWorkflowTemplate serves a workflow body for the draft form, where the
// regexes are being typed but no mod exists yet. The caller supplies the rules
// it is about to save, so the preview matches what will actually be stored.
func (s *Store) authorWorkflowTemplate(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	if r.Method != http.MethodGet {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	query := r.URL.Query()
	rules := workflowPlatformRules{
		Shared:            strings.TrimSpace(query.Get("shared")),
		Windows:           strings.TrimSpace(query.Get("windows")),
		Android:           strings.TrimSpace(query.Get("android")),
		MacOS:             strings.TrimSpace(query.Get("macos")),
		SharedSourceCode:  queryFlag(query.Get("shared_source_code")),
		WindowsSourceCode: queryFlag(query.Get("windows_source_code")),
		AndroidSourceCode: queryFlag(query.Get("android_source_code")),
		MacOSSourceCode:   queryFlag(query.Get("macos_source_code")),
	}
	hubURL := hubURLForRequest(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"path":       AuthorWorkflowPath,
		"rules":      rules,
		"content":    renderAuthorWorkflow(hubURL, rules),
		"notify_url": hubURL + workflowNotifyPath,
	})
}

// queryFlag reads a boolean template parameter. The draft form sends "1" for an
// enabled source-archive fallback; anything else (including a missing value)
// stays off.
func queryFlag(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "1", "true":
		return true
	}
	return false
}

// hubURLForRequest is the public base URL an author's workflow should call. An
// explicit SUBMODHUB_PUBLIC_URL wins because a reverse proxy that rewrites Host
// would otherwise hand the author an address that only works on the proxy's
// internal network; without it the request's own host is the best available
// answer, and it is by definition one the author can reach.
func hubURLForRequest(r *http.Request) string {
	if configured := strings.TrimRight(strings.TrimSpace(os.Getenv("SUBMODHUB_PUBLIC_URL")), "/"); configured != "" {
		return configured
	}
	scheme := "https"
	if r.TLS == nil {
		if proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); proto != "" {
			scheme = strings.ToLower(proto)
		} else {
			scheme = "http"
		}
	}
	return scheme + "://" + r.Host
}
