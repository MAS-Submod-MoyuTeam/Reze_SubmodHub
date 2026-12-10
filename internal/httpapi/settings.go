package httpapi

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/reze/submodhub/internal/github"
)

func isSameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.Host == "" {
			return false
		}
		return strings.EqualFold(u.Host, r.Host)
	}
	referer := r.Header.Get("Referer")
	if referer != "" {
		u, err := url.Parse(referer)
		if err != nil || u.Host == "" {
			return false
		}
		return strings.EqualFold(u.Host, r.Host)
	}
	return true
}

func (s *Store) handleAdminSettings(w http.ResponseWriter, r *http.Request) {
	session, ok := s.readSession(r)
	if !ok {
		writeError(w, 401, "unauthenticated", "login required")
		return
	}
	if !containsRole(s.effectiveRoles(session), "admin") {
		writeError(w, 403, "forbidden", "administrator role required")
		return
	}

	switch r.Method {
	case http.MethodGet:
		s.mu.RLock()
		resp := s.siteSettingsLocked()
		s.mu.RUnlock()
		writeJSON(w, 200, resp)

	case http.MethodPatch:
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(session.CSRF)) != 1 {
			writeError(w, 403, "csrf_invalid", "invalid CSRF token")
			return
		}
		if !isSameOrigin(r) {
			writeError(w, 403, "cross_origin_forbidden", "cross-origin requests are forbidden")
			return
		}

		// A full tag catalog (20 groups × 6 children, 24-rune names) is ~12 KiB in
		// UTF-8, so the old 16 KiB limit left almost no headroom for the rest.
		r.Body = http.MaxBytesReader(w, r.Body, 65536)
		var payload struct {
			GitHubProxyTemplate  *string     `json:"github_proxy_template"`
			GitHubToken          *string     `json:"github_token"`
			GitHubSyncMaxAge     *string     `json:"github_sync_max_age"`
			MinClientVersion     *string     `json:"min_client_version"`
			SuggestClientVersion *string     `json:"suggest_client_version"`
			SuggestLagMajor      *int        `json:"suggest_lag_major"`
			SuggestLagMinor      *int        `json:"suggest_lag_minor"`
			SuggestLagPatch      *int        `json:"suggest_lag_patch"`
			TagCatalog           *[]TagGroup `json:"tag_catalog"`
			Revision             *uint64     `json:"revision"`
		}
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&payload); err != nil {
			// A decode failure is not a missing revision. Reporting both as
			// "revision required" sent us hunting for a vanished field when the
			// real cause was a camelCase payload (`loginRequired`) rejected by
			// DisallowUnknownFields.
			writeError(w, 400, "invalid_settings_payload", "invalid settings payload: "+err.Error())
			return
		}
		if payload.Revision == nil {
			writeError(w, 400, "validation_failed", "revision required")
			return
		}
		if payload.GitHubProxyTemplate == nil && payload.GitHubToken == nil && payload.GitHubSyncMaxAge == nil &&
			payload.MinClientVersion == nil && payload.SuggestClientVersion == nil &&
			payload.SuggestLagMajor == nil && payload.SuggestLagMinor == nil && payload.SuggestLagPatch == nil &&
			payload.TagCatalog == nil {
			writeError(w, 400, "validation_failed", "at least one settings field is required")
			return
		}

		var tpl string
		if payload.GitHubProxyTemplate != nil {
			tpl = strings.TrimSpace(*payload.GitHubProxyTemplate)
			if err := github.ValidateProxyTemplate(tpl); err != nil {
				writeError(w, 400, "invalid_github_proxy", err.Error())
				return
			}
		}

		// An empty value restores the built-in default; "0" turns automatic
		// refresh off without losing the configured value.
		var maxAge string
		if payload.GitHubSyncMaxAge != nil {
			normalized, err := normalizeGitHubSyncMaxAge(*payload.GitHubSyncMaxAge)
			if err != nil {
				writeError(w, 400, "invalid_github_sync_max_age", err.Error())
				return
			}
			maxAge = normalized
		}

		// An empty token clears the stored credential; nil leaves it untouched.
		var token *string
		if payload.GitHubToken != nil {
			trimmed := strings.TrimSpace(*payload.GitHubToken)
			if trimmed != "" {
				if err := validateGitHubToken(trimmed); err != nil {
					writeError(w, 400, "invalid_github_token", err.Error())
					return
				}
			}
			token = &trimmed
		}

		// The forced-update threshold is validated before the lock is taken: a
		// typo must never reach the stored settings, because every client reads
		// it at startup and one bad value would lock them all out.
		var minClientVersion *string
		if payload.MinClientVersion != nil {
			normalized, err := normalizeMinClientVersion(*payload.MinClientVersion)
			if err != nil {
				writeError(w, 400, "invalid_min_client_version", err.Error())
				return
			}
			minClientVersion = &normalized
		}

		// The suggestion policy never blocks anyone, but a wrong number makes the
		// client nag on every launch, so it is validated with the same care.
		var suggestClientVersion *string
		if payload.SuggestClientVersion != nil {
			normalized, err := normalizeMinClientVersion(*payload.SuggestClientVersion)
			if err != nil {
				writeError(w, 400, "invalid_suggest_client_version", err.Error())
				return
			}
			suggestClientVersion = &normalized
		}
		for _, lag := range []struct {
			name  string
			value *int
		}{
			{"suggest_lag_major", payload.SuggestLagMajor},
			{"suggest_lag_minor", payload.SuggestLagMinor},
			{"suggest_lag_patch", payload.SuggestLagPatch},
		} {
			if lag.value == nil {
				continue
			}
			if *lag.value < 0 || *lag.value > maxSuggestLag {
				writeError(w, 400, "invalid_suggest_lag", lag.name+" must be between 0 and 999")
				return
			}
		}

		// The catalog is validated before any state changes, so a bad edit never
		// reaches the stored settings or the mods that reference them.
		var tagCatalog []TagGroup
		if payload.TagCatalog != nil {
			normalized, err := normalizeTagCatalog(*payload.TagCatalog)
			if err != nil {
				writeTagError(w, err)
				return
			}
			tagCatalog = normalized
		}

		s.mu.Lock()
		if *payload.Revision != s.Catalog.Settings.Revision {
			s.mu.Unlock()
			writeError(w, 409, "settings_conflict", "settings revision conflict")
			return
		}
		if payload.GitHubSyncMaxAge != nil && s.GitHubSyncMaxAgeOverride != nil {
			s.mu.Unlock()
			writeError(w, 409, "github_sync_max_age_env_override", "github_sync_max_age is locked by the deployment environment")
			return
		}

		prev := s.Catalog.Settings
		prevMaxAge := s.GitHubSyncMaxAge
		prevAuditLen := len(s.Catalog.SettingsAudit)

		newRev := prev.Revision + 1
		if payload.GitHubProxyTemplate != nil {
			s.Catalog.Settings.GitHubProxyTemplate = tpl
		}
		minVersionChanged := minClientVersion != nil && *minClientVersion != prev.MinClientVersion
		if minClientVersion != nil {
			s.Catalog.Settings.MinClientVersion = *minClientVersion
		}
		// Suggestion policy: an explicit floor wins over the lag triple, but both
		// are stored as given so switching between the two modes never loses the
		// numbers the admin already typed.
		suggestChanged := false
		if suggestClientVersion != nil && *suggestClientVersion != prev.SuggestClientVersion {
			s.Catalog.Settings.SuggestClientVersion = *suggestClientVersion
			suggestChanged = true
		}
		setSuggestLag := func(target *int, next *int) {
			if next == nil || *next == *target {
				return
			}
			*target = *next
			suggestChanged = true
		}
		setSuggestLag(&s.Catalog.Settings.SuggestLagMajor, payload.SuggestLagMajor)
		setSuggestLag(&s.Catalog.Settings.SuggestLagMinor, payload.SuggestLagMinor)
		setSuggestLag(&s.Catalog.Settings.SuggestLagPatch, payload.SuggestLagPatch)
		suggestVersionAudit, suggestLagAudit := "", ""
		if suggestChanged {
			suggestVersionAudit = s.Catalog.Settings.SuggestClientVersion
			suggestLagAudit = suggestLagLabel(
				s.Catalog.Settings.SuggestLagMajor,
				s.Catalog.Settings.SuggestLagMinor,
				s.Catalog.Settings.SuggestLagPatch,
			)
		}
		if payload.GitHubSyncMaxAge != nil {
			s.Catalog.Settings.GitHubSyncMaxAge = maxAge
			// Both refresh paths read this field under the store lock, so a
			// change takes effect on the next tick and the next page view
			// without a restart.
			s.GitHubSyncMaxAge = resolveGitHubSyncMaxAge(maxAge)
		}
		tokenChanged := false
		if token != nil {
			secret, err := s.sealGitHubTokenLocked(*token)
			if err != nil {
				s.Catalog.Settings = prev
				s.GitHubSyncMaxAge = prevMaxAge
				s.mu.Unlock()
				writeError(w, 500, "storage_error", "failed to protect the github token")
				return
			}
			s.Catalog.Settings.GitHubToken = secret
			tokenChanged = true
		}
		// Saving the catalog keeps the "a mod only carries catalog tags" invariant:
		// tags that no longer exist are removed in the same transaction, and the
		// previous values are kept so a failed save can restore them.
		tagsChanged := false
		prunedTags := make(map[int][]string)
		if payload.TagCatalog != nil {
			tagsChanged = !tagCatalogEqual(prev.TagCatalog, tagCatalog)
			s.Catalog.Settings.TagCatalog = tagCatalog
			prunedTags = s.pruneModTagsForCatalogLocked(tagCatalog)
		}
		prunedMods := len(prunedTags)
		restorePruned := func() {
			for index, tags := range prunedTags {
				s.Catalog.Mods[index].Tags = tags
			}
		}
		s.Catalog.Settings.Revision = newRev
		s.Catalog.SettingsAudit = append(s.Catalog.SettingsAudit, SettingsAuditEvent{
			ActorID:                  session.User.ID,
			At:                       time.Now().UTC(),
			PreviousTemplate:         prev.GitHubProxyTemplate,
			NewTemplate:              s.Catalog.Settings.GitHubProxyTemplate,
			TokenChanged:             tokenChanged,
			TagsChanged:              tagsChanged,
			PrunedModTags:            prunedMods,
			Revision:                 newRev,
			MinClientVersionChanged:  minVersionChanged,
			PreviousMinClientVersion: prev.MinClientVersion,
			NewMinClientVersion:      s.Catalog.Settings.MinClientVersion,
			SuggestChanged:           suggestChanged,
			NewSuggestVersion:        suggestVersionAudit,
			NewSuggestLag:            suggestLagAudit,
		})

		// A new proxy or token invalidates any backoff learned under the old
		// credentials: the quota bucket is no longer the one that was exhausted.
		if payload.GitHubProxyTemplate != nil || tokenChanged {
			s.gitHubBackoffUntil = time.Time{}
			for i := range s.Catalog.Mods {
				s.Catalog.Mods[i].GitHubBackoffUntil = nil
			}
		}

		if err := s.saveLocked(); err != nil {
			s.Catalog.Settings = prev
			s.GitHubSyncMaxAge = prevMaxAge
			s.Catalog.SettingsAudit = s.Catalog.SettingsAudit[:prevAuditLen]
			restorePruned()
			s.mu.Unlock()
			writeError(w, 500, "storage_error", "failed to save settings")
			return
		}
		resp := s.siteSettingsLocked()
		s.mu.Unlock()

		writeJSON(w, 200, resp)

	default:
		writeError(w, 405, "method_not_allowed", "method not allowed")
	}
}

