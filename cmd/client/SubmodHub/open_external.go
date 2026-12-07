package main

import (
	"fmt"
	"net/url"
	"strings"
)

// validateExternalURL 只放行 http(s)。
//
// 这个地址最终会交给系统浏览器（Android 是 Intent.ACTION_VIEW），`file:` 或
// `javascript:` 这类 scheme 在别的处理程序里可能变成本机文件或脚本动作，所以
// 拦在入口而不是指望前端。
func validateExternalURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("empty_url")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid_url")
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http", "https":
	default:
		return "", fmt.Errorf("unsupported_scheme")
	}
	if parsed.Host == "" {
		return "", fmt.Errorf("missing_host")
	}
	return parsed.String(), nil
}

// OpenExternalURL 在系统浏览器里打开外部网站。
//
// 为什么不再用 Wails 的 `Browser.OpenURL`：那一条在 Android 上落到
// `internal/browser` 的 `xdg-open` 分支（`browser_other.go` 的构建标签是
// `!darwin && !windows`）。Android 根本没有这个可执行文件，`exec.Start` 直接
// 返回错误，界面上的表现就是「点了继续访问，什么都没发生」。
//
// Android 必须走 native bridge 的 Intent.ACTION_VIEW —— 也就是
// `application.Android.OpenURL`（见 open_external_android.go），它落到
// WailsBridge.openURL：`new Intent(Intent.ACTION_VIEW, uri)` 加
// `FLAG_ACTIVITY_NEW_TASK`，和原生应用里打开外部链接的做法一致。
func (s *DesktopService) OpenExternalURL(rawURL string) error {
	target, err := validateExternalURL(rawURL)
	if err != nil {
		return err
	}
	return openExternalURL(target)
}
