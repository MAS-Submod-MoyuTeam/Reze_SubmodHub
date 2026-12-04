package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// newResumableTestServer builds the smallest world a resumable upload needs: one
// author-owned draft version and one logged-in author.
func newResumableTestServer(t *testing.T, version Version) (*Store, *httptest.Server, string) {
	t.Helper()
	store := newPlatformTestStore(t, version)
	token := strings.Repeat("b", 64)
	store.sessions[sessionKey(token)] = authSession{User: authUser{ID: "author"}, Expires: time.Now().Add(time.Hour)}
	server := httptest.NewServer(NewStoreHandler(store))
	t.Cleanup(server.Close)
	return store, server, token
}

type uploadSessionBody struct {
	UploadID      string `json:"upload_id"`
	ReceivedBytes int64  `json:"received_bytes"`
	SizeBytes     int64  `json:"size_bytes"`
	ChunkSize     int64  `json:"chunk_size"`
	Code          string `json:"code"`
}

func decodeUploadBody(t *testing.T, res *http.Response) uploadSessionBody {
	t.Helper()
	var body uploadSessionBody
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("decode %d response: %v", res.StatusCode, err)
	}
	_ = res.Body.Close()
	return body
}

func createArchiveUpload(t *testing.T, server *httptest.Server, token, versionID string, payload map[string]any) (*http.Response, uploadSessionBody) {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, server.URL+"/api/v1/author/versions/"+versionID+"/uploads", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: "submodhub_session", Value: token})
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res, decodeUploadBody(t, res)
}

func putArchiveChunk(t *testing.T, server *httptest.Server, token, versionID, uploadID string, offset int64, chunk []byte) (*http.Response, uploadSessionBody) {
	t.Helper()
	url := server.URL + "/api/v1/author/versions/" + versionID + "/uploads/" + uploadID + "?offset=" + strconv.FormatInt(offset, 10)
	req, err := http.NewRequest(http.MethodPut, url, bytes.NewReader(chunk))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	req.AddCookie(&http.Cookie{Name: "submodhub_session", Value: token})
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res, decodeUploadBody(t, res)
}

func readUploadSession(t *testing.T, server *httptest.Server, token, versionID, uploadID string) (*http.Response, uploadSessionBody) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, server.URL+"/api/v1/author/versions/"+versionID+"/uploads/"+uploadID, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: "submodhub_session", Value: token})
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res, decodeUploadBody(t, res)
}

func completeArchiveUpload(t *testing.T, server *httptest.Server, token, versionID, uploadID string) (*http.Response, map[string]any) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, server.URL+"/api/v1/author/versions/"+versionID+"/uploads/"+uploadID+"/complete", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: "submodhub_session", Value: token})
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var body map[string]any
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("decode complete response %d: %v", res.StatusCode, err)
	}
	return res, body
}

// The whole point of the resumable path: an interrupted transfer continues where
// the server stopped, not where the browser thinks it stopped.
func TestResumableUploadResumesAtServerOffset(t *testing.T) {
	store, server, token := newResumableTestServer(t, Version{})
	archive := makePlatformZip(t, "resume")
	half := len(archive) / 2

	res, created := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod.zip", "size_bytes": len(archive)})
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create session status = %d", res.StatusCode)
	}
	if created.UploadID == "" || created.ReceivedBytes != 0 || created.SizeBytes != int64(len(archive)) {
		t.Fatalf("unexpected session view: %+v", created)
	}

	if res, chunk := putArchiveChunk(t, server, token, "v1", created.UploadID, 0, archive[:half]); res.StatusCode != http.StatusOK {
		t.Fatalf("first chunk status = %d (%s)", res.StatusCode, chunk.Code)
	} else if chunk.ReceivedBytes != int64(half) {
		t.Fatalf("received_bytes after first chunk = %d, want %d", chunk.ReceivedBytes, half)
	}

	// What a reloaded page does: ask for a session with the same fingerprint and
	// get the bytes that already arrived instead of an empty one.
	res, resumed := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod.zip", "size_bytes": len(archive)})
	if res.StatusCode != http.StatusOK {
		t.Fatalf("resume status = %d", res.StatusCode)
	}
	if resumed.UploadID != created.UploadID || resumed.ReceivedBytes != int64(half) {
		t.Fatalf("resume returned %+v, want upload %s at %d bytes", resumed, created.UploadID, half)
	}

	// A stale offset is refused with the true one, so the client resyncs.
	res, mismatch := putArchiveChunk(t, server, token, "v1", created.UploadID, 0, archive[:10])
	if res.StatusCode != http.StatusConflict || mismatch.Code != "offset_mismatch" || mismatch.ReceivedBytes != int64(half) {
		t.Fatalf("stale offset status = %d body = %+v", res.StatusCode, mismatch)
	}

	if res, chunk := putArchiveChunk(t, server, token, "v1", created.UploadID, int64(half), archive[half:]); res.StatusCode != http.StatusOK {
		t.Fatalf("second chunk status = %d (%s)", res.StatusCode, chunk.Code)
	} else if chunk.ReceivedBytes != int64(len(archive)) {
		t.Fatalf("received_bytes after second chunk = %d, want %d", chunk.ReceivedBytes, len(archive))
	}

	res, completed := completeArchiveUpload(t, server, token, "v1", created.UploadID)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("complete status = %d body = %+v", res.StatusCode, completed)
	}
	digest := sha256.Sum256(archive)
	if completed["sha256"] != hex.EncodeToString(digest[:]) {
		t.Fatalf("committed sha256 = %v", completed["sha256"])
	}
	if completed["state"] != "uploaded" {
		t.Fatalf("committed state = %v", completed["state"])
	}
	stored := store.Catalog.Versions["v1"]
	if stored.ArchivePath == "" {
		t.Fatal("version has no archive path after a resumable upload")
	}
	if stored.SizeBytes != int64(len(archive)) {
		t.Fatalf("stored size = %d, want %d", stored.SizeBytes, len(archive))
	}
	// The staging files must be gone, otherwise the same bytes are paid for twice.
	if _, err := os.Stat(store.uploadPartPath(created.UploadID)); !os.IsNotExist(err) {
		t.Fatalf("staged part file still exists: %v", err)
	}
	if _, err := os.Stat(store.uploadMetaPath(created.UploadID)); !os.IsNotExist(err) {
		t.Fatalf("staged session document still exists: %v", err)
	}
}