// githubTokenSecretID namespaces the token ciphertext. It is bound into the AEAD
// associated data, so a ciphertext copied from a download node cannot be replayed
// here.
const githubTokenSecretID = "github-api"

// siteSettingsLocked renders the settings without ever exposing the token. The
// hint is the last four characters, which is enough to recognise which token is
// installed without being enough to use it.
func (s *Store) siteSettingsLocked() siteSettingsResponse {
	resp := siteSettingsResponse{
		GitHubProxyTemplate:    s.Catalog.Settings.GitHubProxyTemplate,
		GitHubSyncMaxAge:       s.GitHubSyncMaxAge.String(),
		GitHubSyncMaxAgeLocked: s.GitHubSyncMaxAgeOverride != nil,
		MinClientVersion:       s.Catalog.Settings.MinClientVersion,
		SuggestClientVersion:   s.Catalog.Settings.SuggestClientVersion,
		SuggestLagMajor:        s.Catalog.Settings.SuggestLagMajor,
		SuggestLagMinor:        s.Catalog.Settings.SuggestLagMinor,
		SuggestLagPatch:        s.Catalog.Settings.SuggestLagPatch,
		TagCatalog:             s.effectiveTagCatalogLocked(),
		Revision:               s.Catalog.Settings.Revision,
		MasterKeyConfigured:    s.DeliverySecrets != nil,
	}
	secret := s.Catalog.Settings.GitHubToken
	if secret == nil || secret.Value == "" {
		return resp
	}
	resp.GitHubTokenConfigured = true
	resp.GitHubTokenEncrypted = secret.Encrypted
	plain := secret.Value
	if secret.Encrypted {
		plain = ""
		if decrypted, err := s.DeliverySecrets.Open(githubTokenSecretID, secret.Value); err == nil {
			plain = decrypted
		}
	}
	if len(plain) >= 4 {
		resp.GitHubTokenHint = plain[len(plain)-4:]
	}
	// A token that cannot be decrypted reports no usage: counting it as "0
	// requests" would claim something the server cannot know.
	if plain == "" {
		return resp
	}
	resp.GitHubTokenUsage = s.githubUsage.view(plain)
	return resp
}

