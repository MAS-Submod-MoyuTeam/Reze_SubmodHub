package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 一次性回归：精灵包列表的响应体必须保持 KB 级。
//
// 事故形态是 `Spritepack.Preview` 内联 base64，几十个精灵包扫出来就是几十 MB 的
// JSON，Android 端在 WailsJSBridge.escapeJsString 里翻倍扩容时 OOM
// （Failed to allocate a110180744 byte with 94MB until OOM）。这条用例守住两件事：
// 列表里不出现 base64，图片仍能按 preview_url 取到。
func TestSpritepackListStaysSmallAndServesThumbsByURL(t *testing.T) {
	root := t.TempDir()
	t.Setenv("APPDATA", filepath.Join(root, "no-renpy-save"))
	game := filepath.Join(root, "game")
	for _, dir := range []string{"mod_assets/monika/j", "mod_assets/monika/a", "mod_assets/thumbs"} {
		if err := os.MkdirAll(filepath.Join(game, filepath.FromSlash(dir)), 0755); err != nil {
			t.Fatal(err)
		}
	}
	const packCount = 12
	for i := 0; i < packCount; i++ {
		name := "pack" + string(rune('a'+i))
		spec := `{"type":0,"name":"` + name + `","img_sit":"` + name + `","select_info":{"display_name":"Pack ` + name + `","thumb":"` + name + `"}}`
		if err := os.WriteFile(filepath.Join(game, "mod_assets", "monika", "j", name+".json"), []byte(spec), 0644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(game, "mod_assets", "monika", "a", "acs-"+name+"-0.png"), []byte("image"), 0644); err != nil {
			t.Fatal(err)
		}
		writeTestPNG(t, filepath.Join(game, "mod_assets", "thumbs", "acs-"+name+".png"), 640, 360)
	}
	service := &DesktopService{root: root}

	items, err := service.ScanInstalledSpritepacks()
	if err != nil || len(items) != packCount {
		t.Fatalf("scan: %d items, %v", len(items), err)
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		t.Fatal(err)
	}
	// 12 张 640x360 的原图按 base64 内联会逼近 1 MB；这里要求整包列表远小于它。
	if len(encoded) > 8<<10 {
		t.Fatalf("spritepack list is %d bytes; images must not be inlined", len(encoded))
	}
	if bytes.Contains(encoded, []byte("base64")) {
		t.Fatalf("spritepack list still carries a data URL: %s", encoded)
	}
	for _, item := range items {
		if !strings.HasPrefix(item.PreviewURL, spriteThumbRoute) {
			t.Fatalf("preview_url should point at the local route, got %q", item.PreviewURL)
		}
	}

	handler := spriteThumbHandler(service)
	for _, item := range items {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, item.PreviewURL, nil))
		if recorder.Code != http.StatusOK {
			t.Fatalf("thumb %s: status %d", item.PreviewURL, recorder.Code)
		}
		if got := recorder.Header().Get("Content-Type"); got != "image/png" {
			t.Fatalf("thumb %s: content-type %q", item.PreviewURL, got)
		}
		decoded, err := png.Decode(bytes.NewReader(recorder.Body.Bytes()))
		if err != nil {
			t.Fatalf("thumb %s is not a PNG: %v", item.PreviewURL, err)
		}
		if longest := max(decoded.Bounds().Dx(), decoded.Bounds().Dy()); longest > spriteThumbMaxSide {
			t.Fatalf("thumb %s not downscaled: %dx%d", item.PreviewURL, decoded.Bounds().Dx(), decoded.Bounds().Dy())
		}
		if recorder.Body.Len() > 64<<10 {
			t.Fatalf("thumb %s is %d bytes; downscaling should keep it small", item.PreviewURL, recorder.Body.Len())
		}
	}
}

func TestSpriteThumbRouteRejectsTraversalAndUnknownShapes(t *testing.T) {
	root := t.TempDir()
	thumbs := filepath.Join(root, "game", "mod_assets", "thumbs")
	if err := os.MkdirAll(thumbs, 0755); err != nil {
		t.Fatal(err)
	}
	writeTestPNG(t, filepath.Join(thumbs, "acs-ok.png"), 64, 64)
	if err := os.WriteFile(filepath.Join(root, "secret.png"), []byte("secret"), 0644); err != nil {
		t.Fatal(err)
	}
	handler := spriteThumbHandler(&DesktopService{root: root})
	for _, path := range []string{
		spriteThumbRoute + "../secret.png",
		spriteThumbRoute + "..%2Fsecret.png",
		spriteThumbRoute + "acs-ok.jpg",
		spriteThumbRoute + "",
		spriteThumbRoute + "nope.png",
	} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code != http.StatusNotFound {
			t.Fatalf("%s should 404, got %d", path, recorder.Code)
		}
	}

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, spriteThumbURL("acs-ok.png"), nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("valid thumb should serve, got %d", recorder.Code)
	}
}

func TestSpriteThumbRouteWithoutMASRootIs404(t *testing.T) {
	handler := spriteThumbHandler(&DesktopService{})
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, spriteThumbURL("acs-ok.png"), nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("unconfigured MAS root should 404, got %d", recorder.Code)
	}
}

func TestWithLocalRoutesKeepsOtherPaths(t *testing.T) {
	root := t.TempDir()
	thumbs := filepath.Join(root, "game", "mod_assets", "thumbs")
	if err := os.MkdirAll(thumbs, 0755); err != nil {
		t.Fatal(err)
	}
	writeTestPNG(t, filepath.Join(thumbs, "acs-ok.png"), 32, 32)
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("frontend"))
	})
	handler := withLocalRoutes(next, &DesktopService{root: root})

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))
	if recorder.Body.String() != "frontend" {
		t.Fatalf("non-thumb path should reach the next handler, got %q", recorder.Body.String())
	}

	recorder = httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, spriteThumbURL("acs-ok.png"), nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("thumb route should bypass the frontend handler, got %d", recorder.Code)
	}
}

func TestDownscaleSpriteThumbKeepsAspectAndAlpha(t *testing.T) {
	source := image.NewRGBA(image.Rect(0, 0, 800, 400))
	for y := 0; y < 400; y++ {
		for x := 0; x < 800; x++ {
			source.SetRGBA(x, y, color.RGBA{R: 200, G: 40, B: 90, A: 128})
		}
	}
	scaled := downscaleSpriteThumb(source, 100)
	if scaled.Bounds().Dx() != 100 || scaled.Bounds().Dy() != 50 {
		t.Fatalf("expected 100x50, got %dx%d", scaled.Bounds().Dx(), scaled.Bounds().Dy())
	}
	r, g, b, a := scaled.At(10, 10).RGBA()
	// 800x400 全是同一个半透明像素：区域平均不应该改变颜色本身。
	if r>>8 < 190 || r>>8 > 210 || g>>8 < 30 || g>>8 > 50 || b>>8 < 80 || b>>8 > 100 || a>>8 < 118 || a>>8 > 138 {
		t.Fatalf("downscale shifted colours: %d %d %d %d", r>>8, g>>8, b>>8, a>>8)
	}
}

func writeTestPNG(t *testing.T, path string, width, height int) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: uint8((x + y) % 256), A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0644); err != nil {
		t.Fatal(err)
	}
}
