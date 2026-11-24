package main

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// 精灵包缩略图不走 RPC 返回值。
//
// 以前 `Spritepack.Preview` 是 `data:image/png;base64,...`：装了几十个精灵包的
// MAS 目录一次性扫描出来就是几十 MB 的 JSON。Android 端唯一的 RPC 通道是
// WebView.evaluateJavascript(大字符串)，JVM 侧还要再转义一遍（见 WailsJSBridge），
// 26 MB 的响应体就能把 256 MB 的进程堆直接打爆（Failed to allocate a110180744 byte）。
//
// 这里改成和 `MainActivity` 的 `/__capture__/` 同一套做法：列表只给一条 URL，
// 图片由 WebView 自己按 URL 取。响应体从几十 MB 降到一条路径，字节走 JNI 的
// byte[]（不经过 Java String，不转义、不按字符翻倍）。
//
// 顺带降采样：卡片在 CSS 里是 96px，直接给 WebView 一张 1254x704 的原图，
// 渲染进程光位图就要 3.5 MB/张，几十张同样是内存事故。最长边 192px 足够 2x 屏。

const (
	// spriteThumbRoute 是客户端资源通道上的本地路由前缀。
	// 与 `/__capture__/` 一致：`https://wails.localhost/__spritethumb__/<name>.png`
	// 在 Android 由 MainActivity 的 assetLoader 转给 Go 资源处理器。
	spriteThumbRoute = "/__spritethumb__/"
	// spriteThumbMaxSide 是降采样后的最长边。
	spriteThumbMaxSide = 192
	// spriteThumbMaxSourceBytes 限制原图大小，超过就当作没有缩略图。
	spriteThumbMaxSourceBytes = 32 << 20
	// spriteThumbCacheBytes 限制内存缓存总量。
	spriteThumbCacheBytes = 16 << 20
)

// spriteThumbNamePattern 只放行 `<thumb>.png`：`thumb` 来自精灵包 JSON 的
// select_info.thumb，前缀是 acs-/hair-/clothes-。先卡正则，路径穿越和任意
// 扩展名都进不来。
var spriteThumbNamePattern = regexp.MustCompile(`^[a-zA-Z0-9_-]+\.png$`)

var errSpriteThumbUnusable = errors.New("sprite_thumb_unusable")

// spriteThumbFileName 由缩略图前缀和 thumb 代码拼出 MAS 的缩略图文件名。
func spriteThumbFileName(thumbPrefix, thumb string) string {
	return thumbPrefix + thumb + ".png"
}

// spriteThumbURL 是写进 `Spritepack.PreviewURL` 的相对路径，前端按页面 origin
// 解析成绝对地址后交给 <img>。
func spriteThumbURL(fileName string) string {
	return spriteThumbRoute + fileName
}

// spriteThumbDir 返回当前活动实例的缩略图目录；没有配置根目录时返回空串。
func (s *DesktopService) spriteThumbDir() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.root == "" {
		return ""
	}
	return filepath.Join(s.root, "game", "mod_assets", "thumbs")
}

