package cloudreve

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
)

// stableNameProvider is a directory whose one file keeps its name across
// releases, which is the shape an installer mirror needs: the object name is the
// download file name, so a new release has to take the name over.
type stableNameProvider struct {
	mu      sync.Mutex
	objects []Object
	uploads []string
	deletes []string
}

func (p *stableNameProvider) server(t *testing.T, uploaded Object) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		defer p.mu.Unlock()
		switch {
		case strings.HasSuffix(r.URL.Path, "session"):
			fmt.Fprint(w, `{"code":0}`)
		case r.Method == http.MethodGet && r.URL.Path == "/directory/SubmodHub":
			json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{
				"objects": p.objects,
				"policy":  map[string]any{"id": "p", "type": "local"},
			}})
		case r.Method == http.MethodDelete && r.URL.Path == "/object":
			var payload struct {
				Items []string `json:"items"`
			}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Errorf("delete payload: %v", err)
			}
			p.deletes = append(p.deletes, payload.Items...)
			p.objects = slices.DeleteFunc(p.objects, func(o Object) bool { return slices.Contains(payload.Items, o.ID) })
			fmt.Fprint(w, `{"code":0}`)
		case r.Method == http.MethodPut && r.URL.Path == "/file/upload":
			var payload struct {
				Name string `json:"name"`
			}
			json.NewDecoder(r.Body).Decode(&payload)
			p.uploads = append(p.uploads, payload.Name)
			fmt.Fprint(w, `{"code":0,"data":{"sessionID":"s1","chunkSize":0,"uploadURLs":[],"credential":""}}`)
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/file/upload/s1/"):
			p.objects = append(p.objects, uploaded)
			fmt.Fprint(w, `{"code":0}`)
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			fmt.Fprint(w, `{"code":404}`)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

// A release that changes the bytes must take the name over: two objects sharing a
// name cannot coexist, and a versioned sibling would reach the user as a
// versioned file name.
func TestUploadReplacingRetiresThePreviousReleaseBeforeTakingTheName(t *testing.T) {
	p := &stableNameProvider{objects: []Object{{ID: "prev", Name: "submodhub-windows-amd64.exe", Type: "file", Size: 11}}}
	srv := p.server(t, Object{ID: "next", Name: "submodhub-windows-amd64.exe", Type: "file", Size: 12})
	c, _ := New(Config{BaseURL: srv.URL, AllowInsecureForTesting: true})

	obj, err := c.UploadReplacing(context.Background(), "/SubmodHub", "submodhub-windows-amd64.exe", strings.NewReader("twelve bytes"), 12)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	if obj.ID != "next" || obj.Name != "submodhub-windows-amd64.exe" {
		t.Fatalf("uploaded object: %+v", obj)
	}
	if !slices.Equal(p.deletes, []string{"prev"}) {
		t.Fatalf("the replaced release must be retired first: %+v", p.deletes)
	}
	if !slices.Equal(p.uploads, []string{"submodhub-windows-amd64.exe"}) {
		t.Fatalf("exactly one upload under the stable name: %+v", p.uploads)
	}
	if len(p.objects) != 1 || p.objects[0].ID != "next" {
		t.Fatalf("the directory must end up with one installer: %+v", p.objects)
	}
}

// An interrupted pass must not upload the same bytes twice: an object that already
// holds the name with the declared size is reused. The caller still reads it back,
// so a size match is never taken as proof of content.
func TestUploadReplacingReusesTheObjectAlreadyHoldingTheName(t *testing.T) {
	p := &stableNameProvider{objects: []Object{{ID: "present", Name: "submodhub-windows-amd64.exe", Type: "file", Size: 12}}}
	srv := p.server(t, Object{})
	c, _ := New(Config{BaseURL: srv.URL, AllowInsecureForTesting: true})

	obj, err := c.UploadReplacing(context.Background(), "/SubmodHub", "submodhub-windows-amd64.exe", strings.NewReader("twelve bytes"), 12)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	if obj.ID != "present" {
		t.Fatalf("existing object must be reused: %+v", obj)
	}
	if len(p.uploads) != 0 || len(p.deletes) != 0 {
		t.Fatalf("reuse must not touch the provider: uploads=%+v deletes=%+v", p.uploads, p.deletes)
	}
}

// A directory holding the name cannot be replaced as if it were a file, and
// uploading beside it would produce two objects with one name.
func TestUploadReplacingRefusesANameHeldByADirectory(t *testing.T) {
	p := &stableNameProvider{objects: []Object{{ID: "folder", Name: "submodhub-windows-amd64.exe", Type: "dir"}}}
	srv := p.server(t, Object{})
	c, _ := New(Config{BaseURL: srv.URL, AllowInsecureForTesting: true})

	if _, err := c.UploadReplacing(context.Background(), "/SubmodHub", "submodhub-windows-amd64.exe", strings.NewReader("twelve bytes"), 12); err == nil || err.Error() != "cloudreve_object_conflict" {
		t.Fatalf("a directory holding the name must be a conflict: %v", err)
	}
	if len(p.uploads) != 0 {
		t.Fatalf("nothing may be uploaded: %+v", p.uploads)
	}
}
