package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	packagezip "github.com/reze/submodhub/internal/package"
)

// Resumable archive uploads.
//
// A package can be a gigabyte, and over a home uplink that is a minutes-long
// transfer. The single-shot multipart POST loses every byte it carried when the
// connection drops, and the browser's fetch() layer reports nothing while it
// runs, so the workbench could only show a fake bar. These endpoints stage the
// bytes on disk instead: the client asks for a session once, appends ordered
// chunks, asks "how far did I get?" after any interruption, and only then asks
// the server to scan and commit the file. Commit runs the same code path as the
// multipart upload, so a resumable upload cannot produce a different catalog
// record than a single-shot one.
//
// State lives in DataDir/uploads as one <id>.json + <id>.part pair per session.
// Nothing is held in memory, so a server restart resumes an upload instead of
// discarding it; the session itself expires so abandoned uploads do not keep
// disk space forever.
const (
	// uploadChunkSize is what the server announces and accepts per request. It
	// is small enough that a dropped connection costs seconds, and large enough
	// that a 1 GiB package needs ~128 round trips.
	uploadChunkSize = 8 << 20
	// uploadSessionTTL measures from the last byte received, not from creation:
	// a slow author who keeps sending is never expired mid-upload.
	uploadSessionTTL = 24 * time.Hour
	// uploadSessionMaxCreateBytes bounds the create request body. It only holds
	// metadata (filename, size, platform).
	uploadSessionMaxCreateBytes = 16 << 10
)