// withLocalRoutes 在转发给静态资源/API 代理之前，先接住客户端的本地资源路由。
func withLocalRoutes(next http.Handler, service *DesktopService) http.Handler {
	thumbs := spriteThumbHandler(service)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, spriteThumbRoute) {
			thumbs.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// spriteThumbHandler 按 URL 现做缩略图。任何失败都回 404：前端 <img> 走 onError
// 退回占位图，比给一个 500 更安静。
func spriteThumbHandler(service *DesktopService) http.Handler {
	cache := &spriteThumbCache{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method_not_allowed", http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, spriteThumbRoute)
		if !spriteThumbNamePattern.MatchString(name) {
			http.NotFound(w, r)
			return
		}
		data, err := cache.load(service, name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write(data)
	})
}

type spriteThumbCacheEntry struct {
	data    []byte
	modTime int64
	size    int64
}

type spriteThumbCache struct {
	mu    sync.Mutex
	items map[string]spriteThumbCacheEntry
	order []string
	total int
}

func (c *spriteThumbCache) load(service *DesktopService, name string) ([]byte, error) {
	dir := service.spriteThumbDir()
	if dir == "" {
		return nil, errors.New("mas_root_not_configured")
	}
	path := filepath.Join(dir, name)
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.IsDir() || info.Size() <= 0 || info.Size() > spriteThumbMaxSourceBytes {
		return nil, errSpriteThumbUnusable
	}
	if cached, ok := c.get(name, info); ok {
		return cached, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	thumb, err := downscalePNG(raw, spriteThumbMaxSide)
	if err != nil {
		return nil, err
	}
	c.put(name, info, thumb)
	return thumb, nil
}

func (c *spriteThumbCache) get(name string, info os.FileInfo) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.items[name]
	if !ok || entry.modTime != info.ModTime().UnixNano() || entry.size != info.Size() {
		return nil, false
	}
	return entry.data, true
}

func (c *spriteThumbCache) put(name string, info os.FileInfo, data []byte) {
	if len(data) > spriteThumbCacheBytes {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.items == nil {
		c.items = make(map[string]spriteThumbCacheEntry)
	}
	if old, ok := c.items[name]; ok {
		c.total -= len(old.data)
	} else {
		c.order = append(c.order, name)
	}
	c.items[name] = spriteThumbCacheEntry{data: data, modTime: info.ModTime().UnixNano(), size: info.Size()}
	c.total += len(data)
	for c.total > spriteThumbCacheBytes && len(c.order) > 0 {
		oldest := c.order[0]
		c.order = c.order[1:]
		if entry, ok := c.items[oldest]; ok {
			c.total -= len(entry.data)
			delete(c.items, oldest)
		}
	}
}

// downscalePNG 解码 PNG 并按最长边缩放到 maxSide，再编码回 PNG（保留透明通道）。
func downscalePNG(src []byte, maxSide int) ([]byte, error) {
	decoded, err := png.Decode(bytes.NewReader(src))
	if err != nil {
		return nil, err
	}
	scaled := downscaleSpriteThumb(decoded, maxSide)
	var buf bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.DefaultCompression}
	if err := encoder.Encode(&buf, scaled); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// downscaleSpriteThumb 用区域平均（box filter）把图片缩到最长边 maxSide。
// 目标像素对应的源矩形最多取 8x8 个采样点求平均，既抑制锯齿，也不让耗
// 随着原图分辨率无限增长。
func downscaleSpriteThumb(src image.Image, maxSide int) *image.RGBA {
	bounds := src.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= 0 || height <= 0 || maxSide <= 0 {
		return image.NewRGBA(image.Rect(0, 0, 0, 0))
	}
	dstWidth, dstHeight := width, height
	if longest := max(width, height); longest > maxSide {
		scale := float64(maxSide) / float64(longest)
		dstWidth = max(int(float64(width)*scale+0.5), 1)
		dstHeight = max(int(float64(height)*scale+0.5), 1)
	}
	// 目标是预乘 alpha 的 RGBA：源像素的 RGBA() 本身就是预乘值，直接求平均
	// 不会在半透明边缘产生偏色；png 编码器负责转回非预乘。
	dst := image.NewRGBA(image.Rect(0, 0, dstWidth, dstHeight))
	for dy := 0; dy < dstHeight; dy++ {
		y0 := bounds.Min.Y + dy*height/dstHeight
		y1 := bounds.Min.Y + (dy+1)*height/dstHeight
		if y1 <= y0 {
			y1 = y0 + 1
		}
		stepY := (y1-y0)/8 + 1
		for dx := 0; dx < dstWidth; dx++ {
			x0 := bounds.Min.X + dx*width/dstWidth
			x1 := bounds.Min.X + (dx+1)*width/dstWidth
			if x1 <= x0 {
				x1 = x0 + 1
			}
			stepX := (x1-x0)/8 + 1
			var sumR, sumG, sumB, sumA, samples uint64
			for y := y0; y < y1; y += stepY {
				for x := x0; x < x1; x += stepX {
					r, g, bl, a := src.At(x, y).RGBA()
					sumR += uint64(r)
					sumG += uint64(g)
					sumB += uint64(bl)
					sumA += uint64(a)
					samples++
				}
			}
			if samples == 0 {
				samples = 1
			}
			dst.SetRGBA(dx, dy, color.RGBA{
				R: uint8(sumR / samples >> 8),
				G: uint8(sumG / samples >> 8),
				B: uint8(sumB / samples >> 8),
				A: uint8(sumA / samples >> 8),
			})
		}
	}
	return dst
}
