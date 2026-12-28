package tailnet

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
)

const (
	keyA     = "1234567890abcdef1234567890abcdef"
	keyB     = "1234567890abcdef1234567890abcdee"
	testAuth = "tskey-auth-testfixture"
	testHost = "cetus-phone-01abcdef"
)

func realTempDir(t *testing.T) string {
	t.Helper()
	real, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return real
}

func personalFixture(t *testing.T, base, ref string) *Node {
	t.Helper()
	n, err := NewPersonalNode(base, ref)
	if err != nil {
		t.Fatal(err)
	}
	n.factory = func(dir, hostname, key string) backend {
		if dir != n.stateDir || key != "" || hostname == testHost {
			t.Fatal("borrowed the managed enrollment")
		}
		return &fakeBackend{value: ipnstate.Status{BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/test"}}
	}
	t.Cleanup(func() { n.Stop() })
	return n
}

func marker(t *testing.T, path string) func() {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	return func() {
		t.Helper()
		if data, err := os.ReadFile(path); err != nil || string(data) != "untouched" {
			t.Fatal("unrelated state removed or modified")
		}
	}
}

func TestPersonalNodeIsDormantAndCannotEnroll(t *testing.T) {
	base := realTempDir(t)
	for _, ref := range []string{"", "../cetus-tailnet", strings.ToUpper(keyA), keyA + "x", keyA[:31], keyA + "/network"} {
		if _, err := NewPersonalNode(base, ref); err == nil {
			t.Fatal("invalid key reference accepted")
		}
	}
	for _, path := range []string{"", ".", filepath.Join(base, "cetus-tailnet"), filepath.Join(base, "cetus-personal")} {
		if _, err := NewPersonalNode(path, keyA); err == nil {
			t.Fatal("invalid root accepted")
		}
	}
	n, err := NewPersonalNode(base, keyA)
	if err != nil {
		t.Fatal(err)
	}
	if n.factory != nil {
		t.Fatal("unverified personal enrollment must not wire a real SDK")
	}
	if n.Start() == nil || n.Restart() == nil || n.Login() == nil || n.StartWithAuthKey(testAuth, testHost) == nil || n.Logout() == nil {
		t.Fatal("inactive personal handle authorized a lifecycle action")
	}
	if entries, err := os.ReadDir(base); err != nil || len(entries) != 0 || n.Generation() != 0 {
		t.Fatal("a dormant personal handle touched disk or acquired a generation")
	}
}

func TestPersonalNodesKeepManagedAndPeerStateSeparate(t *testing.T) {
	base := realTempDir(t)
	managedDir := filepath.Join(base, "cetus-tailnet")
	managedState := marker(t, filepath.Join(managedDir, "tsnet", "tailscaled.state"))
	preference := marker(t, filepath.Join(base, "cetus-tailnet-mode.json"))
	managed, err := NewNode(managedDir, "cetus-android")
	if err != nil {
		t.Fatal(err)
	}
	managed.factory = func(string, string, string) backend { return &fakeBackend{} }
	t.Cleanup(func() { managed.Stop() })
	a, b := personalFixture(t, base, keyA), personalFixture(t, base, keyB)
	if a.stateDir == b.stateDir || strings.Contains(a.stateDir, keyA) || !strings.HasPrefix(a.stateDir, filepath.Join(base, "cetus-personal")+string(os.PathSeparator)) {
		t.Fatal("personal root must be independently derived")
	}
	if err := managed.Start(); err != nil {
		t.Fatal(err)
	}
	if a.Start() == nil || a.Logout() == nil || managed.Port() == 0 {
		t.Fatal("second owner interfered with a managed run")
	}
	if err := managed.Stop(); err != nil {
		t.Fatal(err)
	}
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	if a.Login() == nil || a.StartWithAuthKey(testAuth, testHost) == nil || a.start(testAuth, testHost, true) == nil {
		t.Fatal("personal handle accepted managed enrollment or interactive login")
	}
	if got := snapshot(t, a); got["authUrl"] != nil || got["state"] != "needs_login" {
		t.Fatal("personal node leaked an unverified URL or changed state")
	}
	if b.Start() == nil || managed.StartWithAuthKey(testAuth, testHost) == nil || managed.Logout() == nil {
		t.Fatal("concurrent start, enrollment or cleanup accepted")
	}
	if _, err := NewNode(filepath.Dir(a.stateDir), "cetus-android"); err == nil {
		t.Fatal("managed constructor accepted personal root")
	}
	first := a.Generation()
	if first <= 0 || a.Start() != nil || a.Generation() != first {
		t.Fatal("idempotent start changed the run")
	}
	a.mu.Lock()
	old := a.active
	a.mu.Unlock()
	stateA := marker(t, filepath.Join(a.stateDir, "tailscaled.state"))
	if err := a.Restart(); err != nil || a.Generation() <= first || old.ctx.Err() == nil {
		t.Fatal("old generation survived restart")
	}
	late := ipn.Running
	a.applyNotify(old, &ipn.Notify{State: &late})
	if snapshot(t, a)["state"] == "running" {
		t.Fatal("retired callback crossed generation")
	}
	second := a.Generation()
	if err := a.Stop(); err != nil || a.Generation() != 0 || a.Port() != 0 || a.Username() != "" || a.Password() != "" {
		t.Fatal("paused personal node retained transport credentials")
	}
	if err := b.Start(); err != nil || b.Generation() <= second {
		t.Fatal("next target could not acquire a fresh generation")
	}
	stateB := marker(t, filepath.Join(b.stateDir, "tailscaled.state"))
	if err := b.Stop(); err != nil {
		t.Fatal(err)
	}
	if a.Start() == nil || a.Logout() == nil || a.Restart() == nil {
		t.Fatal("retired handle reclaimed a later generation")
	}
	stateA()
	resumed := personalFixture(t, base, keyA)
	if err := resumed.Start(); err != nil {
		t.Fatal(err)
	}
	stateA()
	if err := resumed.Logout(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(a.stateDir); !os.IsNotExist(err) {
		t.Fatal("logout retained the personal SDK directory")
	}
	stateB()
	managedState()
	preference()
	if err := managed.Start(); err != nil {
		t.Fatal(err)
	}
	managedState()
}

func TestDirectoryLockAndAliasedStateCannotBeCleared(t *testing.T) {
	base := realTempDir(t)
	a := personalFixture(t, base, keyA)
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	if lock, err := lockDirectory(filepath.Dir(a.stateDir)); err == nil {
		lock.Close()
		t.Fatal("directory lock allowed a second writer")
	}
	if err := a.Stop(); err != nil {
		t.Fatal(err)
	}
	lock, err := lockDirectory(filepath.Dir(a.stateDir))
	if err != nil {
		t.Fatal(err)
	}
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	managedPath := filepath.Join(base, "cetus-tailnet", "tsnet", "tailscaled.state")
	keep := marker(t, managedPath)
	if err := os.Link(managedPath, filepath.Join(a.stateDir, "alias")); err != nil {
		t.Fatal(err)
	}
	b := personalFixture(t, base, keyA)
	if b.Start() == nil || b.Logout() == nil {
		t.Fatal("hard-linked state accepted")
	}
	keep()
}

func TestPersonalDirectoryRejectsLinkToManagedNode(t *testing.T) {
	base := realTempDir(t)
	managed := filepath.Join(base, "cetus-tailnet")
	keep := marker(t, filepath.Join(managed, "tsnet", "tailscaled.state"))
	n := personalFixture(t, base, keyA)
	if err := os.MkdirAll(filepath.Dir(filepath.Dir(n.stateDir)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(managed, filepath.Dir(n.stateDir)); err != nil {
		t.Skipf("directory links unavailable on host: %v", err)
	}
	if n.Start() == nil || n.Logout() == nil {
		t.Fatal("followed a link into managed state")
	}
	keep()
}

type failedStartBackend struct{ fakeBackend }

func (*failedStartBackend) start() error { return errors.New("private SDK error") }

func TestPersonalStartFailureReleasesTheLease(t *testing.T) {
	base := realTempDir(t)
	a := personalFixture(t, base, keyA)
	a.factory = func(string, string, string) backend { return &failedStartBackend{} }
	if err := a.Start(); err == nil || err.Error() != "node_start_failed" || a.Generation() != 0 {
		t.Fatal("failed startup leaked state or backend details")
	}
	if err := personalFixture(t, base, keyB).Start(); err != nil {
		t.Fatal(err)
	}
}

func TestReplacedSDKDirectoryCannotBeRetiredByEarlierOwner(t *testing.T) {
	base := realTempDir(t)
	a := personalFixture(t, base, keyA)
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(a.stateDir, a.stateDir+"-saved"); err != nil {
		t.Fatal(err)
	}
	keep := marker(t, filepath.Join(a.stateDir, "tailscaled.state"))
	if err := os.WriteFile(filepath.Join(a.stateDir, ".cetus-personal"), []byte(a.personalID), 0600); err != nil {
		t.Fatal(err)
	}
	if a.Logout() == nil {
		t.Fatal("logout erased a replacement with a copied marker")
	}
	keep()
}

func TestManagedEnrollmentCannotErasePersonalStateAfterDirectoryMove(t *testing.T) {
	base := realTempDir(t)
	a := personalFixture(t, base, keyA)
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	if err := a.Stop(); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "cetus-tailnet")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(a.stateDir, filepath.Join(root, "tsnet")); err != nil {
		t.Fatal(err)
	}
	keep := marker(t, filepath.Join(root, "tsnet", "tailscaled.state"))
	n, err := NewNode(root, "cetus-android")
	if err != nil {
		t.Fatal(err)
	}
	n.factory = func(string, string, string) backend { return &fakeBackend{} }
	t.Cleanup(func() { n.Stop() })
	if n.StartWithAuthKey(testAuth, testHost) == nil || n.Logout() == nil {
		t.Fatal("managed handle modified personal credentials")
	}
	keep()
}
