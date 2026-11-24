//go:build browser

package main

import (
	"log"
	"net/http"
)

func main() {
	service := NewDesktopService()
	mux := http.NewServeMux()
	mux.Handle("/local/", browserServiceHandler(service))
	// 与 Android/桌面同一条本地资源路由：浏览器调试模式下 `<img>` 也要能取到
	// 精灵包缩略图，否则只能看到占位图。
	mux.Handle(spriteThumbRoute, spriteThumbHandler(service))
	log.Println("browser bridge listening on http://127.0.0.1:18083")
	log.Fatal(http.ListenAndServe("127.0.0.1:18083", mux))
}
