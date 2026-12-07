package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// 空事务账本在线上必须是 `[]`。前端把 ListOperations 的返回值当数组用
// （`(await ListOperations()).find(...)`），而 Go 会把 nil 切片序列化成 null，
// 「修复已安装模组」这条路径就会拿到 null 并抛
// `Cannot read properties of null (reading 'find')`。
func TestListOperationsEmptyLedgerSerializesAsArray(t *testing.T) {
	temp := t.TempDir()
	if err := os.MkdirAll(filepath.Join(temp, "game", "Submods"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	service := NewDesktopService()
	service.isAndroidOverride = true
	service.SetStorageAccessProvider(&mockStorageAccessProvider{
		status: AndroidStorageAccessStatus{State: "granted"},
	})
	service.root = temp
	service.state = filepath.Join(temp, ".submodhub", "state")
	service.core = service.newCore(temp, service.state)

	ops, err := service.ListOperations()
	if err != nil {
		t.Fatalf("ListOperations: %v", err)
	}
	if ops == nil {
		t.Fatal("空账本必须返回空切片，nil 切片会被序列化成 null")
	}

	encoded, err := json.Marshal(ops)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if string(encoded) != "[]" {
		t.Fatalf("线上期望 []，实际 %s", encoded)
	}
}