// githubSettingsLocked returns the proxy template and the usable API token.
// Callers must hold s.mu. A token that cannot be decrypted degrades to the
// anonymous quota instead of failing the whole request.
func (s *Store) githubSettingsLocked() (proxyTemplate, token string) {
	proxyTemplate = s.Catalog.Settings.GitHubProxyTemplate
	secret := s.Catalog.Settings.GitHubToken
	if secret == nil || secret.Value == "" {
		return proxyTemplate, ""
	}
	if !secret.Encrypted {
		return proxyTemplate, secret.Value
	}
	if plain, err := s.DeliverySecrets.Open(githubTokenSecretID, secret.Value); err == nil {
		return proxyTemplate, plain
	}
	return proxyTemplate, ""
}

// sealGitHubTokenLocked encrypts the token when a master key is configured and
// otherwise stores it verbatim, which the settings API reports honestly.
func (s *Store) sealGitHubTokenLocked(plain string) (*githubTokenSecret, error) {
	if plain == "" {
		return nil, nil
	}
	if s.DeliverySecrets == nil {
		return &githubTokenSecret{Value: plain}, nil
	}
	ciphertext, err := s.DeliverySecrets.Seal(githubTokenSecretID, plain)
	if err != nil {
		return nil, err
	}
	return &githubTokenSecret{Value: ciphertext, Encrypted: true}, nil
}