func TestResumableUploadRejectsUnfinishedComplete(t *testing.T) {
	_, server, token := newResumableTestServer(t, Version{})
	archive := makePlatformZip(t, "partial")
	_, created := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod.zip", "size_bytes": len(archive)})
	putArchiveChunk(t, server, token, "v1", created.UploadID, 0, archive[:len(archive)-1])

	res, body := completeArchiveUpload(t, server, token, "v1", created.UploadID)
	if res.StatusCode != http.StatusConflict || body["code"] != "upload_incomplete" {
		t.Fatalf("incomplete complete status = %d body = %+v", res.StatusCode, body)
	}
	if body["received_bytes"] != float64(len(archive)-1) {
		t.Fatalf("incomplete response lost the resume offset: %+v", body)
	}
}

func TestResumableUploadRejectsChunkPastDeclaredSize(t *testing.T) {
	_, server, token := newResumableTestServer(t, Version{})
	archive := makePlatformZip(t, "oversize")
	_, created := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod.zip", "size_bytes": len(archive) - 4})
	res, body := putArchiveChunk(t, server, token, "v1", created.UploadID, 0, archive)
	if res.StatusCode != http.StatusBadRequest || body.Code != "invalid_upload" {
		t.Fatalf("oversize chunk status = %d body = %+v", res.StatusCode, body)
	}
}

func TestResumableUploadAbortRemovesBytes(t *testing.T) {
	store, server, token := newResumableTestServer(t, Version{})
	archive := makePlatformZip(t, "abort")
	_, created := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod.zip", "size_bytes": len(archive)})
	putArchiveChunk(t, server, token, "v1", created.UploadID, 0, archive[:8])

	req, err := http.NewRequest(http.MethodDelete, server.URL+"/api/v1/author/versions/v1/uploads/"+created.UploadID, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: "submodhub_session", Value: token})
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("abort status = %d", res.StatusCode)
	}
	if _, err := os.Stat(store.uploadPartPath(created.UploadID)); !os.IsNotExist(err) {
		t.Fatalf("aborted upload kept its bytes: %v", err)
	}
	res, _ = readUploadSession(t, server, token, "v1", created.UploadID)
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("aborted session status = %d", res.StatusCode)
	}
}

// A resumable session must not be a second way around the multipart rules:
// another author cannot see or touch it, and the shape conflict still applies.
func TestResumableUploadStaysInsideTheAuthorBoundary(t *testing.T) {
	store, server, token := newResumableTestServer(t, Version{})
	archive := makePlatformZip(t, "owned")
	_, created := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod.zip", "size_bytes": len(archive)})

	intruder := strings.Repeat("c", 64)
	store.sessions[sessionKey(intruder)] = authSession{User: authUser{ID: "someone-else"}, Expires: time.Now().Add(time.Hour)}
	req, err := http.NewRequest(http.MethodGet, server.URL+"/api/v1/author/versions/v1/uploads/"+created.UploadID, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: "submodhub_session", Value: intruder})
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("intruder read status = %d, want 403", res.StatusCode)
	}
	res, _ = createArchiveUpload(t, server, intruder, "v1", map[string]any{"filename": "Other.zip", "size_bytes": len(archive)})
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("intruder create status = %d, want 403", res.StatusCode)
	}

	// The version already ships one shared archive: a platform session would
	// split the version into a shape it cannot represent.
	store.Catalog.Versions["v1"] = Version{ID: "v1", ModID: "m1", State: "uploaded", ArchivePath: "/tmp/whatever.zip"}
	res, body := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod-windows.zip", "size_bytes": len(archive), "platform": "windows"})
	if res.StatusCode != http.StatusConflict || body.Code != "archive_shape_conflict" {
		t.Fatalf("shape conflict status = %d body = %+v", res.StatusCode, body)
	}
}

func TestResumableUploadRejectsNonZipFilename(t *testing.T) {
	_, server, token := newResumableTestServer(t, Version{})
	res, body := createArchiveUpload(t, server, token, "v1", map[string]any{"filename": "Mod.rar", "size_bytes": 10})
	if res.StatusCode != http.StatusBadRequest || body.Code != "invalid_archive" {
		t.Fatalf("non-zip filename status = %d body = %+v", res.StatusCode, body)
	}
}