type uploadSession struct {
	ID            string    `json:"id"`
	VersionID     string    `json:"version_id"`
	OwnerID       string    `json:"owner_id"`
	Filename      string    `json:"filename"`
	Platform      string    `json:"platform"`
	SizeBytes     int64     `json:"size_bytes"`
	ReceivedBytes int64     `json:"received_bytes"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
	ExpiresAt     time.Time `json:"expires_at"`
}

func (session uploadSession) expired(now time.Time) bool {
	return !session.ExpiresAt.IsZero() && now.After(session.ExpiresAt)
}

// uploadSessionView is the wire shape the client polls and the workbench turns
// into "已上传 12.4 MB / 480 MB". received_bytes is the resume point: the client
// sends its next chunk at exactly that offset.
func uploadSessionView(session uploadSession) map[string]any {
	return map[string]any{
		"upload_id":      session.ID,
		"version_id":     session.VersionID,
		"filename":       session.Filename,
		"platform":       session.Platform,
		"size_bytes":     session.SizeBytes,
		"received_bytes": session.ReceivedBytes,
		"chunk_size":     uploadChunkSize,
		"expires_at":     session.ExpiresAt.UTC().Format(time.RFC3339),
	}
}

func (s *Store) uploadsDir() string {
	return filepath.Join(s.DataDir, "uploads")
}

func (s *Store) uploadMetaPath(id string) string {
	return filepath.Join(s.uploadsDir(), id+".json")
}

func (s *Store) uploadPartPath(id string) string {
	return filepath.Join(s.uploadsDir(), id+".part")
}

// validUploadID accepts exactly the shape this server issues. Session ids come
// from the URL, so this is what keeps ".." and absolute paths out of the join.
func validUploadID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, char := range id {
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return false
		}
	}
	return true
}

func (s *Store) isUploadSessionPath(path string) bool {
	parts := strings.Split(strings.Trim(strings.TrimPrefix(path, "/api/v1/author/versions/"), "/"), "/")
	return len(parts) >= 2 && parts[1] == "uploads"
}

// readUploadSession reads one session document. A session whose part file
// vanished is treated as gone: resuming into a hole would assemble a corrupt ZIP.
func (s *Store) readUploadSession(id string) (uploadSession, bool) {
	if !validUploadID(id) {
		return uploadSession{}, false
	}
	body, err := os.ReadFile(s.uploadMetaPath(id))
	if err != nil {
		return uploadSession{}, false
	}
	var session uploadSession
	if err := json.Unmarshal(body, &session); err != nil || session.ID != id {
		return uploadSession{}, false
	}
	if _, err := os.Stat(s.uploadPartPath(id)); err != nil {
		return uploadSession{}, false
	}
	return session, true
}

// writeUploadSession replaces the session document atomically, so a crash leaves
// either the previous offset or the new one, never a half-written document.
func (s *Store) writeUploadSession(session uploadSession) error {
	if err := os.MkdirAll(s.uploadsDir(), 0o750); err != nil {
		return err
	}
	body, err := json.Marshal(session)
	if err != nil {
		return err
	}
	tmp := s.uploadMetaPath(session.ID) + ".tmp"
	if err := os.WriteFile(tmp, body, 0o640); err != nil {
		return err
	}
	return os.Rename(tmp, s.uploadMetaPath(session.ID))
}

func (s *Store) dropUploadSession(id string) {
	_ = os.Remove(s.uploadMetaPath(id))
	_ = os.Remove(s.uploadPartPath(id))
}

// findUploadSessionLocked answers "does this author already have bytes for this
// exact file?" so a reload, a re-picked file or a fresh tab resumes instead of
// restarting. The fingerprint is version + owner + platform + filename + size:
// a different size is a different file, and reusing bytes across sizes would
// assemble a package nobody uploaded.
func (s *Store) findUploadSessionLocked(versionID, ownerID, filename, platform string, size int64) (uploadSession, bool) {
	entries, err := os.ReadDir(s.uploadsDir())
	if err != nil {
		return uploadSession{}, false
	}
	now := time.Now().UTC()
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".json") {
			continue
		}
		id := strings.TrimSuffix(name, ".json")
		if !validUploadID(id) {
			continue
		}
		session, ok := s.readUploadSession(id)
		if !ok {
			_ = os.Remove(s.uploadMetaPath(id))
			continue
		}
		if session.expired(now) {
			s.dropUploadSession(id)
			continue
		}
		if session.VersionID == versionID && session.OwnerID == ownerID && session.Filename == filename && session.Platform == platform && session.SizeBytes == size {
			return session, true
		}
	}
	return uploadSession{}, false
}

// uploadPrincipal resolves who is sending. The upload token is the
// machine-to-machine path (release tooling); everything else is a browser
// session cookie.
func (s *Store) uploadPrincipal(r *http.Request) (session authSession, usingUploadToken bool) {
	if s.UploadToken != "" && r.Header.Get("Authorization") == "Bearer "+s.UploadToken {
		return authSession{}, true
	}
	// The second result answers "is this the upload token?", not "is this
	// authenticated" — a browser session is authenticated without being a token.
	session, _ = s.readSession(r)
	return session, false
}

// uploadTargetVersion resolves the version and checks that this caller may
// upload to it. The check is deliberately identical to the multipart path: a
// resumable session must not become a second way past the same permission.
func (s *Store) uploadTargetVersion(w http.ResponseWriter, versionID string, session authSession, usingUploadToken bool) (Version, bool) {
	s.mu.RLock()
	version, exists := s.Catalog.Versions[versionID]
	ownerID := ""
	for _, mod := range s.Catalog.Mods {
		if mod.ID == version.ModID {
			ownerID = mod.Author.ID
			break
		}
	}
	s.mu.RUnlock()
	if !exists {
		writeError(w, http.StatusNotFound, "not_found", "version was not found")
		return Version{}, false
	}
	if !usingUploadToken && ownerID != session.User.ID && !containsRole(s.effectiveRoles(session), "admin") {
		writeError(w, http.StatusForbidden, "forbidden", "author permission required")
		return Version{}, false
	}
	return version, true
}

// archiveUploadBlocked reports the states in which replacing bytes would rewrite
// history a reviewer or a published catalog entry already points at.
func archiveUploadBlocked(version Version) bool {
	return version.State == "published" || version.State == "approved" || version.State == "ready_for_review"
}

// archiveShapeProblem keeps the "one shared archive or per-platform archives,
// never both" rule in one place, because both upload paths enforce it.
func archiveShapeProblem(version Version, platform string) (code, message string) {
	if platform != "" && len(version.PlatformAssets) == 0 && version.ArchivePath != "" {
		return "archive_shape_conflict", "this version already ships one archive for every platform; delete it and upload per-platform archives instead"
	}
	if platform == "" && len(version.PlatformAssets) > 0 {
		return "archive_shape_conflict", "this version already ships per-platform archives; upload with ?platform="
	}
	return "", ""
}

// uploadSessions serves /api/v1/author/versions/{id}/uploads[/{uploadID}[/complete]].
func (s *Store) uploadSessions(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/author/versions/"), "/"), "/")
	if len(parts) < 2 || parts[1] != "uploads" {
		writeError(w, http.StatusNotFound, "not_found", "upload endpoint was not found")
		return
	}
	versionID := parts[0]
	session, usingUploadToken := s.uploadPrincipal(r)
	if !usingUploadToken && session.User.ID == "" {
		writeError(w, http.StatusUnauthorized, "unauthenticated", "login is required")
		return
	}
	version, ok := s.uploadTargetVersion(w, versionID, session, usingUploadToken)
	if !ok {
		return
	}
	if len(parts) == 2 {
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method is not supported")
			return
		}
		s.createUploadSession(w, r, version, session)
		return
	}
	uploadID := parts[2]
	stored, found := s.readUploadSession(uploadID)
	if !found || stored.VersionID != versionID {
		writeError(w, http.StatusNotFound, "not_found", "upload session was not found")
		return
	}
	if !usingUploadToken && stored.OwnerID != session.User.ID && !containsRole(s.effectiveRoles(session), "admin") {
		writeError(w, http.StatusForbidden, "forbidden", "this upload belongs to another author")
		return
	}
	if len(parts) == 4 {
		if parts[3] != "complete" || r.Method != http.MethodPost {
			writeError(w, http.StatusNotFound, "not_found", "upload endpoint was not found")
			return
		}
		s.completeUploadSession(w, version, stored)
		return
	}
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, uploadSessionView(stored))
	case http.MethodPut:
		s.appendUploadChunk(w, r, stored)
	case http.MethodDelete:
		s.uploadMu.Lock()
		s.dropUploadSession(stored.ID)
		s.uploadMu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method is not supported")
	}
}

// createUploadSession opens (or finds) the staging record for one file. The
// client sends only the fingerprint, never the bytes, so opening a session costs
// one round trip and is safe to repeat after a reload.
func (s *Store) createUploadSession(w http.ResponseWriter, r *http.Request, version Version, session authSession) {
	if archiveUploadBlocked(version) {
		writeError(w, http.StatusConflict, "immutable_version", "version archive cannot be replaced")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, uploadSessionMaxCreateBytes)
	var req struct {
		Filename  string `json:"filename"`
		SizeBytes int64  `json:"size_bytes"`
		Platform  string `json:"platform"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_upload", "filename and size_bytes are required")
		return
	}
	rawPlatform := strings.TrimSpace(req.Platform)
	platform := normalizePlatform(rawPlatform)
	if rawPlatform != "" && platform == "" {
		writeError(w, http.StatusBadRequest, "unsupported_platform", "platform must be one of windows, android")
		return
	}
	if code, message := archiveShapeProblem(version, platform); code != "" {
		writeError(w, http.StatusConflict, code, message)
		return
	}
	// Only the base name is trusted: the browser reports a filename, not a path,
	// and a session must never be able to name a file outside its own directory.
	filename := filepath.Base(strings.TrimSpace(req.Filename))
	if filename == "" || filename == "." || filename == string(filepath.Separator) || !strings.HasSuffix(strings.ToLower(filename), ".zip") {
		writeError(w, http.StatusBadRequest, "invalid_archive", "archive must be a ZIP file")
		return
	}
	if platform != "" && platformConflictsWithName(platform, filename) {
		writeError(w, http.StatusBadRequest, "platform_mismatch", fmt.Sprintf("%s does not look like a %s archive (it names %s)", filename, platform, strings.Join(InferPlatformTags(filename), ", ")))
		return
	}
	limit := s.archiveLimit()
	if req.SizeBytes <= 0 {
		writeError(w, http.StatusBadRequest, "invalid_upload", "size_bytes must be a positive byte count")
		return
	}
	if req.SizeBytes > limit {
		writeError(w, http.StatusBadRequest, "archive_too_large", fmt.Sprintf("archive exceeds %d MiB limit", limit>>20))
		return
	}
	ownerID := session.User.ID
	if ownerID == "" {
		// The upload token path has no user id. Every token-created session shares
		// one namespace, which is exactly the trust the token already carries.
		ownerID = "upload-token"
	}
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	if existing, found := s.findUploadSessionLocked(version.ID, ownerID, filename, platform, req.SizeBytes); found {
		writeJSON(w, http.StatusOK, uploadSessionView(existing))
		return
	}
	token, err := randomToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "storage_error", "upload session was not created")
		return
	}
	now := time.Now().UTC()
	created := uploadSession{
		ID:        token[:32],
		VersionID: version.ID,
		OwnerID:   ownerID,
		Filename:  filename,
		Platform:  platform,
		SizeBytes: req.SizeBytes,
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: now.Add(uploadSessionTTL),
	}
	if err := os.MkdirAll(s.uploadsDir(), 0o750); err != nil {
		writeError(w, http.StatusInternalServerError, "storage_error", "upload session was not created")
		return
	}
	part, err := os.OpenFile(s.uploadPartPath(created.ID), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "storage_error", "upload session was not created")
		return
	}
	_ = part.Close()
	if err := s.writeUploadSession(created); err != nil {
		s.dropUploadSession(created.ID)
		writeError(w, http.StatusInternalServerError, "storage_error", "upload session was not created")
		return
	}
	writeJSON(w, http.StatusCreated, uploadSessionView(created))
}