// GitHubTokenConfigured reports whether an API token is stored, and whether it
// is encrypted. It exists so startup logging can describe the quota state
// without ever handling the token itself.
func (s *Store) GitHubTokenConfigured() (configured, encrypted bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	secret := s.Catalog.Settings.GitHubToken
	if secret == nil || secret.Value == "" {
		return false, false
	}
	return true, secret.Encrypted
}

// normalizeGitHubSyncMaxAge validates a staleness window typed into the
// settings page and stores it in canonical Go duration form. An empty value
// clears the override so the built-in default applies again.
func normalizeGitHubSyncMaxAge(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	parsed, err := time.ParseDuration(trimmed)
	if err != nil {
		return "", errors.New("github_sync_max_age must be a Go duration such as 60m or 4h30m")
	}
	if parsed < 0 {
		return "", errors.New("github_sync_max_age must not be negative")
	}
	if parsed > maxGitHubSyncMaxAge {
		return "", errors.New("github_sync_max_age must be at most 720h")
	}
	return parsed.String(), nil
}

// resolveGitHubSyncMaxAge turns the stored override into the effective window:
// unset means the default, and a non-positive value means "off".
func resolveGitHubSyncMaxAge(stored string) time.Duration {
	trimmed := strings.TrimSpace(stored)
	if trimmed == "" {
		return defaultGitHubSyncMaxAge
	}
	parsed, err := time.ParseDuration(trimmed)
	if err != nil || parsed < 0 {
		return defaultGitHubSyncMaxAge
	}
	return parsed
}

