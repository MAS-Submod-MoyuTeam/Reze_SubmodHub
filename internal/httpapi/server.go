package httpapi

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/reze/submodhub/internal/auth"
	"github.com/reze/submodhub/internal/delivery"
	"github.com/reze/submodhub/internal/github"
	packagezip "github.com/reze/submodhub/internal/package"
	"github.com/reze/submodhub/internal/version"
)

type Author struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
}
type Dependency struct {
	ModID        string   `json:"mod_id"`
	ModTitle     string   `json:"mod_title,omitempty"`
	LinkedModID  string   `json:"linked_mod_id,omitempty"`
	LinkedModIDs []string `json:"linked_mod_ids,omitempty"`
	VersionRange string   `json:"version_range"`
	Required     bool     `json:"required"`
}
type Version struct {
	ID                string                 `json:"id"`
	ModID             string                 `json:"mod_id"`
	Version           string                 `json:"version"`
	CreatedAt         *time.Time             `json:"created_at,omitempty"`
	State             string                 `json:"state"`
	SizeBytes         int64                  `json:"size_bytes"`
	SHA256            string                 `json:"sha256"`
	ReleaseNotes      string                 `json:"release_notes"`
	Dependencies      []Dependency           `json:"dependencies"`
	ScanReportID      string                 `json:"scan_report_id,omitempty"`
	ArchivePath       string                 `json:"archive_path,omitempty"`
	Deprecated        bool                   `json:"deprecated,omitempty"`
	DeprecationReason string                 `json:"deprecation_reason,omitempty"`
	SourceType        string                 `json:"source_type,omitempty"`
	GitHubReleaseID   int64                  `json:"github_release_id,omitempty"`
	GitHubAssetID     int64                  `json:"github_asset_id,omitempty"`
	GitHubSource      *VersionSourceLocation `json:"github_source,omitempty"`
	// PlatformAssets lists the per-platform files of this version. It replaces
	// the version-wide SHA256/SizeBytes as the download authority; a nil slice
	// keeps the single-file behaviour every existing version relies on.
	PlatformAssets []PlatformAssetRule `json:"platform_assets,omitempty"`
}

func (v Version) SanitizeForClient() Version {
	v.GitHubSource = nil
	v.ArchivePath = ""
	if len(v.PlatformAssets) > 0 {
		// Clone before clearing: the slice header is shared with the catalog (and
		// with any other copy of this version), so writing through it would erase
		// the server-side paths of a record that was only meant to be projected
		// for a client.
		v.PlatformAssets = slices.Clone(v.PlatformAssets)
		for i := range v.PlatformAssets {
			// Local file locations are server-side bookkeeping, like ArchivePath.
			v.PlatformAssets[i].ArchivePath = ""
		}
	}
	return v
}

// platformFiles returns the per-platform rules in the fixed platform order.
func (v Version) platformFiles() []PlatformAssetRule {
	if len(v.PlatformAssets) == 0 {
		return nil
	}
	out := slices.Clone(v.PlatformAssets)
	slices.SortFunc(out, func(a, b PlatformAssetRule) int {
		return platformOrder(a.Platform) - platformOrder(b.Platform)
	})
	return out
}

// platformOrder indexes a platform in SupportedPlatforms; an unknown platform
// sorts last so a hand-edited catalog never lands at the front.
func platformOrder(platform string) int {
	if index := slices.Index(SupportedPlatforms, platform); index >= 0 {
		return index
	}
	return len(SupportedPlatforms)
}

// summaryScanReportID is the one platform report a version summary points at: it
// is the first supported platform the version actually ships, i.e. exactly what
// a platform-less download resolves to. Both the upload path and the GitHub
// import go through here, so the summary never claims a report that belongs to a
// platform the descriptor would not serve.
func (v Version) summaryScanReportID() string {
	if len(v.PlatformAssets) == 0 {
		return "scan_" + v.ID
	}
	return scanReportKey(v.ID, v.platformFiles()[0].Platform)
}

// hasLocalArchive reports whether at least one ZIP of this version exists on
// this server, whichever shape the version takes.
func (v Version) hasLocalArchive() bool {
	if v.ArchivePath != "" {
		return true
	}
	for _, file := range v.PlatformAssets {
		if file.ArchivePath != "" {
			return true
		}
	}
	return false
}

// archivePaths lists every stored ZIP of this version, for cleanup after a
// retired or deleted version. The same helper serves every caller so no delete
// path can forget the per-platform files.
func (v Version) archivePaths() []string {
	paths := []string{}
	if v.ArchivePath != "" {
		paths = append(paths, v.ArchivePath)
	}
	for _, file := range v.PlatformAssets {
		if file.ArchivePath != "" {
			paths = append(paths, file.ArchivePath)
		}
	}
	return paths
}

func (s Submission) SanitizeForClient() Submission {
	if s.VersionSnapshot != nil {
		san := s.VersionSnapshot.SanitizeForClient()
		s.VersionSnapshot = &san
	}
	return s
}

type VersionSourceLocation struct {
	Owner       string `json:"owner"`
	Repo        string `json:"repo"`
	ReleaseID   int64  `json:"release_id"`
	AssetID     int64  `json:"asset_id"`
	FileName    string `json:"file_name"`
	DownloadURL string `json:"download_url"`
}
type Mod struct {
	DownloadAttempts        int64         `json:"download_attempts"`
	ClientReportedDownloads int64         `json:"client_reported_downloads"`
	ID                      string        `json:"id"`
	Title                   string        `json:"title"`
	Summary                 LocalizedText `json:"summary,omitempty"`
	Description             LocalizedText `json:"description,omitempty"`
	Author                  Author        `json:"author"`
	Category                string        `json:"category"`
	Tags                    []string      `json:"tags"`
	SupportedPlatforms      []string      `json:"supported_platforms"`
	MASVersionRange         string        `json:"mas_version_range"`
	LatestVersionID         string        `json:"latest_version_id"`
	LatestVersion           string        `json:"latest_version"`
	SizeBytes               int64         `json:"size_bytes"`
	SHA256                  string        `json:"sha256"`
	DownloadsCount          int64         `json:"downloads_count"`
	CreatedAt               *time.Time    `json:"created_at,omitempty"`
	ImagePaths              []string      `json:"image_paths,omitempty"`
	Unpublished             bool          `json:"unpublished,omitempty"`
	SourceType              string        `json:"source_type,omitempty"`
	GitHubOwner             string        `json:"github_owner,omitempty"`
	GitHubRepo              string        `json:"github_repo,omitempty"`
	GitHubAssetRegex        string        `json:"github_asset_regex,omitempty"`
	GitHubSourceCode        bool          `json:"github_source_code,omitempty"`
	// GitHubPlatformAssets switches GitHub discovery to per-platform release
	// assets. Each listed platform is matched by its own regex on every release;
	// an empty list keeps the single-file rule (github_asset_regex).
	GitHubPlatformAssets []GitHubPlatformRule `json:"github_platform_assets,omitempty"`
	GitHubLastSyncAt        *time.Time `json:"github_last_sync_at,omitempty"`
	GitHubLastSyncError     string     `json:"github_last_sync_error,omitempty"`
	GitHubLastReleaseID     int64      `json:"github_last_release_id,omitempty"`
	GitHubETag              string     `json:"github_etag,omitempty"`
	GitHubBackoffUntil      *time.Time `json:"github_backoff_until,omitempty"`
	// GitHubReleaseFailures remembers the release assets whose import failed for
	// a reason those exact bytes always reproduce, so the sweep skips them
	// instead of downloading them again on every window.
	GitHubReleaseFailures []GitHubReleaseFailure `json:"github_release_failures,omitempty"`
	// GitHubVersionCheckedAt is when the hub last compared this mod's published
	// latest version against the version the repository announces. It is the
	// slow self-check clock, deliberately separate from github_last_sync_at:
	// refreshing that one must not postpone the next version comparison.
	GitHubVersionCheckedAt *time.Time `json:"github_version_checked_at,omitempty"`
	// GitHubVersionSeen is the announced version the last comparison observed,
	// recorded so a repository that keeps announcing the same version is not
	// re-read every window. A different value is what marks the mod stale.
	GitHubVersionSeen string `json:"github_version_seen,omitempty"`
}

func (m Mod) GetSourceType() string {
	if m.SourceType == "" {
		return "local"
	}
	return m.SourceType
}

var githubOwnerRegex = regexp.MustCompile(`^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$`)
var githubRepoRegex = regexp.MustCompile(`^[a-zA-Z0-9_.-]+$`)

// sourceConfigInput is the author-supplied description of where a mod's
// versions come from.
type sourceConfigInput struct {
	SourceType   string
	Owner        string
	Repo         string
	AssetRegex   string
	SourceCode   bool
	PlatformMode bool
	PlatformRules []GitHubPlatformRule
}

func validateSourceConfig(in sourceConfigInput) error {
	switch in.SourceType {
	case "", "local":
		return nil
	case "github_releases":
		owner := strings.TrimSpace(in.Owner)
		repo := strings.TrimSpace(in.Repo)
		if owner == "" || repo == "" {
			return errors.New("github_owner and github_repo are required for github_releases source")
		}
		if !githubOwnerRegex.MatchString(owner) {
			return errors.New("invalid github_owner format")
		}
		if !githubRepoRegex.MatchString(repo) {
			return errors.New("invalid github_repo format")
		}
		// Per-platform discovery replaces the single-file rule entirely: every
		// platform declares its own matcher, so the shared regex is not used.
		if in.PlatformMode {
			rules, err := normalizePlatformRules(in.PlatformRules)
			if err != nil {
				return err
			}
			if len(rules) == 0 {
				return ErrPlatformRulesRequired
			}
			for _, rule := range rules {
				if rule.Regex == "" && !rule.SourceCode {
					return fmt.Errorf("%s requires an asset regex or the source code fallback", rule.Platform)
				}
			}
			return nil
		}
		assetRegex := strings.TrimSpace(in.AssetRegex)
		if assetRegex == "" && !in.SourceCode {
			return errors.New("github_releases source requires either github_asset_regex or github_source_code to be enabled")
		}
		if assetRegex != "" {
			if _, err := regexp.Compile(assetRegex); err != nil {
				return fmt.Errorf("invalid github_asset_regex: %w", err)
			}
		}
		return nil
	default:
		return fmt.Errorf("unsupported source_type: %s", in.SourceType)
	}
}

func cleanPublicMod(m Mod) Mod {
	cp := m
	cp.GitHubLastSyncAt = nil
	cp.GitHubLastSyncError = ""
	cp.GitHubLastReleaseID = 0
	cp.GitHubBackoffUntil = nil
	cp.GitHubETag = ""
	cp.GitHubReleaseFailures = nil
	return cp
}

// githubTokenSecret is the persisted form of the GitHub API token. Value holds
// ciphertext when Encrypted is true and plaintext otherwise, so an operator who
// has not configured SUBMODHUB_DELIVERY_MASTER_KEY can still use the feature —
// the settings API reports which state is in effect.
type githubTokenSecret struct {
	Value     string `json:"value"`
	Encrypted bool   `json:"encrypted"`
}

// defaultGitHubSyncMaxAge is how long a GitHub-backed mod may go unchecked. The
// same number drives both the passive refresh (someone opens the mod) and the
// background sweep (nobody does), so an idle catalog still catches up.
const defaultGitHubSyncMaxAge = 60 * time.Minute

