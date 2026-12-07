//go:build !android

package main

import (
	"os/exec"
	"runtime"
)

// 桌面端沿用系统自带的打开器（与 Wails 内部 `internal/browser` 同一套命令）：
// Windows 用 rundll32 调默认浏览器，macOS 用 open，其余用 xdg-open。
func openExternalURL(target string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", target)
	case "darwin":
		cmd = exec.Command("open", target)
	default:
		cmd = exec.Command("xdg-open", target)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
