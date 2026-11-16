package tailnet

import (
	"os"
	"path/filepath"
	"testing"

	"tailscale.com/logpolicy"
)

func TestPrivateRuntimeSuppliesSDKLogStateWithoutHome(t *testing.T) {
	t.Setenv("HOME", "")
	t.Setenv("XDG_CACHE_HOME", "")
	t.Setenv("TS_LOGS_DIR", "")
	t.Setenv("TMPDIR", "")
	root := filepath.Join(t.TempDir(), "private-node")
	if err := preparePrivateRuntime(root); err != nil {
		t.Fatal(err)
	}
	// Exercise the exact upstream function in the Android panic trace, not a mock.
	if got := logpolicy.LogsDir(func(string, ...any) {}); got != filepath.Join(root, "runtime-logs") {
		t.Fatalf("SDK selected a directory outside private node: %q", got)
	}
	file, err := os.CreateTemp(os.Getenv("TMPDIR"), "test-")
	if err != nil {
		t.Fatal(err)
	}
	file.Close()
	if filepath.Dir(file.Name()) != filepath.Join(root, "tmp") {
		t.Fatal("temp outside node")
	}
}

func TestPrivateRuntimeRejectsUnwritableDirectoryBeforeSDK(t *testing.T) {
	t.Setenv("TS_LOGS_DIR", "unchanged")
	root := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(root, []byte("blocked"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := preparePrivateRuntime(root); err == nil {
		t.Fatal("expected directory failure")
	}
	if os.Getenv("TS_LOGS_DIR") != "unchanged" {
		t.Fatal("published failed directory")
	}
}