// appendUploadChunk writes one ordered slice at the offset the client was told
// to use. An offset that does not match the stored byte count is a 409 carrying
// the true offset: the client then resyncs instead of guessing, and a duplicated
// retry of an already-accepted chunk cannot corrupt the file.
func (s *Store) appendUploadChunk(w http.ResponseWriter, r *http.Request, stored uploadSession) {
	rawOffset := strings.TrimSpace(r.URL.Query().Get("offset"))
	offset, err := strconv.ParseInt(rawOffset, 10, 64)
	if err != nil || offset < 0 {
		writeError(w, http.StatusBadRequest, "invalid_upload", "offset must be a non-negative byte offset")
		return
	}
	length := r.ContentLength
	if length <= 0 || length > uploadChunkSize {
		writeError(w, http.StatusBadRequest, "invalid_upload", fmt.Sprintf("each chunk must declare a Content-Length between 1 and %d bytes", uploadChunkSize))
		return
	}
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	current, found := s.readUploadSession(stored.ID)
	if !found {
		writeError(w, http.StatusNotFound, "not_found", "upload session was not found")
		return
	}
	if offset != current.ReceivedBytes {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":           "offset_mismatch",
			"message":        fmt.Sprintf("server holds %d bytes, not %d", current.ReceivedBytes, offset),
			"received_bytes": current.ReceivedBytes,
			"size_bytes":     current.SizeBytes,
		})
		return
	}
	if current.ReceivedBytes+length > current.SizeBytes {
		writeError(w, http.StatusBadRequest, "invalid_upload", "chunk runs past the declared archive size")
		return
	}
	part, err := os.OpenFile(s.uploadPartPath(current.ID), os.O_WRONLY, 0o640)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "storage_error", "uploaded bytes could not be stored")
		return
	}
	// A previous chunk may have been torn by a crash: the file is cut back to the
	// offset the session document vouches for, then appended to.
	if err := part.Truncate(current.ReceivedBytes); err != nil {
		_ = part.Close()
		writeError(w, http.StatusInternalServerError, "storage_error", "uploaded bytes could not be stored")
		return
	}
	if _, err := part.Seek(current.ReceivedBytes, io.SeekStart); err != nil {
		_ = part.Close()
		writeError(w, http.StatusInternalServerError, "storage_error", "uploaded bytes could not be stored")
		return
	}
	written, writeErr := io.Copy(part, http.MaxBytesReader(w, r.Body, length))
	syncErr := part.Sync()
	closeErr := part.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil || written != length {
		writeError(w, http.StatusBadRequest, "invalid_upload", "chunk could not be written completely")
		return
	}
	current.ReceivedBytes += written
	current.UpdatedAt = time.Now().UTC()
	current.ExpiresAt = current.UpdatedAt.Add(uploadSessionTTL)
	if err := s.writeUploadSession(current); err != nil {
		writeError(w, http.StatusInternalServerError, "storage_error", "uploaded bytes could not be recorded")
		return
	}
	writeJSON(w, http.StatusOK, uploadSessionView(current))
}