// maxGitHubSyncMaxAge keeps a typo from parking the refresh for years.
const maxGitHubSyncMaxAge = 30 * 24 * time.Hour

type SiteSettings struct {
	GitHubProxyTemplate string             `json:"github_proxy_template"`
	GitHubToken         *githubTokenSecret `json:"github_token,omitempty"`
	// GitHubSyncMaxAge is how stale a mod may get before it is checked again, as
	// a Go duration string. Empty means "use defaultGitHubSyncMaxAge"; "0"
	// disables automatic refresh entirely.
	GitHubSyncMaxAge string `json:"github_sync_max_age,omitempty"`
	// MinClientVersion is the oldest client build this deployment still serves.
	// It is a canonical "x.y.z" string, and empty means "no forced update". A
	// client below it must update before it is allowed to render: the client
	// compares this value with its own build version at startup and shows a
	// blocking window instead of a UI a newer API can no longer drive.
	MinClientVersion string `json:"min_client_version,omitempty"`
	// SuggestClientVersion is the explicit version a client should update to: a
	// client below it is shown the normal self-update flow with a "suggested"
	// banner. It never blocks anything — unlike MinClientVersion, the client is
	// assumed to still work.
	SuggestClientVersion string `json:"suggest_client_version,omitempty"`
	// SuggestLag{Major,Minor,Patch} describe how far behind this server a client
	// may fall before the same suggestion appears, counted in whole major /
	// minor / patch steps against the running server version. A zero value
	// disables that dimension, and all three zero means "no lag rule". They are
	// only consulted when SuggestClientVersion is empty: an explicit floor wins.
	SuggestLagMajor int `json:"suggest_lag_major,omitempty"`
	SuggestLagMinor int `json:"suggest_lag_minor,omitempty"`
	SuggestLagPatch int `json:"suggest_lag_patch,omitempty"`
	// TagCatalog is the authoritative tag list: main tags with optional children.
	// The field has no omitempty on purpose — nil means "not configured yet" and
	// falls back to defaultTagCatalog, while an empty slice is a deliberate (and,
	// on write, rejected) empty catalog.
	TagCatalog []TagGroup `json:"tag_catalog"`
	// I18nOverrides is the admin's runtime replacement for web UI dictionary
	// entries. The dictionary itself stays in the frontend bundle (it is the
	// baseline); this map only holds the keys somebody deliberately changed, so a
	// release that adds strings is unaffected. nil means "no overrides at all".
	I18nOverrides I18nOverrides `json:"i18n_overrides,omitempty"`
	Revision      uint64        `json:"revision"`
}

type SettingsAuditEvent struct {
	ActorID          string    `json:"actor_id"`
	At               time.Time `json:"at"`
	PreviousTemplate string    `json:"previous_template"`
	NewTemplate      string    `json:"new_template"`
	TokenChanged     bool      `json:"token_changed,omitempty"`
	// TagsChanged records a tag-catalog edit; PrunedModTags is how many mods lost
	// a tag that no longer exists in the new catalog.
	TagsChanged   bool `json:"tags_changed,omitempty"`
	PrunedModTags int  `json:"pruned_mod_tags,omitempty"`
	// MinClientVersionChanged records a forced-update threshold edit. Both sides
	// are repeated because "when did we start blocking old clients" is a question
	// only the audit trail can answer once the value moves again.
	MinClientVersionChanged  bool   `json:"min_client_version_changed,omitempty"`
	PreviousMinClientVersion string `json:"previous_min_client_version,omitempty"`
	NewMinClientVersion      string `json:"new_min_client_version,omitempty"`
	// SuggestChanged records an edit to the non-blocking suggestion policy. The
	// new values are kept as two short strings so the event stays readable: the
	// lag triple is meaningless without all three numbers.
	SuggestChanged    bool   `json:"suggest_changed,omitempty"`
	NewSuggestVersion string `json:"new_suggest_version,omitempty"`
	NewSuggestLag     string `json:"new_suggest_lag,omitempty"`
	// I18nChanged records a UI-copy edit: how many dictionary keys the request
	// touched and how many overrides remain afterwards.
	I18nChanged    bool   `json:"i18n_changed,omitempty"`
	I18nEditCount  int    `json:"i18n_edit_count,omitempty"`
	I18nOverrideNo int    `json:"i18n_override_count,omitempty"`
	Revision       uint64 `json:"revision"`
}

type Catalog struct {
	AppAssetMirrors []AppAssetMirror            `json:"app_asset_mirrors,omitempty"`
	ArchiveMirrors  []ArchiveMirror             `json:"archive_mirrors,omitempty"`
	DeliveryNodes   []DeliveryNode              `json:"delivery_nodes,omitempty"`
	Mods           []Mod                        `json:"mods"`
	Versions       map[string]Version           `json:"versions"`
	Submissions    []Submission                 `json:"submissions,omitempty"`
	ReviewAudit    []ReviewAuditEvent           `json:"review_audit,omitempty"`
	ScanReports    map[string]packagezip.Report `json:"scan_reports,omitempty"`
	RoleGrants     map[string][]string          `json:"role_grants,omitempty"`
	RoleAudit      []RoleAuditEvent             `json:"role_audit,omitempty"`
	Settings       SiteSettings                 `json:"settings"`
	SettingsAudit  []SettingsAuditEvent         `json:"settings_audit,omitempty"`
}

const maxModImageSize = 10 << 20

// defaultMaxArchiveSize is the built-in ceiling for one mod archive: upload,
// GitHub release sync, relay download and the size check on already-stored
// versions all read the same effective value (Store.archiveLimit), which
// SUBMODHUB_MAX_ARCHIVE_SIZE overrides per deployment. 1 GiB is the product
// default because the largest real packages are hundreds of megabytes.
//
// Anything that has to hold a whole archive must be sized for the configured
// value, not for this default:
//
//   - deploy/compose.yaml mounts /tmp for the download temp file
//     (github.Client.DownloadToTemp); tmpfs must be at least
//     download concurrency (2) × the configured limit, plus slack.
//   - the ZIP scan budget is derived from the limit (archiveScanLimits).
//   - the GitHub client's own hard ceiling follows the configured limit.
const defaultMaxArchiveSize int64 = 1 << 30

// minArchiveSize is the floor accepted from configuration; below it the value is
// a typo (or a unit mistake) rather than a policy.
const minArchiveSize int64 = 1 << 20

var (
	// errArchiveRejected marks an archive whose bytes can never be stored or
	// scanned as-is. The verdict belongs to those bytes, not to this attempt, so
	// a sync can record it against the source asset and stop fetching it.
	errArchiveRejected = errors.New("archive rejected")
	// errImportHashMismatch marks an archive that does not match the hash its
	// source declared for it; the same download reproduces the same mismatch.
	errImportHashMismatch = errors.New("download_hash_mismatch")
)

type ReviewAuditEvent struct {
	ID          string         `json:"id"`
	Timestamp   time.Time      `json:"timestamp"`
	ActorID     string         `json:"actor_id"`
	ActorName   string         `json:"actor_name"`
	ActorRole   string         `json:"actor_role"`
	Action      string         `json:"action"`
	TargetType  string         `json:"target_type"`
	TargetID    string         `json:"target_id"`
	TargetLabel string         `json:"target_label"`
	Reason      string         `json:"reason"`
	Details     map[string]any `json:"details,omitempty"`
}
type Submission struct {
	ID                 string             `json:"id"`
	ModID              string             `json:"mod_id"`
	VersionID          string             `json:"version_id"`
	AuthorID           string             `json:"author_id"`
	State              string             `json:"state"`
	MarkLatest         *bool              `json:"mark_latest,omitempty"`
	ReviewerID         string             `json:"reviewer_id,omitempty"`
	Reason             string             `json:"reason,omitempty"`
	CreatedAt          time.Time          `json:"created_at"`
	DecidedAt          *time.Time         `json:"decided_at,omitempty"`
	PublishedAt        *time.Time         `json:"published_at,omitempty"`
	VersionSnapshot    *Version           `json:"version_snapshot,omitempty"`
	ScanReportSnapshot *packagezip.Report `json:"scan_report_snapshot,omitempty"`
}
type RoleAuditEvent struct {
	ActorID  string    `json:"actor_id"`
	TargetID string    `json:"target_id"`
	Roles    []string  `json:"roles"`
	At       time.Time `json:"at"`
}
type Store struct {
	receipts        receiptRuntime
	deliveryRuntime deliveryRuntime
	DeliverySecrets *delivery.Secrets
	mu              sync.RWMutex
	// uploadMu serializes resumable-upload session mutation (append, complete,
	// abort). Sessions live on disk, so it guards the read-modify-write of one
	// offset, not an in-memory index.
	uploadMu        sync.Mutex
	Catalog         Catalog
	DataDir         string
	UploadToken     string
	AutoPublish     bool
	TestMode        bool
	TestUsername    string
	TestPassword    string
	// MaxArchiveSize is this process's per-archive ceiling; zero means
	// defaultMaxArchiveSize. cmd/server sets it from SUBMODHUB_MAX_ARCHIVE_SIZE.
	MaxArchiveSize int64
	DB              *sql.DB
	Flarum          *auth.FlarumClient
	AdminGroupIDs   map[string]bool
	sessions        map[string]authSession
	GitHubClient    *github.Client
	// GitHubSyncMaxAge is the single staleness window for GitHub-backed mods:
	// a mod older than this is refreshed whether it is looked at (passive
	// refresh) or swept up by the background loop. Zero disables both.
	GitHubSyncMaxAge time.Duration
	// GitHubSyncMaxAgeOverride is set when GITHUB_SYNC_MAX_AGE pins the
	// deployment. Settings changes must not pretend to change the effective
	// runtime value while that override is active.
	GitHubSyncMaxAgeOverride *time.Duration
	gitHubBackoffUntil       time.Time
	// githubUsage counts the API requests this process sent with the installed
	// token so the settings page can report that token's hourly usage. The zero
	// value is ready to use.
	githubUsage       githubUsageTracker
	simultaneousSyncs map[string]bool
	syncStopChan      chan struct{}
	syncDoneChan      chan struct{}
	syncCloseOnce     sync.Once
	downloadSem       chan struct{}
	// AppReleaseRepoOwner/Name override the published app repository. They are
	// read-only after construction and exist so tests can point at a fake
	// GitHub; production uses internal/version's release coordinates.
	AppReleaseRepoOwner string
	AppReleaseRepoName  string
	appRelease          appReleaseState
}

func NewStore(dataDir string, initial Catalog) (*Store, error) {
	return newStore(dataDir, initial, true)
}

func newArchiveStore(dataDir string, initial Catalog) (*Store, error) {
	return newStore(dataDir, initial, false)
}

