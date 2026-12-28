package tailnet

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
)

const (
	personalRoot = "cetus-personal"
	identityFile = "tsnet/.cetus-personal"
	lockName     = ".cetus-network.lock"
)

var (
	keyRefPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)
	unsafeState   = errors.New("invalid_node_state")
	nodeBusy      = errors.New("node_in_use")
	// Android's interface feed, TS_LOGS_DIR and TMPDIR are shared by this Go runtime.
	sdkOwner    sync.Mutex
	runSequence atomic.Int64
)

func containsDir(path, name string) bool {
	for dir := filepath.Clean(path); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
		if strings.EqualFold(filepath.Base(dir), name) {
			return true
		}
	}
	return false
}

func validRoot(path string) bool {
	return filepath.IsAbs(path) && filepath.Dir(path) != path && !containsDir(path, personalRoot)
}

// NewPersonalNode accepts only the native app's noBackupFilesDir and a private pairing key reference.
// No SDK is attached until a login flow can verify the actual device being authorized.
func NewPersonalNode(noBackupDir, keyRef string) (*Node, error) {
	if !keyRefPattern.MatchString(keyRef) || noBackupDir != filepath.Clean(noBackupDir) || !validRoot(noBackupDir) || containsDir(noBackupDir, "cetus-tailnet") {
		return nil, errors.New("invalid_node_configuration")
	}
	real, err := filepath.EvalSymlinks(noBackupDir)
	if err != nil || real != noBackupDir {
		return nil, unsafeState
	}
	sum := sha256.Sum256([]byte("cetus/personal/network/v1\x00" + keyRef))
	id := hex.EncodeToString(sum[:])
	return &Node{personalID: id, stateDir: filepath.Join(real, personalRoot, id, "network", "tsnet"),
		hostname: "cetus-personal", snapshot: safeSnapshot{State: "stopped"}}, nil
}

// Generation is a process-local run identity. Zero means no usable native handle.
func (n *Node) Generation() int64 {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.active == nil || !n.active.ready || n.active.ctx.Err() != nil {
		return 0
	}
	return n.active.id
}

// Make one component at a time so an existing link cannot direct creation into another profile.
func ensureDirectory(path string) error {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) && filepath.Dir(path) != path {
		if ensureDirectory(filepath.Dir(path)) != nil || os.Mkdir(path, 0700) != nil {
			return unsafeState
		}
		return nil
	}
	real, resolveErr := filepath.EvalSymlinks(path)
	if err != nil || !info.IsDir() || resolveErr != nil || real != path {
		return unsafeState
	}
	return nil
}

func lockDirectory(dir string) (*os.File, error) {
	name := filepath.Join(dir, lockName)
	if info, err := os.Lstat(name); !os.IsNotExist(err) && (err != nil || !info.Mode().IsRegular()) {
		return nil, unsafeState
	}
	f, err := os.OpenFile(name, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, unsafeState
	}
	if !singleLink(f) || !tryFileLock(f) {
		f.Close()
		return nil, nodeBusy
	}
	return f, nil
}

func (n *Node) claimDirectory() error {
	dir := filepath.Dir(n.stateDir)
	if n.root == nil {
		if !sdkOwner.TryLock() {
			return nodeBusy
		}
		if err := ensureDirectory(dir); err != nil {
			sdkOwner.Unlock()
			return err
		}
		lock, err := lockDirectory(dir)
		if err != nil {
			sdkOwner.Unlock()
			return err
		}
		root, err := os.OpenRoot(dir)
		if err != nil {
			lock.Close()
			sdkOwner.Unlock()
			return unsafeState
		}
		n.dirLock, n.root = lock, root
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil || real != dir {
		return unsafeState
	}
	current, err := os.Lstat(filepath.Join(dir, lockName))
	locked, statErr := n.dirLock.Stat()
	if err != nil || statErr != nil || !os.SameFile(locked, current) || !singleLink(n.dirLock) {
		return unsafeState
	}
	return n.ensureState()
}

func (n *Node) ensureState() error {
	info, err := n.root.Lstat("tsnet")
	if os.IsNotExist(err) && n.stateIdentity == nil {
		if n.root.Mkdir("tsnet", 0700) != nil || (n.personalID != "" && n.root.WriteFile(identityFile, []byte(n.personalID), 0600) != nil) {
			return unsafeState
		}
		info, err = n.root.Lstat("tsnet")
	}
	if err != nil || !info.IsDir() || (n.stateIdentity != nil && !os.SameFile(info, n.stateIdentity)) {
		return unsafeState
	}
	if n.stateIdentity == nil {
		// Capture the physical identity from a handle before a path replacement can change it.
		f, err := n.root.Open("tsnet")
		if err != nil {
			return unsafeState
		}
		n.stateIdentity, err = f.Stat()
		f.Close()
		if err != nil || !os.SameFile(info, n.stateIdentity) {
			return unsafeState
		}
	}
	// The SDK uses path-based I/O. Reject linked files and directories before handing it any path.
	if err := fs.WalkDir(n.root.FS(), "tsnet", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return unsafeState
		}
		if entry.IsDir() {
			return nil
		}
		if !entry.Type().IsRegular() || path == "tsnet" {
			return unsafeState
		}
		f, err := n.root.Open(path)
		if err != nil {
			return unsafeState
		}
		defer f.Close()
		if !singleLink(f) {
			return unsafeState
		}
		return nil
	}); err != nil {
		return unsafeState
	}
	marker, err := n.root.ReadFile(identityFile)
	if n.personalID == "" {
		if !os.IsNotExist(err) {
			return unsafeState
		}
	} else if err != nil || string(marker) != n.personalID {
		return unsafeState
	}
	return nil
}

func (n *Node) releaseIfIdle() {
	if n.root == nil || n.active != nil {
		return
	}
	n.root.Close()
	n.dirLock.Close()
	n.root, n.dirLock, n.stateIdentity = nil, nil, nil
	sdkOwner.Unlock()
}
