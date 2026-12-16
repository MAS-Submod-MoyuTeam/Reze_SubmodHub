//go:build browser

package main

import "errors"

// 浏览器调试模式没有系统对话框，也拿不到宿主机上的任意路径：前端据此把工具显示
// 成不可用并说明原因，而不是按下去才报错。
const toolboxCanPickLocalArchive = false

func pickLocalArchivePath() (string, error) {
	return "", errors.New("browser_mode_no_file_picker")
}