func newStore(dataDir string, initial Catalog, loadLocalCatalog bool) (*Store, error) {
	if dataDir == "" {
		dataDir = "./data"
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "archives"), 0o750); err != nil {
		return nil, err
	}
	s := &Store{Catalog: initial, DataDir: dataDir, MaxArchiveSize: defaultMaxArchiveSize, GitHubSyncMaxAge: defaultGitHubSyncMaxAge, sessions: map[string]authSession{}, simultaneousSyncs: map[string]bool{}, downloadSem: make(chan struct{}, 2)}
	if loadLocalCatalog {
		if b, err := os.ReadFile(filepath.Join(dataDir, "catalog.json")); err == nil {
			if decodeErr := json.Unmarshal(b, &s.Catalog); decodeErr != nil {
				return nil, errors.New("invalid catalog.json: " + decodeErr.Error() + tagCatalogMigrationHint)
			}
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	if s.Catalog.Versions == nil {
		s.Catalog.Versions = map[string]Version{}
	}
	for id, v := range s.Catalog.Versions {
		if v.ArchivePath != "" {
			v.ArchivePath = filepath.Join(dataDir, "archives", filepath.Base(v.ArchivePath))
		}
		// Per-platform paths are rewritten the same way: the catalog stores an
		// absolute path, and the data directory may differ between deployments.
		for i := range v.PlatformAssets {
			if v.PlatformAssets[i].ArchivePath != "" {
				v.PlatformAssets[i].ArchivePath = filepath.Join(dataDir, "archives", filepath.Base(v.PlatformAssets[i].ArchivePath))
			}
		}
		s.Catalog.Versions[id] = v
	}
	s.GitHubSyncMaxAge = resolveGitHubSyncMaxAge(s.Catalog.Settings.GitHubSyncMaxAge)
	return s, nil
}
// catalogWriteTimeout bounds one catalog-snapshot write. saveLocked() runs while
// holding the store write lock, so a database that stalls (disk wait, lost
// connection, pool exhaustion) would otherwise hold that lock for as long as the
// I/O hangs — and every reader, including GET /api/v1/admin/settings and the
// session lookup, queues behind it for the same unbounded time. The deadline
// turns that into a normal save failure: the caller reverts its change and the
// lock is released.
const catalogWriteTimeout = 15 * time.Second

func (s *Store) saveLocked() error {
	b, err := json.MarshalIndent(s.Catalog, "", "  ")
	if err != nil {
		return err
	}
	if s.DB != nil {
		ctx, cancel := context.WithTimeout(context.Background(), catalogWriteTimeout)
		defer cancel()
		_, err = s.DB.ExecContext(ctx, "INSERT INTO catalog_snapshot (id, document) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET document = EXCLUDED.document", b)
		return err
	}
	tmp := filepath.Join(s.DataDir, "catalog.json.tmp")
	if err = os.WriteFile(tmp, b, 0o640); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(s.DataDir, "catalog.json"))
}
func New(c Catalog) http.Handler {
	s, err := NewStore("./data", c)
	if err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { writeError(w, 500, "storage_error", err.Error()) })
	}
	return NewStoreHandler(s)
}
func NewStoreHandler(s *Store) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		status := map[string]any{"status": "ok", "version": version.Version}
		if diag := s.GetGitHubSyncDiagnostics(); diag != nil {
			status["github_sync"] = diag
		}
		writeJSON(w, 200, status)
	})
	mux.HandleFunc("/api/v1/version", s.versionInfo)
	mux.HandleFunc("/api/v1/app-update", s.appUpdateDescriptor)
	mux.HandleFunc("/api/v1/client-policy", s.clientPolicy)
	mux.HandleFunc("/api/v1/source-policy", s.publicSourcePolicy)
	mux.HandleFunc("/api/v1/tags", s.publicTagCatalog)
	mux.HandleFunc("/api/v1/i18n", s.handlePublicI18n)
	mux.HandleFunc("/api/v1/mods", s.listMods)
	mux.HandleFunc("/api/v1/registrations/match", s.handleMatchRegistrations)
	mux.HandleFunc("/api/v1/session", s.session)
	mux.HandleFunc("/api/v1/auth/flarum/login", s.loginFlarum)
	mux.HandleFunc("/api/v1/auth/logout", s.logout)
	mux.HandleFunc("/api/v1/admin/users/", s.updateUserRoles)
	mux.HandleFunc("/api/v1/admin/download-nodes", s.handleDeliveryNodes)
	mux.HandleFunc("/api/v1/admin/download-nodes/", s.handleDeliveryNodes)
	mux.HandleFunc("/api/v1/admin/settings", s.handleAdminSettings)
	mux.HandleFunc("/api/v1/admin/i18n", s.handleAdminI18n)
	mux.HandleFunc("/api/v1/admin/settings/export", s.handleAdminSettingsExport)
	mux.HandleFunc("/api/v1/admin/settings/import", s.handleAdminSettingsImport)
	mux.HandleFunc("/api/v1/admin/settings/github-proxy/test", s.handleAdminSettingsTestGitHubProxy)
	mux.HandleFunc("/api/v1/author/mods", s.authorMods)
	mux.HandleFunc("/api/v1/author/workflow-template", s.authorWorkflowTemplate)
	mux.HandleFunc("/api/v1/author/mods/", s.authorModResource)
	mux.HandleFunc("/api/v1/author/versions/", s.authorVersionResource)
	mux.HandleFunc("/api/v1/author/submissions", s.authorSubmissions)
	mux.HandleFunc("/api/v1/review/submissions", s.reviewSubmissions)
	mux.HandleFunc("/api/v1/review/audit", s.reviewAudit)
	mux.HandleFunc("/api/v1/review/submissions/", s.reviewSubmissionResource)
	mux.HandleFunc("/api/v1/github-release-notify", s.githubReleaseNotify)
	mux.HandleFunc("/api/v1/mods/", s.modResource)
	mux.HandleFunc("/api/v1/spritepacks/", s.spritepackResource)
	mux.HandleFunc("/api/v1/versions/", s.downloadDescriptor)
	mux.HandleFunc("/api/v1/archives/", s.downloadArchive)
	mux.HandleFunc("/api/v1/images/", s.downloadImage)
	return withCORS(mux)
}

func (s *Store) requireRole(w http.ResponseWriter, r *http.Request, role string) (authSession, bool) {
	session, ok := s.readSession(r)
	if !ok {
		writeError(w, 401, "unauthenticated", "login required")
		return authSession{}, false
	}
	roles := s.effectiveRoles(session)
	if !containsRole(roles, role) && !containsRole(roles, "admin") {
		writeError(w, 403, "forbidden", role+" role required")
		return authSession{}, false
	}
	return session, true
}

func (s *Store) requireSession(w http.ResponseWriter, r *http.Request) (authSession, bool) {
	session, ok := s.readSession(r)
	if !ok {
		writeError(w, 401, "unauthenticated", "login required")
	}
	return session, ok
}

