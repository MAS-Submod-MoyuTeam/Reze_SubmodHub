package httpapi

import (
	"fmt"
	"net/http"

	"github.com/reze/submodhub/internal/version"
)

// clientPolicyResponse is the public forced-update contract every client reads
// before it renders anything.
//
// Why the decision lives on the client: the window that announces "this build is
// too old" has to be drawn by the old build itself — the new server cannot know
// how to render inside a UI it just broke. So the server only declares the
// threshold; the client compares it with its own build version and blocks the
// page before React mounts.
//
// Why the release page URL is here: the failure this window exists for is an old
// client that can no longer drive a newer API, which may include its in-app
// updater. One address that always resolves is what keeps the window actionable.
type clientPolicyResponse struct {
	ServerVersion string `json:"server_version"`
	// MinClientVersion is "" when no forced update is declared; clients treat
	// that as "no constraint" rather than as "version 0".
	MinClientVersion string `json:"min_client_version"`
	Enforced         bool   `json:"enforced"`
	// ReleaseURL points at the release page, not at a single asset: a release
	// that is still uploading assets has a page but not always a file.
	ReleaseURL string `json:"release_url"`
	// SuggestClientVersion is an explicit "you should update" floor. A client
	// below it is shown the normal self-update flow with a "suggested" banner;
	// nothing is blocked.
	SuggestClientVersion string `json:"suggest_client_version"`
	// SuggestLag{Major,Minor,Patch} move that floor relative to ServerVersion:
	// a client lagging by at least N whole major / minor / patch steps gets the
	// same suggestion. 0 disables a dimension. The client evaluates these only
	// when SuggestClientVersion is empty — an explicit floor wins.
	SuggestLagMajor int `json:"suggest_lag_major"`
	SuggestLagMinor int `json:"suggest_lag_minor"`
	SuggestLagPatch int `json:"suggest_lag_patch"`
}

func (s *Store) clientPolicy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "GET only")
		return
	}
	s.mu.RLock()
	minClientVersion := s.Catalog.Settings.MinClientVersion
	suggestClientVersion := s.Catalog.Settings.SuggestClientVersion
	suggestLagMajor := s.Catalog.Settings.SuggestLagMajor
	suggestLagMinor := s.Catalog.Settings.SuggestLagMinor
	suggestLagPatch := s.Catalog.Settings.SuggestLagPatch
	s.mu.RUnlock()
	// The threshold can change at any moment from the settings page, and a
	// client that keeps a stale answer skips exactly the window it needs.
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, clientPolicyResponse{
		ServerVersion:        version.Version,
		MinClientVersion:     minClientVersion,
		Enforced:             minClientVersion != "",
		ReleaseURL:           fmt.Sprintf("https://github.com/%s/%s/releases/latest", version.RepoOwner, version.RepoName),
		SuggestClientVersion: suggestClientVersion,
		SuggestLagMajor:      suggestLagMajor,
		SuggestLagMinor:      suggestLagMinor,
		SuggestLagPatch:      suggestLagPatch,
	})
}