// completeUploadSession hands the assembled bytes to the scanner and commits the
// result. The staged file is moved out of the session before scanning so a
// racing append during the scan cannot change what is being scanned.
func (s *Store) completeUploadSession(w http.ResponseWriter, version Version, stored uploadSession) {
	if archiveUploadBlocked(version) {
		writeError(w, http.StatusConflict, "immutable_version", "version archive cannot be replaced")
		return
	}
	s.uploadMu.Lock()
	current, found := s.readUploadSession(stored.ID)
	if !found {
		s.uploadMu.Unlock()
		writeError(w, http.StatusNotFound, "not_found", "upload session was not found")
		return
	}
	if current.ReceivedBytes != current.SizeBytes {
		s.uploadMu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":           "upload_incomplete",
			"message":        fmt.Sprintf("server holds %d of %d bytes", current.ReceivedBytes, current.SizeBytes),
			"received_bytes": current.ReceivedBytes,
			"size_bytes":     current.SizeBytes,
		})
		return
	}
	staged := filepath.Join(s.uploadsDir(), current.ID+".staged")
	if err := os.Rename(s.uploadPartPath(current.ID), staged); err != nil {
		s.uploadMu.Unlock()
		writeError(w, http.StatusInternalServerError, "storage_error", "the uploaded file could not be handed to the scanner")
		return
	}
	s.dropUploadSession(current.ID)
	s.uploadMu.Unlock()
	defer os.Remove(staged)

	s.mu.RLock()
	isSpritepack := false
	for _, mod := range s.Catalog.Mods {
		if mod.ID == version.ModID {
			isSpritepack = mod.Category == "spritepack"
			break
		}
	}
	s.mu.RUnlock()

	archivePath, size, hash, report, err := s.finalizeStagedArchive(staged, archiveFileBase(current.VersionID, current.Platform), current.SizeBytes, "", isSpritepack)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_archive", err.Error())
		return
	}
	// finalizeStagedArchive renamed the staged file into the archives directory,
	// so the deferred removal above is a no-op on success.
	s.commitArchiveUpload(w, current.VersionID, current.Platform, archivePath, size, hash, report, version.ModID)
}