func (s *Store) authorMods(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if r.Method == http.MethodGet {
		s.authorModPage(w, r, session.User.ID)
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	var req struct {
		Title              string        `json:"title"`
		Summary            LocalizedText `json:"summary"`
		Description        LocalizedText `json:"description"`
		AuthorDisplayName  string        `json:"author_display_name"`
		Category           string        `json:"category"`
		Tags               []string      `json:"tags"`
		SupportedPlatforms []string      `json:"supported_platforms"`
		MASVersionRange    string        `json:"mas_version_range"`
		SourceType         string        `json:"source_type"`
		GitHubOwner        string        `json:"github_owner"`
		GitHubRepo         string        `json:"github_repo"`
		GitHubAssetRegex   string        `json:"github_asset_regex"`
		GitHubSourceCode   bool          `json:"github_source_code"`
		// A non-nil list switches this source to per-platform discovery; nil or
		// empty keeps the single-file rule.
		GitHubPlatformAssets []GitHubPlatformRule `json:"github_platform_assets"`
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || strings.TrimSpace(req.Title) == "" || (req.Category != "submod" && req.Category != "spritepack") {
		writeError(w, 400, "validation_failed", "title and category are required")
		return
	}
	summary, err := normalizeLocalizedText("invalid_language", "摘要", req.Summary)
	if err != nil {
		writeError(w, 400, "invalid_language", err.Error())
		return
	}
	description, err := normalizeLocalizedText("invalid_language", "简介", req.Description)
	if err != nil {
		writeError(w, 400, "invalid_language", err.Error())
		return
	}
	if err := validateSourceConfig(sourceConfigInput{
		SourceType:    req.SourceType,
		Owner:         req.GitHubOwner,
		Repo:          req.GitHubRepo,
		AssetRegex:    req.GitHubAssetRegex,
		SourceCode:    req.GitHubSourceCode,
		PlatformMode:  len(req.GitHubPlatformAssets) > 0,
		PlatformRules: req.GitHubPlatformAssets,
	}); err != nil {
		writeError(w, 400, "validation_failed", err.Error())
		return
	}
	// Tags are picked from the site catalog only: unknown names and empty
	// selections are rejected here so no write path can store a free-form tag.
	tags, err := normalizeModTags(req.Tags, s.tagCatalog())
	if err != nil {
		writeTagError(w, err)
		return
	}
	id, err := randomToken()
	if err != nil {
		writeError(w, 500, "storage_error", "could not create draft")
		return
	}
	id = "mod_" + id[:12]
	authorDisplayName := strings.TrimSpace(req.AuthorDisplayName)
	if authorDisplayName == "" {
		authorDisplayName = session.User.DisplayName
	}
	srcType := req.SourceType
	if srcType == "" {
		srcType = "local"
	}
	// The catalog and both publish gates read supported_platforms as a
	// non-empty canonical subset of SupportedPlatforms, so a local draft either
	// declares one (validated here) or falls back to the historical all-platform
	// default when the field is absent. GitHub sources derive it from their
	// platform rules below.
	platforms := slices.Clone(SupportedPlatforms)
	if srcType != "github_releases" && req.SupportedPlatforms != nil {
		normalized, err := normalizeDeclaredPlatforms(req.SupportedPlatforms)
		if err != nil {
			writeError(w, 400, "validation_failed", err.Error())
			return
		}
		platforms = normalized
	}
	// The creation timestamp is the mod's own sort key; it never tracks version
	// activity, so a strict creation order stays available to list consumers.
	createdAt := time.Now().UTC()
	mod := Mod{
		ID:                 id,
		Title:              strings.TrimSpace(req.Title),
		Summary:            summary,
		Description:        description,
		Author:             Author{ID: session.User.ID, DisplayName: authorDisplayName},
		Category:           req.Category,
		Tags:               tags,
		SupportedPlatforms: platforms,
		MASVersionRange:    req.MASVersionRange,
		CreatedAt:          &createdAt,
		SourceType:         srcType,
		GitHubOwner:        strings.TrimSpace(req.GitHubOwner),
		GitHubRepo:         strings.TrimSpace(req.GitHubRepo),
		GitHubAssetRegex:   strings.TrimSpace(req.GitHubAssetRegex),
		GitHubSourceCode:   req.GitHubSourceCode,
	}
	// Validation already normalized the rules; store the canonical order so the
	// workbench and the sync loop agree without re-sorting.
	if rules, err := normalizePlatformRules(req.GitHubPlatformAssets); err == nil {
		mod.GitHubPlatformAssets = rules
	}
	// The source configuration, not the request body, owns the platform set for
	// GitHub mods: a split config lists exactly its configured platforms, while
	// a shared file serves all of them.
	mod.SupportedPlatforms = mod.effectiveSupportedPlatforms()
	s.mu.Lock()
	s.Catalog.Mods = append(s.Catalog.Mods, mod)
	if err := s.saveLocked(); err != nil {
		s.mu.Unlock()
		writeError(w, 500, "storage_error", "draft was not saved")
		return
	}
	s.mu.Unlock()
	writeJSON(w, 201, mod)
}

func (s *Store) authorVersionResource(w http.ResponseWriter, r *http.Request) {
	if s.isUploadSessionPath(r.URL.Path) {
		s.uploadSessions(w, r)
		return
	}
	if strings.HasSuffix(strings.TrimSuffix(r.URL.Path, "/"), "/archive") || strings.HasSuffix(strings.TrimSuffix(r.URL.Path, "/"), "/images") {
		s.uploadArchive(w, r)
		return
	}
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/author/versions/"), "/"), "/")
	if len(parts) == 1 && r.Method == http.MethodDelete {
		versionID := parts[0]
		isAdmin := containsRole(s.effectiveRoles(session), "admin")
		s.mu.Lock()
		v, exists := s.Catalog.Versions[versionID]
		owned := false
		for _, m := range s.Catalog.Mods {
			if m.ID == v.ModID && m.Author.ID == session.User.ID {
				owned = true
				break
			}
		}
		if !owned && !isAdmin {
			s.mu.Unlock()
			writeError(w, 403, "forbidden", "administrator or author permission required")
			return
		}
		if !exists {
			s.mu.Unlock()
			writeError(w, 404, "not_found", "version was not found")
			return
		}
		for _, m := range s.Catalog.Mods {
			if m.LatestVersionID == versionID {
				s.mu.Unlock()
				writeError(w, 409, "current_version", "current catalog version cannot be deleted")
				return
			}
		}
		delete(s.Catalog.Versions, versionID)
		for i := range s.Catalog.Submissions {
			if s.Catalog.Submissions[i].VersionID == versionID {
				s.Catalog.Submissions[i].State = "deleted"
			}
		}
		for _, stale := range v.archivePaths() {
			_ = os.Remove(stale)
		}
		for _, key := range v.scanReportKeys() {
			delete(s.Catalog.ScanReports, key)
		}
		if err := s.saveLocked(); err != nil {
			s.mu.Unlock()
			writeError(w, 500, "storage_error", "version deletion was not saved")
			return
		}
		s.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if len(parts) == 1 && r.Method == http.MethodPost && parts[0] == "" {
		writeError(w, 404, "not_found", "version endpoint was not found")
		return
	}
	if len(parts) == 1 && r.Method == http.MethodPost {
		modID := parts[0]
		_ = modID
		writeError(w, 404, "not_found", "version endpoint was not found")
		return
	}
	if len(parts) != 2 {
		writeError(w, 404, "not_found", "version endpoint was not found")
		return
	}
	versionID, action := parts[0], parts[1]
	s.mu.RLock()
	version, exists := s.Catalog.Versions[versionID]
	var mod *Mod
	var declaredPlatforms []string
	for i := range s.Catalog.Mods {
		if s.Catalog.Mods[i].ID == version.ModID {
			mod = &s.Catalog.Mods[i]
			declaredPlatforms = slices.Clone(s.Catalog.Mods[i].SupportedPlatforms)
			break
		}
	}
	s.mu.RUnlock()
	if !exists || mod == nil || mod.Author.ID != session.User.ID {
		writeError(w, 404, "not_found", "version was not found")
		return
	}
	if action == "edit" && r.Method == http.MethodPatch {
		if version.State != "draft" && version.State != "uploaded" && version.State != "rejected" {
			writeError(w, 409, "immutable_version", "only draft, uploaded, or rejected versions can be edited")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 16384)
		var req struct {
			Version      string        `json:"version"`
			ReleaseNotes string        `json:"release_notes"`
			Dependencies *[]Dependency `json:"dependencies"`
		}
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil || (version.State != "draft" && strings.TrimSpace(req.Version) == "") {
			writeError(w, 400, "validation_failed", "uploaded or rejected version requires a version identifier")
			return
		}
		if version.SourceType == "github_releases" && strings.TrimSpace(req.Version) != "" && strings.TrimSpace(req.Version) != version.Version {
			writeError(w, http.StatusConflict, "github_source_managed", "cannot modify version tag of github-managed release")
			return
		}
		if req.Dependencies != nil {
			for _, dependency := range *req.Dependencies {
				if dependency.LinkedModID == "" {
					continue
				}
				valid := false
				for _, candidate := range s.Catalog.Mods {
					if candidate.ID == dependency.LinkedModID && candidate.ID != version.ModID {
						valid = true
						break
					}
				}
				if !valid {
					writeError(w, 400, "validation_failed", "linked dependency must be another catalog mod")
					return
				}
			}
		}
		s.mu.Lock()
		if version.State == "rejected" {
			for i := range s.Catalog.Submissions {
				if s.Catalog.Submissions[i].VersionID == versionID && s.Catalog.Submissions[i].State == "rejected" && s.Catalog.Submissions[i].VersionSnapshot == nil {
					original := version
					original.ArchivePath = ""
					original.PlatformAssets = slices.Clone(version.PlatformAssets)
					for j := range original.PlatformAssets {
						original.PlatformAssets[j].ArchivePath = ""
					}
					s.Catalog.Submissions[i].VersionSnapshot = &original
					if report, ok := s.Catalog.ScanReports[version.ScanReportID]; ok {
						originalReport := report
						s.Catalog.Submissions[i].ScanReportSnapshot = &originalReport
					}
				}
			}
		}
		version.Version = strings.TrimSpace(req.Version)
		if version.State == "draft" || version.State == "rejected" || version.SourceType == "github_releases" {
			version.ReleaseNotes = req.ReleaseNotes
		}
		if req.Dependencies != nil {
			version.Dependencies = *req.Dependencies
		}
		s.Catalog.Versions[version.ID] = version
		err := s.saveLocked()
		s.mu.Unlock()
		if err != nil {
			writeError(w, 500, "storage_error", "version edit was not saved")
			return
		}
		writeJSON(w, 200, version)
		return
	}
	if action == "submit" && r.Method == http.MethodPost {
		if strings.TrimSpace(version.Version) == "" {
			writeError(w, 400, "version_required", "enter a version identifier before submitting")
			return
		}
		if version.State != "uploaded" && version.State != "ready_for_review" {
			writeError(w, 409, "invalid_state", "version is not ready for review")
			return
		}
		if err := s.requireSubmittableArchives(version); err != nil {
			writeError(w, 409, "archive_required", err.Error())
			return
		}
		// The catalog advertises the mod's platforms, not this version's files: a
		// per-platform version that is missing one of them would go live with a
		// download that 404s on that platform.
		if missing := missingDeclaredPlatformArchives(version, declaredPlatforms); len(missing) > 0 {
			writeError(w, 409, "archive_required", fmt.Sprintf("upload the ZIP archive for %s before submitting for review: the mod publishes for %s", strings.Join(missing, ", "), strings.Join(declaredPlatforms, ", ")))
			return
		}
		if version.ScanReportID == "" {
			writeError(w, 409, "scan_required", "scan the ZIP archive before submitting for review")
			return
		}
		s.mu.RLock()
		_, hasReport := s.Catalog.ScanReports[version.ScanReportID]
		platformScanErr := s.requirePlatformScanReports(version)
		s.mu.RUnlock()
		if !hasReport {
			writeError(w, 409, "scan_required", "scan the ZIP archive before submitting for review")
			return
		}
		if platformScanErr != nil {
			writeError(w, 409, "scan_required", platformScanErr.Error())
			return
		}
		var req struct {
			MarkLatest *bool `json:"mark_latest"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, 400, "validation_failed", "invalid submission options")
			return
		}
		now := time.Now().UTC()
		subID, _ := randomToken()
		state := "ready_for_review"
		if s.AutoPublish {
			state = "published"
		}
		sub := Submission{ID: "sub_" + subID[:12], ModID: version.ModID, VersionID: version.ID, AuthorID: session.User.ID, State: state, MarkLatest: req.MarkLatest, CreatedAt: now}
		s.mu.Lock()
		version.State = state
		s.Catalog.Versions[versionID] = version
		if s.AutoPublish {
			for i := range s.Catalog.Mods {
				if s.Catalog.Mods[i].ID == version.ModID {
					if req.MarkLatest == nil || *req.MarkLatest || s.Catalog.Mods[i].LatestVersionID == "" {
						s.Catalog.Mods[i].LatestVersionID = version.ID
					}
				}
			}
			sub.PublishedAt = &now
		}
		s.Catalog.Submissions = append(s.Catalog.Submissions, sub)
		err := s.saveLocked()
		s.mu.Unlock()
		if err != nil {
			writeError(w, 500, "storage_error", "submission was not saved")
			return
		}
		writeJSON(w, 201, sub)
		return
	}
	writeError(w, 404, "not_found", "version action was not found")
}

func (s *Store) authorModResource(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/author/mods/"), "/"), "/")
	if len(parts) == 2 && parts[1] == "versions" && r.Method == http.MethodGet {
		s.authorVersionPage(w, r, session.User.ID, parts[0])
		return
	}
	if len(parts) == 2 && parts[1] == "images" {
		switch r.Method {
		case http.MethodDelete:
			s.clearModImages(w, r)
		case http.MethodPatch:
			s.reorderModImages(w, r)
		case http.MethodPost:
			s.uploadModImages(w, r)
		default:
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method is not supported")
		}
		return
	}
	if len(parts) == 2 && parts[1] == "source" && r.Method == http.MethodPatch {
		modID := parts[0]
		isAdmin := containsRole(s.effectiveRoles(session), "admin")
		s.mu.RLock()
		index := -1
		for i := range s.Catalog.Mods {
			if s.Catalog.Mods[i].ID == modID {
				index = i
				break
			}
		}
		if index < 0 {
			s.mu.RUnlock()
			writeError(w, 404, "not_found", "mod was not found")
			return
		}
		if s.Catalog.Mods[index].Author.ID != session.User.ID && !isAdmin {
			s.mu.RUnlock()
			writeError(w, 403, "forbidden", "administrator or author permission required")
			return
		}
		s.mu.RUnlock()
		r.Body = http.MaxBytesReader(w, r.Body, 16384)
		var req struct {
			SourceType       string `json:"source_type"`
			GitHubOwner      string `json:"github_owner"`
			GitHubRepo       string `json:"github_repo"`
			GitHubAssetRegex string `json:"github_asset_regex"`
			GitHubSourceCode bool   `json:"github_source_code"`
			GitHubPlatformAssets []GitHubPlatformRule `json:"github_platform_assets"`
		}
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil {
			writeError(w, 400, "validation_failed", "invalid source configuration body")
			return
		}
		if err := validateSourceConfig(sourceConfigInput{
			SourceType:    req.SourceType,
			Owner:         req.GitHubOwner,
			Repo:          req.GitHubRepo,
			AssetRegex:    req.GitHubAssetRegex,
			SourceCode:    req.GitHubSourceCode,
			PlatformMode:  len(req.GitHubPlatformAssets) > 0,
			PlatformRules: req.GitHubPlatformAssets,
		}); err != nil {
			writeError(w, 400, "validation_failed", err.Error())
			return
		}
		rules, _ := normalizePlatformRules(req.GitHubPlatformAssets)
		s.mu.Lock()
		index = -1
		for i := range s.Catalog.Mods {
			if s.Catalog.Mods[i].ID == modID {
				index = i
				break
			}
		}
		if index < 0 {
			s.mu.Unlock()
			writeError(w, 404, "not_found", "mod was not found")
			return
		}
		mod := &s.Catalog.Mods[index]
		srcType := req.SourceType
		if srcType == "" {
			srcType = "local"
		}
		if mod.GitHubOwner != strings.TrimSpace(req.GitHubOwner) || mod.GitHubRepo != strings.TrimSpace(req.GitHubRepo) || !slices.Equal(mod.GitHubPlatformAssets, rules) {
			mod.GitHubETag = ""
			mod.GitHubBackoffUntil = nil
		}
		mod.SourceType = srcType
		mod.GitHubOwner = strings.TrimSpace(req.GitHubOwner)
		mod.GitHubRepo = strings.TrimSpace(req.GitHubRepo)
		mod.GitHubAssetRegex = strings.TrimSpace(req.GitHubAssetRegex)
		mod.GitHubSourceCode = req.GitHubSourceCode
		mod.GitHubPlatformAssets = rules
		mod.SupportedPlatforms = mod.effectiveSupportedPlatforms()
		mod.GitHubLastSyncError = ""
		mod.GitHubBackoffUntil = nil
		if err := s.saveLocked(); err != nil {
			s.mu.Unlock()
			writeError(w, 500, "storage_error", "mod source was not saved")
			return
		}
		updated := *mod
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, updated)
		return
	}
	if len(parts) == 2 && parts[1] == "github-workflow" && r.Method == http.MethodGet {
		s.authorWorkflow(w, r, parts[0], session.User.ID, containsRole(s.effectiveRoles(session), "admin"))
		return
	}
	if len(parts) == 2 && parts[1] == "github-sync" && r.Method == http.MethodPost {
		modID := parts[0]
		isAdmin := containsRole(s.effectiveRoles(session), "admin")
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
		if mod.Author.ID != session.User.ID && !isAdmin {
			writeError(w, 403, "forbidden", "administrator or author permission required")
			return
		}
		if mod.GetSourceType() != "github_releases" {
			writeError(w, 400, "not_github_source", "mod is not configured for github_releases")
			return
		}
		summary, err := s.syncMod(r.Context(), modID, true)
		if err != nil {
			writeError(w, 500, "sync_failed", err.Error())
			return
		}
		writeJSON(w, http.StatusOK, summary)
		return
	}
	if len(parts) == 2 && parts[1] == "unpublish" && r.Method == http.MethodPost {
		modID := parts[0]
		isAdmin := containsRole(s.effectiveRoles(session), "admin")
		s.mu.Lock()
		for i := range s.Catalog.Mods {
			if s.Catalog.Mods[i].ID == modID && (s.Catalog.Mods[i].Author.ID == session.User.ID || isAdmin) {
				s.Catalog.Mods[i].Unpublished = true
				err := s.saveLocked()
				s.mu.Unlock()
				if err != nil {
					writeError(w, 500, "storage_error", "mod was not saved")
					return
				}
				writeJSON(w, 200, s.Catalog.Mods[i])
				return
			}
		}
		s.mu.Unlock()
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	if len(parts) == 1 && parts[0] != "" && r.Method == http.MethodDelete {
		modID := parts[0]
		isAdmin := containsRole(s.effectiveRoles(session), "admin")
		s.mu.Lock()
		for i := range s.Catalog.Mods {
			if s.Catalog.Mods[i].ID == modID && (s.Catalog.Mods[i].Author.ID == session.User.ID || isAdmin) {
				published := false
				for _, candidate := range s.Catalog.Versions {
					if candidate.ModID == modID && (candidate.State == "published" || candidate.State == "unpublished") {
						published = true
						break
					}
				}
				if published {
					s.mu.Unlock()
					writeError(w, 409, "mod_not_deletable", "published mod cannot be deleted")
					return
				}
				for _, v := range s.Catalog.Versions {
					if v.ModID == modID {
						for _, stale := range v.archivePaths() {
							_ = os.Remove(stale)
						}
						delete(s.Catalog.Versions, v.ID)
					}
				}
				if s.Catalog.Mods[i].ImagePaths != nil {
					for _, p := range s.Catalog.Mods[i].ImagePaths {
						_ = os.Remove(p)
					}
				}
				s.Catalog.Mods = append(s.Catalog.Mods[:i], s.Catalog.Mods[i+1:]...)
				if err := s.saveLocked(); err != nil {
					s.mu.Unlock()
					writeError(w, 500, "storage_error", "mod was not deleted")
					return
				}
				s.mu.Unlock()
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		s.mu.Unlock()
		writeError(w, 409, "mod_not_deletable", "published mod cannot be deleted")
		return
	}
	if len(parts) == 1 && parts[0] != "" && r.Method == http.MethodPatch {
		modID := parts[0]
		r.Body = http.MaxBytesReader(w, r.Body, 16384)
		var req struct {
			Title              string        `json:"title"`
			Summary            LocalizedText `json:"summary"`
			Description        LocalizedText `json:"description"`
			AuthorDisplayName  string        `json:"author_display_name"`
			Category           string        `json:"category"`
			Tags               []string      `json:"tags"`
			SupportedPlatforms []string      `json:"supported_platforms"`
			MASVersionRange    string        `json:"mas_version_range"`
			SourceType         *string       `json:"source_type"`
			GitHubOwner        *string       `json:"github_owner"`
			GitHubRepo         *string       `json:"github_repo"`
			GitHubAssetRegex   *string       `json:"github_asset_regex"`
			GitHubSourceCode   *bool         `json:"github_source_code"`
			// Omitted keeps the stored platform rules; an explicit list replaces
			// them, and an empty list returns to the single-file rule.
			GitHubPlatformAssets *[]GitHubPlatformRule `json:"github_platform_assets"`
		}
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil || strings.TrimSpace(req.Title) == "" || (req.Category != "submod" && req.Category != "spritepack") {
			writeError(w, 400, "validation_failed", "title and category are required")
			return
		}
		summary, err := normalizeLocalizedText("invalid_language", "摘要", req.Summary)
		if err != nil {
			writeError(w, 400, "invalid_language", err.Error())
			return
		}
		description, err := normalizeLocalizedText("invalid_language", "简介", req.Description)
		if err != nil {
			writeError(w, 400, "invalid_language", err.Error())
			return
		}
		isAdmin := containsRole(s.effectiveRoles(session), "admin")
		s.mu.Lock()
		index := -1
		for i := range s.Catalog.Mods {
			if s.Catalog.Mods[i].ID == modID {
				index = i
				break
			}
		}
		if index < 0 {
			s.mu.Unlock()
			writeError(w, 404, "not_found", "mod was not found")
			return
		}
		if s.Catalog.Mods[index].Author.ID != session.User.ID && !isAdmin {
			s.mu.Unlock()
			writeError(w, 403, "forbidden", "administrator or author permission required")
			return
		}
		// Tags are re-validated on every edit, against the catalog that is in
		// effect right now: an author cannot widen the catalog by editing a mod.
		tags, tagErr := normalizeModTags(req.Tags, s.effectiveTagCatalogLocked())
		if tagErr != nil {
			s.mu.Unlock()
			writeTagError(w, tagErr)
			return
		}
		mod := &s.Catalog.Mods[index]
		mod.Title = strings.TrimSpace(req.Title)
		mod.Summary = summary
		mod.Description = description
		if strings.TrimSpace(req.AuthorDisplayName) != "" {
			mod.Author.DisplayName = strings.TrimSpace(req.AuthorDisplayName)
		}
		mod.Category = req.Category
		mod.Tags = tags
		mod.MASVersionRange = req.MASVersionRange
		if req.SourceType != nil || req.GitHubOwner != nil || req.GitHubRepo != nil || req.GitHubAssetRegex != nil || req.GitHubSourceCode != nil || req.GitHubPlatformAssets != nil {
			newSourceType := mod.GetSourceType()
			if req.SourceType != nil {
				newSourceType = *req.SourceType
			}
			newOwner := mod.GitHubOwner
			if req.GitHubOwner != nil {
				newOwner = *req.GitHubOwner
			}
			newRepo := mod.GitHubRepo
			if req.GitHubRepo != nil {
				newRepo = *req.GitHubRepo
			}
			newRegex := mod.GitHubAssetRegex
			if req.GitHubAssetRegex != nil {
				newRegex = *req.GitHubAssetRegex
			}
			newSourceCode := mod.GitHubSourceCode
			if req.GitHubSourceCode != nil {
				newSourceCode = *req.GitHubSourceCode
			}
			newRules := mod.GitHubPlatformAssets
			if req.GitHubPlatformAssets != nil {
				newRules = *req.GitHubPlatformAssets
			}
			if err := validateSourceConfig(sourceConfigInput{
				SourceType:    newSourceType,
				Owner:         newOwner,
				Repo:          newRepo,
				AssetRegex:    newRegex,
				SourceCode:    newSourceCode,
				PlatformMode:  len(newRules) > 0,
				PlatformRules: newRules,
			}); err != nil {
				s.mu.Unlock()
				writeError(w, 400, "validation_failed", err.Error())
				return
			}
			normalizedRules, _ := normalizePlatformRules(newRules)
			// A different repository or different platform rules invalidate the
			// cached ETag: it belongs to the releases API listing for that exact
			// configuration.
			if mod.GitHubOwner != strings.TrimSpace(newOwner) || mod.GitHubRepo != strings.TrimSpace(newRepo) || !slices.Equal(mod.GitHubPlatformAssets, normalizedRules) {
				mod.GitHubETag = ""
			}
			mod.SourceType = newSourceType
			mod.GitHubOwner = strings.TrimSpace(newOwner)
			mod.GitHubRepo = strings.TrimSpace(newRepo)
			mod.GitHubAssetRegex = strings.TrimSpace(newRegex)
			mod.GitHubSourceCode = newSourceCode
			mod.GitHubPlatformAssets = normalizedRules
		}
		// A local mod's platform declaration is author data, so it is validated on
		// the way in; omitting the field keeps the stored set (metadata-only edit)
		// instead of silently wiping the mod's advertising. GitHub sources derive
		// the set from their rules below.
		if mod.GetSourceType() != "github_releases" && req.SupportedPlatforms != nil {
			platforms, err := normalizeDeclaredPlatforms(req.SupportedPlatforms)
			if err != nil {
				s.mu.Unlock()
				writeError(w, 400, "validation_failed", err.Error())
				return
			}
			mod.SupportedPlatforms = platforms
		}
		// Keep the advertised platform set derived even when this edit only
		// touched metadata, so a mod saved with one platform never keeps listing
		// the other one.
		mod.SupportedPlatforms = mod.effectiveSupportedPlatforms()
		if err := s.saveLocked(); err != nil {
			s.mu.Unlock()
			writeError(w, 500, "storage_error", "mod was not saved")
			return
		}
		updated := *mod
		s.mu.Unlock()
		writeJSON(w, http.StatusOK, updated)
		return
	}
	if len(parts) != 2 || parts[1] != "versions" || r.Method != http.MethodPost {
		writeError(w, 404, "not_found", "version endpoint was not found")
		return
	}
	modID := parts[0]
	s.mu.RLock()
	var mod *Mod
	for i := range s.Catalog.Mods {
		if s.Catalog.Mods[i].ID == modID {
			mod = &s.Catalog.Mods[i]
			break
		}
	}
	s.mu.RUnlock()
	if mod == nil || mod.Author.ID != session.User.ID {
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	if mod.GetSourceType() == "github_releases" {
		writeError(w, http.StatusConflict, "github_source_managed", "versions for this mod are managed by GitHub Releases")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	var req struct {
		Version      string       `json:"version"`
		ReleaseNotes string       `json:"release_notes"`
		Dependencies []Dependency `json:"dependencies"`
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil {
		writeError(w, 400, "validation_failed", "invalid version request")
		return
	}
	id, _ := randomToken()
	id = "ver_" + id[:12]
	now := time.Now().UTC()
	v := Version{ID: id, ModID: modID, Version: strings.TrimSpace(req.Version), CreatedAt: &now, State: "draft", ReleaseNotes: req.ReleaseNotes, Dependencies: req.Dependencies}
	s.mu.Lock()
	if s.Catalog.Versions == nil {
		s.Catalog.Versions = map[string]Version{}
	}
	s.Catalog.Versions[id] = v
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		writeError(w, 500, "storage_error", "version was not saved")
		return
	}
	writeJSON(w, 201, v)
}

func (s *Store) clearModImages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/author/mods/"), "/"), "/")
	if len(parts) != 2 || parts[1] != "images" {
		writeError(w, 404, "not_found", "image endpoint was not found")
		return
	}
	modID := parts[0]
	sess, ok := s.readSession(r)
	if !ok {
		writeError(w, 401, "unauthenticated", "login is required")
		return
	}
	isAdmin := containsRole(s.effectiveRoles(sess), "admin")
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.Catalog.Mods {
		if s.Catalog.Mods[i].ID == modID && (s.Catalog.Mods[i].Author.ID == sess.User.ID || isAdmin) {
			for _, p := range s.Catalog.Mods[i].ImagePaths {
				_ = os.Remove(p)
			}
			s.Catalog.Mods[i].ImagePaths = nil
			if err := s.saveLocked(); err != nil {
				writeError(w, 500, "storage_error", "images were not saved")
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}
	writeError(w, 404, "not_found", "mod was not found")
}

func (s *Store) reorderModImages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPatch {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method is not supported")
		return
	}
	sess, ok := s.readSession(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthenticated", "login is required")
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/author/mods/"), "/"), "/")
	if len(parts) != 2 || parts[1] != "images" {
		writeError(w, http.StatusNotFound, "not_found", "image endpoint was not found")
		return
	}
	var req struct {
		Filenames []string `json:"filenames"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_failed", "invalid image order")
		return
	}
	modID := parts[0]
	isAdmin := containsRole(s.effectiveRoles(sess), "admin")
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.Catalog.Mods {
		mod := &s.Catalog.Mods[i]
		if mod.ID != modID {
			continue
		}
		if mod.Author.ID != sess.User.ID && !isAdmin {
			writeError(w, http.StatusForbidden, "forbidden", "administrator or author permission required")
			return
		}
		byName := make(map[string]string, len(mod.ImagePaths))
		for _, path := range mod.ImagePaths {
			byName[filepath.Base(path)] = path
		}
		ordered := make([]string, 0, len(req.Filenames))
		seen := make(map[string]bool, len(req.Filenames))
		for _, filename := range req.Filenames {
			if filename == "" || filepath.Base(filename) != filename || seen[filename] {
				writeError(w, http.StatusBadRequest, "validation_failed", "image order contains an invalid or duplicate filename")
				return
			}
			path, exists := byName[filename]
			if !exists {
				writeError(w, http.StatusBadRequest, "validation_failed", "image order must reference existing images")
				return
			}
			seen[filename] = true
			ordered = append(ordered, path)
		}
		for _, path := range mod.ImagePaths {
			if !seen[filepath.Base(path)] {
				_ = os.Remove(path)
			}
		}
		mod.ImagePaths = ordered
		if err := s.saveLocked(); err != nil {
			writeError(w, http.StatusInternalServerError, "storage_error", "image order was not saved")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"mod_id": modID, "count": len(ordered)})
		return
	}
	writeError(w, http.StatusNotFound, "not_found", "mod was not found")
}

func (s *Store) uploadModImages(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/author/mods/"), "/"), "/")
	if len(parts) != 2 || parts[1] != "images" || r.Method != http.MethodPost {
		writeError(w, 404, "not_found", "image endpoint was not found")
		return
	}
	modID := parts[0]
	s.mu.RLock()
	var mod Mod
	for _, candidate := range s.Catalog.Mods {
		if candidate.ID == modID {
			mod = candidate
			break
		}
	}
	allowed := mod.ID != "" && (mod.Author.ID == session.User.ID || containsRole(s.effectiveRoles(session), "admin"))
	s.mu.RUnlock()
	if !allowed {
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8*maxModImageSize+1024)
	if err := r.ParseMultipartForm(8 * maxModImageSize); err != nil {
		writeError(w, 400, "invalid_upload", "invalid image upload")
		return
	}
	files := r.MultipartForm.File["images"]
	if len(files) == 0 || len(files) > 8 {
		writeError(w, 400, "invalid_upload", "upload one to eight images")
		return
	}
	appendImages := r.URL.Query().Get("append") == "true"
	if appendImages && len(mod.ImagePaths)+len(files) > 8 {
		writeError(w, http.StatusBadRequest, "invalid_upload", "a mod can have at most eight images")
		return
	}
	dir := filepath.Join(s.DataDir, "images", modID)
	if err := os.MkdirAll(dir, 0750); err != nil {
		writeError(w, 500, "storage_error", "image directory was not created")
		return
	}
	paths := make([]string, 0, len(files))
	startIndex := 0
	if appendImages {
		startIndex = len(mod.ImagePaths)
	}
	for i, header := range files {
		if header.Size <= 0 || header.Size > maxModImageSize {
			writeError(w, 413, "image_too_large", "each image must be at most 10 MiB")
			return
		}
		file, err := header.Open()
		if err != nil {
			writeError(w, 400, "invalid_upload", "image could not be opened")
			return
		}
		data, err := io.ReadAll(io.LimitReader(file, maxModImageSize+1))
		_ = file.Close()
		if err != nil || len(data) > maxModImageSize {
			writeError(w, 413, "image_too_large", "each image must be at most 10 MiB")
			return
		}
		ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}[http.DetectContentType(data)]
		if ext == "" {
			writeError(w, 400, "invalid_image", "only PNG, JPEG, WebP, and GIF images are supported")
			return
		}
		path := filepath.Join(dir, fmt.Sprintf("%02d%s", startIndex+i, ext))
		if err := os.WriteFile(path, data, 0640); err != nil {
			writeError(w, 500, "storage_error", "image was not saved")
			return
		}
		paths = append(paths, path)
	}
	s.mu.Lock()
	for i := range s.Catalog.Mods {
		if s.Catalog.Mods[i].ID == modID {
			if appendImages {
				s.Catalog.Mods[i].ImagePaths = append(s.Catalog.Mods[i].ImagePaths, paths...)
			} else {
				for _, old := range s.Catalog.Mods[i].ImagePaths {
					_ = os.Remove(old)
				}
				s.Catalog.Mods[i].ImagePaths = paths
			}
		}
	}
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		writeError(w, 500, "storage_error", "images were not saved")
		return
	}
	items := make([]map[string]string, 0, len(paths))
	for _, path := range paths {
		items = append(items, map[string]string{"url": "/api/v1/images/" + modID + "/" + filepath.Base(path)})
	}
	writeJSON(w, 200, map[string]any{"mod_id": modID, "count": len(paths), "items": items})
}
func (s *Store) listMods(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	// The session lookup happens before the read lock (readSession takes it too);
	// it decides whether login-required tags keep their mods out of this
	// response. Anonymous readers — the desktop and Android clients have no
	// session — never receive them, while a logged-in reader does: the web UI
	// defaults those tags to "excluded" and can switch without a refetch.
	_, loggedIn := s.readSession(r)
	s.mu.RLock()
	defer s.mu.RUnlock()
	restricted := map[string]bool(nil)
	if !loggedIn {
		restricted = tagCatalogRestrictedNames(s.effectiveTagCatalogLocked())
	}
	query := r.URL.Query()
	limit := 20
	if raw := query.Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 100 {
			writeError(w, 400, "validation_failed", "limit must be between 1 and 100")
			return
		}
		limit = parsed
	}
	offset := 0
	if raw := query.Get("cursor"); raw != "" {
		decoded, err := base64.RawURLEncoding.DecodeString(raw)
		if err != nil {
			writeError(w, 400, "validation_failed", "invalid cursor")
			return
		}
		parsed, err := strconv.Atoi(string(decoded))
		if err != nil || parsed < 0 || base64.RawURLEncoding.EncodeToString([]byte(strconv.Itoa(parsed))) != raw {
			writeError(w, 400, "validation_failed", "invalid cursor")
			return
		}
		offset = parsed
	}
	q := strings.ToLower(strings.TrimSpace(query.Get("q")))
	category := query.Get("category")
	platform := query.Get("platform")
	tag := query.Get("tag")
	items := make([]Mod, 0, len(s.Catalog.Mods))
	for _, m := range s.Catalog.Mods {
		if m.Unpublished {
			continue
		}
		// A login-required tag hides the whole mod from anonymous readers rather
		// than just the tag: the tag would otherwise be implied by the mod's
		// presence. Detail by id stays reachable — that is the shared-link path.
		if modLoginRestricted(m, restricted) {
			continue
		}
		latest, ok := s.Catalog.Versions[m.LatestVersionID]
		if !ok || latest.ModID != m.ID || latest.State != "published" {
			continue
		}
		if q != "" && !strings.Contains(strings.ToLower(m.Title+" "+m.Summary.searchText()+" "+m.Description.searchText()), q) {
			continue
		}
		if category != "" && m.Category != category {
			continue
		}
		if platform != "" && !slices.Contains(m.SupportedPlatforms, platform) {
			continue
		}
		if tag != "" && !slices.Contains(m.Tags, tag) {
			continue
		}
		items = append(items, cleanPublicMod(m))
	}
	slices.SortFunc(items, func(a, b Mod) int { return strings.Compare(a.ID, b.ID) })
	if offset > len(items) {
		writeError(w, 400, "validation_failed", "invalid cursor")
		return
	}
	end := min(offset+limit, len(items))
	var nextCursor *string
	if end < len(items) {
		next := base64.RawURLEncoding.EncodeToString([]byte(strconv.Itoa(end)))
		nextCursor = &next
	}
	writeJSON(w, 200, map[string]any{"items": items[offset:end], "next_cursor": nextCursor})
}