// maxSuggestLag bounds how far behind a client may be counted in the suggestion
// rule. A larger number is a typo: the site would never reach it before the
// client fell below the forced-update threshold anyway.
const maxSuggestLag = 999

// suggestLagLabel renders the lag triple for the audit trail ("1/1/10"), where 0
// means that dimension is off.
func suggestLagLabel(major, minor, patch int) string {
	return fmt.Sprintf("%d/%d/%d", major, minor, patch)
}

// normalizeMinClientVersion validates the forced-update threshold typed into
// the settings page and stores it in canonical form.
//
// The value is compared against a client build version by code that ships
// inside that client, so its shape has to stay boring: at most three
// dot-separated decimal components. "0.10" and "v0.10.20" are accepted because
// people type them, and are stored as "0.10.0" / "0.10.20" so the stored value
// and the value clients compare never disagree about what was declared.
func normalizeMinClientVersion(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	// Drop a leading "v" only when a version actually follows it, so a bare "v"
	// stays a typo instead of silently reading as "no forced update".
	if len(trimmed) > 1 && (trimmed[0] == 'v' || trimmed[0] == 'V') && trimmed[1] >= '0' && trimmed[1] <= '9' {
		trimmed = trimmed[1:]
	}
	if trimmed == "" {
		return "", nil
	}
	invalid := errors.New("min_client_version must look like 1.2.3")
	parts := strings.Split(trimmed, ".")
	if len(parts) > 3 {
		return "", invalid
	}
	var nums [3]int
	for index, part := range parts {
		// Six digits bounds the value well below any int overflow while still
		// leaving room for a build number that grows past a few thousand.
		if part == "" || len(part) > 6 {
			return "", invalid
		}
		for _, r := range part {
			if r < '0' || r > '9' {
				return "", invalid
			}
		}
		value, err := strconv.Atoi(part)
		if err != nil {
			return "", invalid
		}
		nums[index] = value
	}
	return fmt.Sprintf("%d.%d.%d", nums[0], nums[1], nums[2]), nil
}

// syncMaxAge reads the window under the lock so a settings change is picked up
// by the next tick and the next page view instead of needing a restart.
func (s *Store) syncMaxAge() time.Duration {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.GitHubSyncMaxAge
}