// finalizeStagedArchive turns an already-written ZIP file into a stored archive:
// it verifies the declared size, hashes the bytes, scans them, and renames the
// file to an immutable name. Both upload paths end here, so the "what a stored
// archive means" rules (size ceiling, installable content) cannot drift apart.
func (s *Store) finalizeStagedArchive(stagedPath, base string, expectSize int64, digest string, isSpritepack bool) (string, int64, string, packagezip.Report, error) {
	info, err := os.Stat(stagedPath)
	if err != nil {
		return "", 0, "", packagezip.Report{}, errors.New("uploaded file was not found")
	}
	size := info.Size()
	limit := s.archiveLimit()
	if size <= 0 {
		return "", 0, "", packagezip.Report{}, errors.New("archive is empty")
	}
	if size > limit {
		return "", 0, "", packagezip.Report{}, fmt.Errorf("%w: archive exceeds %d MiB limit", errArchiveRejected, limit>>20)
	}
	if expectSize > 0 && size != expectSize {
		return "", 0, "", packagezip.Report{}, fmt.Errorf("%w: stored %d bytes, expected %d", errArchiveRejected, size, expectSize)
	}
	if digest == "" {
		hashFile, err := os.Open(stagedPath)
		if err != nil {
			return "", 0, "", packagezip.Report{}, err
		}
		digest, err = hashReader(hashFile)
		_ = hashFile.Close()
		if err != nil {
			return "", 0, "", packagezip.Report{}, err
		}
	}
	// Scan straight off the file: *os.File is an io.ReaderAt, so a large archive
	// never has to be loaded into the heap just to be inspected.
	scanFile, err := os.Open(stagedPath)
	if err != nil {
		return "", 0, "", packagezip.Report{}, err
	}
	report, scanErr := scanArchiveReader(scanFile, size, isSpritepack, archiveScanLimits(limit))
	_ = scanFile.Close()
	if scanErr != nil {
		return "", 0, "", packagezip.Report{}, fmt.Errorf("%w: %v", errArchiveRejected, scanErr)
	}
	if err := requireInstallableFiles(report); err != nil {
		return "", 0, "", packagezip.Report{}, err
	}
	token, err := randomToken()
	if err != nil {
		return "", 0, "", packagezip.Report{}, err
	}
	final := filepath.Join(s.DataDir, "archives", base+"-"+token[:12]+".zip")
	if err := os.Rename(stagedPath, final); err != nil {
		return "", 0, "", packagezip.Report{}, err
	}
	return final, size, digest, report, nil
}

// hashReader is the streaming SHA-256 used for stored archives, so hashing a
// gigabyte never costs a gigabyte of heap.
func hashReader(r io.Reader) (string, error) {
	h := sha256.New()
	if _, err := io.Copy(h, r); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
