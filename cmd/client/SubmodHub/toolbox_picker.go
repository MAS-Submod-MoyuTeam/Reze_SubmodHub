//go:build !browser

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// 桌面与 Android 都有系统文件选择器（Android 侧是 SAF，结果被复制进应用缓存后
// 以真实路径回调），所以工具箱可以真正让用户挑文件。
const toolboxCanPickLocalArchive = true

func pickLocalArchivePath() (string, error) {
	return application.Get().Dialog.OpenFile().
		CanChooseFiles(true).
		CanChooseDirectories(false).
		AddFilter("ZIP", "*.zip").
		SetTitle("选择要安装的 ZIP").
		PromptForSingleSelection()
}