// publicSourcePolicy exposes the non-secret part of the GitHub source settings
// so client copy can quote the value the server actually uses instead of a
// hard-coded default. It is public because the window is already observable from
// the outside (how often a mod refreshes) and carries no credential.
func (s *Store) publicSourcePolicy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, 405, "method_not_allowed", "method not allowed")
		return
	}
	s.mu.RLock()
	maxAge := s.GitHubSyncMaxAge
	s.mu.RUnlock()
	writeJSON(w, 200, map[string]any{
		"github_sync_max_age":            maxAge.String(),
		"github_sync_max_age_seconds":    int64(maxAge.Seconds()),
		"github_sync_max_age_configured": maxAge > 0,
	})
}

func validateGitHubToken(token string) error {
	if len(token) > 255 {
		return errors.New("github token must be at most 255 characters")
	}
	for _, r := range token {
		if r <= ' ' || r > '~' {
			return errors.New("github token must be printable ASCII without spaces or newlines")
		}
	}
	return nil
}

type ProxyTestItemResult struct {
	OK        bool   `json:"ok"`
	ElapsedMS int64  `json:"elapsed_ms"`
	ErrorCode string `json:"error_code,omitempty"`
}

// siteSettingsResponse is the admin-facing settings view. It never carries the
// token itself, only whether one is installed, how it is stored, and a hint.
type siteSettingsResponse struct {
	GitHubProxyTemplate   string `json:"github_proxy_template"`
	GitHubTokenConfigured bool   `json:"github_token_configured"`
	GitHubTokenEncrypted  bool   `json:"github_token_encrypted"`
	GitHubTokenHint       string `json:"github_token_hint,omitempty"`
	// GitHubTokenUsage reports what the installed token has spent. It is
	// present only while a token is installed, because anonymous traffic spends
	// the shared IP bucket rather than a token's quota.
	GitHubTokenUsage *githubTokenUsage `json:"github_token_usage,omitempty"`
	// GitHubSyncMaxAge is the staleness window actually in effect, so the page
	// never has to guess what an empty stored value means.
	GitHubSyncMaxAge       string `json:"github_sync_max_age"`
	GitHubSyncMaxAgeLocked bool   `json:"github_sync_max_age_locked"`
	// MinClientVersion is the stored forced-update threshold; "" means the check
	// is off. It is echoed even when empty so the settings page can render the
	// current state instead of inferring it from an absent field.
	MinClientVersion string `json:"min_client_version"`
	// SuggestClientVersion is the explicit "suggest an update" floor. It is only
	// consulted when non-empty; the lag triple below decides otherwise.
	SuggestClientVersion string `json:"suggest_client_version"`
	// SuggestLag{Major,Minor,Patch} are how far behind the running server version
	// a client may fall before the same suggestion appears, in whole steps.
	// Always present (0 = that dimension is off), so the page never has to treat
	// an absent field as "0" or as "unknown".
	SuggestLagMajor int `json:"suggest_lag_major"`
	SuggestLagMinor int `json:"suggest_lag_minor"`
	SuggestLagPatch int `json:"suggest_lag_patch"`
	// TagCatalog is the effective catalog (defaults when nothing was saved yet).
	TagCatalog          []TagGroup `json:"tag_catalog"`
	MasterKeyConfigured bool       `json:"master_key_configured"`
	Revision            uint64     `json:"revision"`
}

type ProxyTestResponse struct {
	API   ProxyTestItemResult `json:"api"`
	Asset ProxyTestItemResult `json:"asset"`
}