func (s *Store) getModRegistrationsLocked(modID string) []string {
	regs := make(map[string]bool)
	for _, version := range s.Catalog.Versions {
		if version.ModID != modID || version.State != "published" {
			continue
		}
		report, ok := s.Catalog.ScanReports[version.ScanReportID]
		if !ok {
			continue
		}
		for _, reg := range report.Submods {
			if !reg.Unknown && reg.Name != "" {
				regs[reg.Name] = true
			}
		}
	}
	res := make([]string, 0, len(regs))
	for r := range regs {
		res = append(res, r)
	}
	slices.Sort(res)
	return res
}

func (s *Store) modResource(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/mods/"), "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var mod *Mod
	for i := range s.Catalog.Mods {
		if s.Catalog.Mods[i].ID == parts[0] {
			mod = &s.Catalog.Mods[i]
			break
		}
	}
	if mod == nil {
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	if len(parts) == 2 && parts[1] == "images" && r.Method == http.MethodGet {
		latest, published := s.Catalog.Versions[mod.LatestVersionID]
		public := !mod.Unpublished && published && latest.ModID == mod.ID && latest.State == "published"
		if !public {
			sess, logged := s.readSession(r)
			if !logged || (sess.User.ID != mod.Author.ID && !containsRole(s.effectiveRoles(sess), "admin")) {
				writeError(w, 404, "not_found", "mod was not found")
				return
			}
		}
		items := make([]map[string]string, 0, len(mod.ImagePaths))
		for _, image := range mod.ImagePaths {
			items = append(items, map[string]string{"url": "/api/v1/images/" + mod.ID + "/" + filepath.Base(image)})
		}
		writeJSON(w, 200, map[string]any{"items": items})
		return
	}
	if mod.Unpublished {
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	latest, ok := s.Catalog.Versions[mod.LatestVersionID]
	if !ok || latest.ModID != mod.ID || latest.State != "published" {
		writeError(w, 404, "not_found", "mod was not found")
		return
	}
	if len(parts) == 1 {
		// Viewing a mod is the demand signal that replaces background polling:
		// the refresh runs asynchronously and only when the mod is stale.
		s.maybeSyncGitHubModAsync(mod.ID)
		writeJSON(w, 200, cleanPublicMod(*mod))
		return
	}
	if len(parts) == 2 && parts[1] == "registrations" && r.Method == http.MethodGet {
		regs := s.getModRegistrationsLocked(mod.ID)
		writeJSON(w, 200, map[string]any{
			"mod_id":        mod.ID,
			"registrations": regs,
		})
		return
	}
	if len(parts) == 2 && parts[1] == "versions" && r.Method == http.MethodGet {
		items := make([]Version, 0)
		for _, candidate := range s.Catalog.Versions {
			if candidate.ModID == mod.ID && candidate.State == "published" {
				candidate.ArchivePath = ""
				items = append(items, resolveVersionDependencies(s.Catalog, candidate.SanitizeForClient()))
			}
		}
		slices.SortFunc(items, func(a, b Version) int { return strings.Compare(b.Version, a.Version) })
		writeJSON(w, 200, map[string]any{"items": items})
		return
	}
	if len(parts) == 3 && parts[1] == "versions" {
		v, ok := s.Catalog.Versions[parts[2]]
		if !ok || v.ModID != mod.ID || v.State != "published" {
			writeError(w, 404, "not_found", "version was not found")
			return
		}
		writeJSON(w, 200, resolveVersionDependencies(s.Catalog, v.SanitizeForClient()))
		return
	}
	writeError(w, 404, "not_found", "resource was not found")
}
func (s *Store) downloadDescriptor(w http.ResponseWriter, r *http.Request) {
	if strings.HasSuffix(strings.TrimSuffix(r.URL.Path, "/"), "/download-complete") {
		s.downloadComplete(w, r)
		return
	}
	if r.Method != http.MethodGet && !strings.HasSuffix(r.URL.Path, "/deprecate") && !strings.HasSuffix(r.URL.Path, "/unpublish") && !strings.HasSuffix(r.URL.Path, "/mark-latest") {
		writeError(w, 405, "method_not_allowed", "GET required")
		return
	}
	if strings.HasSuffix(strings.TrimSuffix(r.URL.Path, "/"), "/deprecate") {
		s.deprecateVersion(w, r)
		return
	}
	if strings.HasSuffix(strings.TrimSuffix(r.URL.Path, "/"), "/unpublish") || strings.HasSuffix(strings.TrimSuffix(r.URL.Path, "/"), "/mark-latest") {
		s.versionLifecycle(w, r)
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/versions/"), "/"), "/")
	if len(parts) != 2 || parts[1] != "download" {
		writeError(w, 404, "not_found", "download descriptor was not found")
		return
	}
	s.mu.RLock()
	v, ok := s.Catalog.Versions[parts[0]]
	s.mu.RUnlock()
	if !ok {
		writeError(w, 404, "not_found", "version was not found")
		return
	}
	// A published version with neither stored nor recorded bytes cannot be
	// downloaded at all: no descriptor should promise an archive that does not
	// exist. GitHub-sourced versions always carry a source location, so they pass.
	if !v.hasLocalArchive() && v.GitHubSource == nil {
		writeError(w, 404, "not_found", "published archive was not found")
		return
	}
	// A per-platform version only serves a platform the caller named. Falling
	// back to "the first platform" would hand an Android user the Windows build
	// with a 200 status, which is exactly the mistake per-platform delivery
	// exists to prevent: the caller has to say which build it can install.
	// A version with one shared archive is all-platform compatible, so naming any
	// supported platform is a no-op there — clients that always state their own
	// platform must not be locked out of those versions.
	if err := v.platformQueryError(r.URL.Query().Get("platform")); err != nil {
		writePlatformQueryError(w, err)
		return
	}
	description := s.resolveDelivery(r, v)
	// The receipt must describe the bytes this descriptor promised. A
	// per-platform version resolves one platform, so the attempt is issued
	// against that platform's hash and size instead of the empty wide fields.
	issued := v
	if description.Platform != "" {
		if file, found := v.platformFileFor(description.Platform); found {
			issued.SHA256 = file.SHA256
			issued.SizeBytes = file.SizeBytes
			issued.ArchivePath = file.ArchivePath
			issued.PlatformAssets = nil
		}
	}
	token, err := s.issueDownloadAttempt(issued, description.DeliveryType)
	if err != nil {
		if errors.Is(err, errDeliveryPublicationChanged) {
			writeError(w, 404, "not_found", "published archive was not found")
			return
		}
		writeError(w, 500, "storage_error", "download attempt not saved")
		return
	}
	description.CompletionToken = token
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, description)
}
func (s *Store) uploadArchive(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/author/versions/"), "/"), "/")
	if len(parts) == 2 && parts[1] == "images" {
		s.uploadModImages(w, r)
		return
	}
	usingUploadToken := s.UploadToken != "" && r.Header.Get("Authorization") == "Bearer "+s.UploadToken
	session, hasSession := s.readSession(r)
	if !usingUploadToken && !hasSession {
		writeError(w, http.StatusUnauthorized, "unauthenticated", "login is required")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	if len(parts) != 2 || parts[1] != "archive" {
		writeError(w, 404, "not_found", "upload endpoint was not found")
		return
	}
	versionID := parts[0]
	s.mu.RLock()
	version, exists := s.Catalog.Versions[versionID]
	s.mu.RUnlock()
	if !exists {
		writeError(w, http.StatusNotFound, "not_found", "version was not found")
		return
	}
	if !usingUploadToken {
		owned := false
		s.mu.RLock()
		for _, mod := range s.Catalog.Mods {
			if mod.ID == version.ModID && mod.Author.ID == session.User.ID {
				owned = true
				break
			}
		}
		s.mu.RUnlock()
		if !owned && !containsRole(s.effectiveRoles(session), "admin") {
			writeError(w, http.StatusForbidden, "forbidden", "author permission required")
			return
		}
	}
	if archiveUploadBlocked(version) {
		writeError(w, http.StatusConflict, "immutable_version", "version archive cannot be replaced")
		return
	}
	// A platform query uploads one platform's archive. A version is either
	// version-wide or per-platform, never both: switching shape would leave the
	// catalog claiming files that no longer exist.
	rawPlatform := strings.TrimSpace(r.URL.Query().Get("platform"))
	platform := normalizePlatform(rawPlatform)
	if rawPlatform != "" && platform == "" {
		writeError(w, 400, "unsupported_platform", "platform must be one of windows, android")
		return
	}
	if code, message := archiveShapeProblem(version, platform); code != "" {
		writeError(w, http.StatusConflict, code, message)
		return
	}
	limit := s.archiveLimit()
	r.Body = http.MaxBytesReader(w, r.Body, limit+(2<<20))
	// maxMemory is deliberately small: a 1 GiB upload must spill to /tmp (tmpfs,
	// sized for it in deploy/compose.yaml) instead of sitting in the heap while
	// the request is parsed.
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		writeError(w, 400, "invalid_upload", err.Error())
		return
	}
	file, header, err := r.FormFile("archive")
	if err != nil {
		writeError(w, 400, "invalid_upload", "multipart field archive is required")
		return
	}
	defer file.Close()
	if !strings.HasSuffix(strings.ToLower(header.Filename), ".zip") {
		writeError(w, 400, "invalid_archive", "archive must be a ZIP file")
		return
	}
	// A file whose name names a different platform is a mistake worth stopping:
	// publishing it under this platform would ship the wrong bytes with a
	// plausible label.
	if platform != "" && platformConflictsWithName(platform, header.Filename) {
		writeError(w, 400, "platform_mismatch", fmt.Sprintf("%s does not look like a %s archive (it names %s)", header.Filename, platform, strings.Join(InferPlatformTags(header.Filename), ", ")))
		return
	}
	isSpritepack := false
	s.mu.RLock()
	for _, mod := range s.Catalog.Mods {
		if mod.ID == version.ModID {
			isSpritepack = mod.Category == "spritepack"
			break
		}
	}
	s.mu.RUnlock()
	archivePath, size, hash, report, err := s.persistArchiveAs(versionID, archiveFileBase(versionID, platform), file, isSpritepack)
	if err != nil {
		writeError(w, 400, "invalid_archive", err.Error())
		return
	}
	s.commitArchiveUpload(w, versionID, platform, archivePath, size, hash, report, version.ModID)
}

// commitArchiveUpload writes the catalog record for one stored archive.
//
// Both upload paths end here — the single-shot multipart POST and the
// resumable chunk session — so the states, hashes, report keys and stale-file
// cleanup of an uploaded package cannot drift apart between them.
func (s *Store) commitArchiveUpload(w http.ResponseWriter, versionID, platform, archivePath string, size int64, hash string, report packagezip.Report, expectedModID string) {
	s.mu.Lock()
	v, ok := s.Catalog.Versions[versionID]
	if !ok {
		s.mu.Unlock()
		_ = os.Remove(archivePath)
		writeError(w, 404, "not_found", "version was not found")
		return
	}
	if v.ModID != expectedModID || v.State == "published" || v.State == "approved" || v.State == "ready_for_review" {
		s.mu.Unlock()
		_ = os.Remove(archivePath)
		writeError(w, http.StatusConflict, "immutable_version", "version changed during upload")
		return
	}
	if v.State == "rejected" {
		for i := range s.Catalog.Submissions {
			if s.Catalog.Submissions[i].VersionID == versionID && s.Catalog.Submissions[i].State == "rejected" && s.Catalog.Submissions[i].VersionSnapshot == nil {
				original := v
				original.ArchivePath = ""
				original.PlatformAssets = slices.Clone(v.PlatformAssets)
				for j := range original.PlatformAssets {
					original.PlatformAssets[j].ArchivePath = ""
				}
				s.Catalog.Submissions[i].VersionSnapshot = &original
				if previousReport, ok := s.Catalog.ScanReports[v.ScanReportID]; ok {
					originalReport := previousReport
					s.Catalog.Submissions[i].ScanReportSnapshot = &originalReport
				}
			}
		}
	}
	var replacedPaths []string
	if platform == "" {
		if v.ArchivePath != "" {
			replacedPaths = append(replacedPaths, v.ArchivePath)
		}
		v.SizeBytes = size
		v.SHA256 = hash
		v.ArchivePath = archivePath
		v.PlatformAssets = nil
	} else {
		// One platform file replaced at a time; the others keep their bytes.
		index := slices.IndexFunc(v.PlatformAssets, func(rule PlatformAssetRule) bool { return rule.Platform == platform })
		if index >= 0 {
			if v.PlatformAssets[index].ArchivePath != "" {
				replacedPaths = append(replacedPaths, v.PlatformAssets[index].ArchivePath)
			}
			v.PlatformAssets = slices.Delete(v.PlatformAssets, index, index+1)
		}
		v.PlatformAssets = append(v.PlatformAssets, PlatformAssetRule{
			Platform:    platform,
			ArchivePath: archivePath,
			SizeBytes:   size,
			SHA256:      hash,
		})
		// The version-wide hash and size describe nothing once a version has
		// per-platform files, so they stay empty rather than keep stale numbers.
		v.SizeBytes = 0
		v.SHA256 = ""
		v.ArchivePath = ""
	}
	// The report belongs to the uploaded file, so it is filed under that file's
	// key; the summary then points at the first platform the version ships.
	s.storeArchiveScanReport(&v, platform, report)
	if v.Version == "" {
		versions := map[string]struct{}{}
		for _, registration := range report.Submods {
			if registration.Version != "" && !registration.Unknown {
				versions[registration.Version] = struct{}{}
			}
		}
		if len(versions) == 1 {
			for inferred := range versions {
				v.Version = inferred
			}
		}
	}
	// Upload completes scanning; the author must explicitly submit the scanned
	// version to the review queue in a separate request.
	v.State = "uploaded"
	if len(report.Conflicts) > 0 {
		v.State = "scanning"
	}
	if len(v.Dependencies) == 0 {
		seen := map[string]bool{}
		for _, registration := range report.Submods {
			for _, dependency := range registration.Dependencies {
				if dependency.Name == "" || seen[dependency.Name] {
					continue
				}
				seen[dependency.Name] = true
				v.Dependencies = append(v.Dependencies, Dependency{ModID: dependency.Name, ModTitle: dependency.Name, VersionRange: dependencyRange(dependency.Minimum, dependency.Maximum), Required: true})
			}
		}
	}
	v = resolveVersionDependencies(s.Catalog, v)
	s.Catalog.Versions[versionID] = v
	saveErr := s.saveLocked()
	s.mu.Unlock()
	if saveErr != nil {
		_ = os.Remove(archivePath)
		writeError(w, 500, "storage_error", saveErr.Error())
		return
	}
	// Replaced files are removed only after the new record is durable, so a
	// failed save leaves the previous archive downloadable.
	for _, stale := range replacedPaths {
		if stale != "" && stale != archivePath {
			_ = os.Remove(stale)
		}
	}
	writeJSON(w, 201, map[string]any{"version_id": versionID, "version": v.Version, "platform": platform, "platform_assets": v.platformFiles(), "size_bytes": size, "sha256": hash, "state": v.State, "dependencies": v.Dependencies, "scan_report": report})
}

func (s *Store) downloadImage(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/images/"), "/"), "/")
	if len(parts) != 2 {
		writeError(w, 404, "not_found", "image was not found")
		return
	}
	s.mu.RLock()
	modID := parts[0]
	var mod Mod
	for _, candidate := range s.Catalog.Mods {
		if candidate.ID == modID {
			mod = candidate
			break
		}
	}
	allowed := mod.ID != ""
	var target string
	if allowed {
		latest, published := s.Catalog.Versions[mod.LatestVersionID]
		public := !mod.Unpublished && published && latest.ModID == mod.ID && latest.State == "published"
		if !public {
			sess, logged := s.readSession(r)
			allowed = logged && (sess.User.ID == mod.Author.ID || containsRole(s.effectiveRoles(sess), "admin"))
		}
	}
	if allowed {
		for _, p := range mod.ImagePaths {
			if filepath.Base(p) == parts[1] {
				target = p
				break
			}
		}
	}
	s.mu.RUnlock()
	if target == "" {
		writeError(w, 404, "not_found", "image was not found")
		return
	}
	http.ServeFile(w, r, target)
}

func dependencyRange(minimum, maximum string) string {
	switch {
	case minimum != "" && maximum != "":
		return ">=" + minimum + " <=" + maximum
	case minimum != "":
		return ">=" + minimum
	case maximum != "":
		return "<=" + maximum
	default:
		return "*"
	}
}
func (s *Store) persistArchive(versionID string, src io.Reader, isSpritepack bool) (string, int64, string, packagezip.Report, error) {
	return s.persistArchiveAs(versionID, versionID, src, isSpritepack)
}

// persistArchiveAs stores one ZIP under the given file base name. A version with
// per-platform files uses one base per platform so its archives stay
// distinguishable on disk; the random suffix keeps replacements immutable.
func (s *Store) persistArchiveAs(versionID, base string, src io.Reader, isSpritepack bool) (string, int64, string, packagezip.Report, error) {
	if strings.ContainsAny(versionID, "/\\") || versionID == "." || versionID == ".." || strings.ContainsAny(base, "/\\") || base == "." || base == ".." {
		return "", 0, "", packagezip.Report{}, errors.New("invalid version id")
	}
	tmp := filepath.Join(s.DataDir, "archives", base+".tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
	if err != nil {
		return "", 0, "", packagezip.Report{}, err
	}
	limit := s.archiveLimit()
	h := sha256.New()
	n, copyErr := io.Copy(io.MultiWriter(f, h), io.LimitReader(src, limit+1))
	closeErr := f.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmp)
		return "", 0, "", packagezip.Report{}, errors.New("archive write failed")
	}
	if n > limit {
		_ = os.Remove(tmp)
		return "", 0, "", packagezip.Report{}, fmt.Errorf("%w: archive exceeds %d MiB limit", errArchiveRejected, limit>>20)
	}
	// The digest is already computed while copying, so the file is not read a
	// second time; everything after "the bytes exist on disk" — size ceiling,
	// scan, installable-content check, immutable naming — lives in one place
	// that the resumable upload path shares.
	return s.finalizeStagedArchive(tmp, base, n, hex.EncodeToString(h.Sum(nil)), isSpritepack)
}

// scanArchiveReader is the single owner of "which scanner runs for this mod":
// spritepacks and submods are read by their own scanner and nothing else picks
// between them.
func scanArchiveReader(r io.ReaderAt, size int64, isSpritepack bool, limits packagezip.Limits) (packagezip.Report, error) {
	if isSpritepack {
		return packagezip.ScanSpriteArchive(r, size, limits)
	}
	return packagezip.Scan(r, size, limits)
}

// requireInstallableFiles rejects an archive whose scan found no installable
// MAS path at all. The scan reports such entries as Unsupported, and every one of
// them is a real MAS-visible path the scanner refused to map, so a report with
// zero files and at least one unsupported entry is a source tree (the GitHub
// zipball fallback ships `mod/*.rpy`), not a submod package. Letting it through
// produces a catalog version that installs zero files while every status code
// says success, which is indistinguishable from a working install for the client.
func requireInstallableFiles(report packagezip.Report) error {
	if len(report.Files) > 0 {
		return nil
	}
	if len(report.Unsupported) == 0 {
		return fmt.Errorf("%w: archive contains no files", errArchiveRejected)
	}
	preview := strings.Join(report.Unsupported[:min(len(report.Unsupported), 3)], ", ")
	if len(report.Unsupported) > 3 {
		preview += fmt.Sprintf(", … (%d entries)", len(report.Unsupported))
	}
	return fmt.Errorf("%w: archive has no installable MAS path; %d unsupported entries: %s",
		errArchiveRejected, len(report.Unsupported), preview)
}

// archiveFileBase names one archived ZIP of a version. The platform suffix only
// exists for per-platform files, so single-file versions keep their old names.
func archiveFileBase(versionID, platform string) string {
	if platform == "" {
		return versionID
	}
	return versionID + "-" + platform
}

func (s *Store) downloadArchive(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, 405, "method_not_allowed", "method is not supported")
		return
	}
	id := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/archives/"), "/")
	s.mu.RLock()
	v, ok := s.Catalog.Versions[id]
	s.mu.RUnlock()
	if !ok || v.State != "published" {
		writeError(w, 404, "not_found", "archive was not found")
		return
	}

	// Per-platform versions serve one file per request and require the request to
	// name it, for the same reason the descriptor does: this endpoint is reached
	// directly by download clients, and defaulting to one platform would install
	// the wrong build.
	served := v
	if len(v.PlatformAssets) > 0 {
		if err := v.platformQueryError(r.URL.Query().Get("platform")); err != nil {
			writePlatformQueryError(w, err)
			return
		}
		file, _ := v.platformFileFor(r.URL.Query().Get("platform"))
		served.SHA256 = file.SHA256
		served.SizeBytes = file.SizeBytes
		served.ArchivePath = file.ArchivePath
		served.GitHubSource = relayLocationFor(v, file)
	}

	if r.Method == http.MethodHead {
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Length", fmt.Sprint(served.SizeBytes))
		w.Header().Set("X-Archive-SHA256", served.SHA256)
		return
	}

	if served.GitHubSource != nil && served.GitHubSource.DownloadURL != "" {
		s.relayDownloadArchive(w, r, served)
		return
	}

	if served.ArchivePath == "" {
		writeError(w, 404, "not_found", "archive was not found")
		return
	}
	f, err := os.Open(served.ArchivePath)
	if err != nil {
		writeError(w, 404, "not_found", "archive was not found")
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Length", fmt.Sprint(served.SizeBytes))
	w.Header().Set("X-Archive-SHA256", served.SHA256)
	if n, err := io.Copy(w, f); err == nil && n == served.SizeBytes {
		s.recordDownload(v.ModID)
	}
}

// relayLocationFor turns one platform file into the release provenance the relay
// needs. A file stored on this server keeps no upstream location at all, so the
// relay branch can never hand out bytes that do not belong to this platform.
//
// The upstream URL is the release asset's own recorded URL. Deriving it from the
// file name would invent a URL for a release-zipball fallback, which has no asset
// of that name.
func relayLocationFor(v Version, file PlatformAssetRule) *VersionSourceLocation {
	if file.ArchivePath != "" || v.GitHubSource == nil {
		return nil
	}
	location := *v.GitHubSource
	location.AssetID = 0
	location.FileName = file.AssetName
	return &location
}
func (s *Store) recordDownload(modID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.Catalog.Mods {
		if s.Catalog.Mods[i].ID == modID {
			s.Catalog.Mods[i].DownloadsCount++
			if err := s.saveLocked(); err != nil {
				s.Catalog.Mods[i].DownloadsCount--
			}
			return
		}
	}
}
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"code": code, "message": message, "details": map[string]any{}})
}
func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key")
		// Chunked uploads append with PUT and cancel with DELETE, so a cross-origin
		// client (the packaged client writing releases) can use the same endpoints.
		w.Header().Set("Access-Control-Allow-Methods", "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		next.ServeHTTP(w, r)
	})
}
