package httpapi

import (
	"context"
	"testing"
)

// The download file name is the uploaded object name: Cloudreve builds
// Content-Disposition from it and signs it into the link, so a query parameter,
// the anchor `download` attribute (cross-origin) and this server are all unable
// to rename the file afterwards. Anything but the published asset name therefore
// reaches the user as a name the page never showed.
func TestAppObjectNameIsThePublishedAssetName(t *testing.T) {
	for _, asset := range []string{
		"submodhub-windows-amd64.exe",
		"submodhub-android-arm64-0.10.7.apk",
		"updater.exe",
	} {
		if got := appObjectName(asset); got != asset {
			t.Fatalf("appObjectName(%q) = %q", asset, got)
		}
	}
	// A retry moves off the name, and its leftover must stay collectable: the
	// extension stays last.
	if got := appObjectNonceName("submodhub-windows-amd64.exe", "0123456789ab"); got != "submodhub-windows-amd64-0123456789ab.exe" {
		t.Fatalf("nonce name: %q", got)
	}
	if got := appObjectNonceName("submodhub-android-arm64-0.10.7.apk", "0123456789ab"); got != "submodhub-android-arm64-0.10.7-0123456789ab.apk" {
		t.Fatalf("nonce name: %q", got)
	}
}

// Only a name an older rule produced is worth re-uploading. The retry name counts
// as current: flipping it back to the plain name on every pass would fail the
// read-back again and take another nonce — an upload loop that never converges.
func TestAppObjectNameIsCurrentAcceptsThisRuleAndRejectsTheOlderOne(t *testing.T) {
	const asset = "submodhub-windows-amd64.exe"
	for _, tc := range []struct {
		objectName string
		want       bool
	}{
		{"submodhub-windows-amd64.exe", true},
		{"submodhub-windows-amd64-0123456789ab.exe", true},
		// The rule this one replaced, and its own read-back residual.
		{"app-v9.9.9-abcdefabcdef-submodhub-windows-amd64.exe", false},
		{"app-v9.9.9-abcdefabcdef-submodhub-windows-amd64.exe-0123456789ab", false},
		// A different asset, and a truncated name.
		{"submodhub-windows-arm64.exe", false},
		{"submodhub-windows-amd64", false},
	} {
		if got := appObjectNameIsCurrent(tc.objectName, asset); got != tc.want {
			t.Errorf("appObjectNameIsCurrent(%q) = %v, want %v", tc.objectName, got, tc.want)
		}
	}
}

// A row left ready by the naming rule this one replaced still points at an object
// whose name would be delivered as the file name. Bytes being current is not
// enough: the row has to be re-uploaded under the published asset name, while a
// row already named the way this rule names things stays untouched.
func TestAppMirrorReconcileReuploadsRowsNamedByAnOlderRule(t *testing.T) {
	release := newFakeAppRelease(t)
	s := newAppUpdateStore(t, release, []DeliveryNode{cloudreveTestNode()})
	if err := s.refreshAppRelease(context.Background(), true); err != nil {
		t.Fatalf("refresh: %v", err)
	}
	rel, sums, _ := s.appReleaseSnapshot()
	if err := s.reconcileAppMirrors(rel, sums); err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	// One row carries the older rule's name; the other keeps a retry name this
	// rule can still deliver.
	for i := range s.Catalog.AppAssetMirrors {
		row := &s.Catalog.AppAssetMirrors[i]
		row.State = "ready"
		row.FileID = "file-" + row.AssetName
		if i == 0 {
			row.ObjectName = appObjectNonceName(row.AssetName, "0123456789ab")
			continue
		}
		row.ObjectName = "app-" + rel.TagName + "-" + sums[row.AssetName][:12] + "-" + row.AssetName
	}

	if err := s.reconcileAppMirrors(rel, sums); err != nil {
		t.Fatalf("reconcile older rule: %v", err)
	}
	for i, row := range s.Catalog.AppAssetMirrors {
		if i == 0 {
			if row.State != "ready" || row.FileID == "" {
				t.Fatalf("a retry name this rule can deliver must be left alone: %+v", row)
			}
			continue
		}
		if row.ObjectName != row.AssetName || row.State == "ready" || row.FileID != "" {
			t.Fatalf("a row naming an object from the older rule must be re-uploaded: %+v", row)
		}
	}

	// The rule must converge: once every row names an object this rule delivers, a
	// further pass changes nothing.
	before := s.Catalog.AppAssetMirrors
	if err := s.reconcileAppMirrors(rel, sums); err != nil {
		t.Fatalf("reconcile again: %v", err)
	}
	for i, row := range s.Catalog.AppAssetMirrors {
		if row.State != before[i].State || row.ObjectName != before[i].ObjectName {
			t.Fatalf("reconciliation must be idempotent: %+v → %+v", before[i], row)
		}
	}
}