func (s *Store) handleAdminSettingsTestGitHubProxy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method_not_allowed", "method not allowed")
		return
	}

	session, ok := s.readSession(r)
	if !ok {
		writeError(w, 401, "unauthenticated", "login required")
		return
	}
	if !containsRole(s.effectiveRoles(session), "admin") {
		writeError(w, 403, "forbidden", "administrator role required")
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(session.CSRF)) != 1 {
		writeError(w, 403, "csrf_invalid", "invalid CSRF token")
		return
	}
	if !isSameOrigin(r) {
		writeError(w, 403, "cross_origin_forbidden", "cross-origin requests are forbidden")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var payload struct {
		GitHubProxyTemplate *string `json:"github_proxy_template"`
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil || payload.GitHubProxyTemplate == nil {
		writeError(w, 400, "validation_failed", "github_proxy_template required")
		return
	}

	tpl := strings.TrimSpace(*payload.GitHubProxyTemplate)
	if err := github.ValidateProxyTemplate(tpl); err != nil {
		writeError(w, 400, "invalid_github_proxy", err.Error())
		return
	}

	var testClient *github.Client
	s.mu.RLock()
	storedToken := ""
	if _, token := s.githubSettingsLocked(); token != "" {
		storedToken = token
	}
	if s.GitHubClient != nil {
		testClient = github.NewClient(
			github.WithBaseURL(s.GitHubClient.BaseURL()),
			github.WithProxyTemplate(tpl),
			github.WithToken(storedToken),
			github.WithAllowInsecureTestHosts(s.GitHubClient.AllowInsecureTestHosts()),
		)
	} else {
		testClient = github.NewClient(
			github.WithProxyTemplate(tpl),
			github.WithToken(storedToken),
		)
	}
	s.mu.RUnlock()

	res := ProxyTestResponse{}

	// Fixed public repo for connection testing
	const testOwner = "Mon1-innovation"
	const testRepo = "MAS_UniSync"

	startAPI := time.Now()
	releases, _, _, apiErr := testClient.ListReleases(r.Context(), testOwner, testRepo, "")
	res.API.ElapsedMS = time.Since(startAPI).Milliseconds()

	if apiErr != nil {
		res.API.OK = false
		res.API.ErrorCode = apiErr.Error()
		res.Asset.OK = false
		res.Asset.ErrorCode = "api_prerequisite_failed"
		writeJSON(w, 200, res)
		return
	}
	res.API.OK = true

	// Test Asset download
	startAsset := time.Now()
	var downloadURL string
	if len(releases) > 0 {
		if len(releases[0].Assets) > 0 && releases[0].Assets[0].BrowserDownloadURL != "" {
			downloadURL = releases[0].Assets[0].BrowserDownloadURL
		} else if releases[0].ZipballURL != "" {
			downloadURL = releases[0].ZipballURL
		}
	}

	if downloadURL == "" {
		res.Asset.ElapsedMS = time.Since(startAsset).Milliseconds()
		res.Asset.OK = false
		res.Asset.ErrorCode = "no_asset_available_to_test"
		writeJSON(w, 200, res)
		return
	}

	tmpPath, _, _, dlErr := testClient.DownloadToTemp(r.Context(), downloadURL, 5*1024*1024)
	res.Asset.ElapsedMS = time.Since(startAsset).Milliseconds()
	if dlErr != nil {
		res.Asset.OK = false
		res.Asset.ErrorCode = dlErr.Error()
		writeJSON(w, 200, res)
		return
	}
	defer os.Remove(tmpPath)

	headerBytes, rErr := os.ReadFile(tmpPath)
	if rErr != nil || len(headerBytes) < 4 {
		res.Asset.OK = false
		res.Asset.ErrorCode = "read_downloaded_file_failed"
		writeJSON(w, 200, res)
		return
	}

	// Verify ZIP magic signature (0x50, 0x4b)
	if headerBytes[0] == 'P' && headerBytes[1] == 'K' {
		res.Asset.OK = true
	} else {
		res.Asset.OK = false
		sample := strings.ToLower(string(headerBytes[:min(len(headerBytes), 64)]))
		if strings.Contains(sample, "html") || strings.Contains(sample, "doctype") {
			res.Asset.ErrorCode = "proxy_returned_html_instead_of_zip"
		} else {
			res.Asset.ErrorCode = "invalid_zip_signature"
		}
	}

	writeJSON(w, 200, res)
}
