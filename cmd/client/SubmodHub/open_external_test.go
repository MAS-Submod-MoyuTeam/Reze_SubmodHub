package main

import "testing"

// 外部地址的入口校验：客户端把它交给系统浏览器，scheme 必须在入口就收窄，
// 不能指望前端过滤（前端只管自己那条链路）。
func TestValidateExternalURL(t *testing.T) {
	accepted := []string{
		"https://github.com/Monika-After-Story/MonikaModDev",
		"http://127.0.0.1:8080/modlist",
		"  https://example.com/a?b=1#c  ",
	}
	for _, raw := range accepted {
		if _, err := validateExternalURL(raw); err != nil {
			t.Fatalf("validateExternalURL(%q) returned error: %v", raw, err)
		}
	}

	rejected := []string{
		"",
		"   ",
		"javascript:alert(1)",
		"file:///data/local/tmp/x",
		"mailto:someone@example.com",
		"intent://scan/#Intent;scheme=zxing;end",
		"https://",
		"/modlist",
	}
	for _, raw := range rejected {
		if _, err := validateExternalURL(raw); err == nil {
			t.Fatalf("validateExternalURL(%q) should have been rejected", raw)
		}
	}
}

// 被拒绝的地址必须在真正调用系统打开器之前就返回错误：测试进程里不能真的
// 弹出一个浏览器窗口（也不能依赖测试机上装了什么）。
func TestOpenExternalURLRejectsNonHTTPScheme(t *testing.T) {
	service := &DesktopService{}
	if err := service.OpenExternalURL("javascript:alert(1)"); err == nil {
		t.Fatal("OpenExternalURL(javascript:) should fail")
	}
	if err := service.OpenExternalURL("file:///etc/passwd"); err == nil {
		t.Fatal("OpenExternalURL(file:) should fail")
	}
}
