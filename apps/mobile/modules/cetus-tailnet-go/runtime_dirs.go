package tailnet

import (
	"errors"
	"os"
	"path/filepath"
)

// SDK logpolicy still asks for a state directory with logtail disabled. Android
// has no HOME/cache/TMPDIR defaults and / is not writable. Seed only app-private
// directories, before Server.Start reaches NewLocalBackend.
func preparePrivateRuntime(stateDir string) error {
	logs := filepath.Join(stateDir, "runtime-logs")
	tmp := filepath.Join(stateDir, "tmp")
	for _, dir := range []string{logs, tmp} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return errors.New("private_runtime_directory_unavailable")
		}
		probe, err := os.CreateTemp(dir, ".write-check-")
		if err != nil {
			return errors.New("private_runtime_directory_unavailable")
		}
		name := probe.Name()
		probe.Close()
		os.Remove(name)
	}
	if os.Setenv("TS_LOGS_DIR", logs) != nil || os.Setenv("TMPDIR", tmp) != nil {
		return errors.New("private_runtime_environment_unavailable")
	}
	return nil
}
