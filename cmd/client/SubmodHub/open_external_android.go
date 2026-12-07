//go:build android

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// Android 上用 native bridge 唤起系统浏览器：WailsBridge.openURL 会发
// Intent.ACTION_VIEW（带 FLAG_ACTIVITY_NEW_TASK），由系统决定用哪个浏览器或
// 支持该站点的应用打开。
//
// 不能在这里退化成 `exec.Command("xdg-open")`：Android 上没有这个可执行文件，
// 调用只会得到一个错误，用户看到的就是「没反应」。
func openExternalURL(target string) error {
	application.Android.OpenURL(target)
	return nil
}
