//go:build !android

package tailnet

// Host tests validate feed parsing/retirement without replacing the host's
// interface getter or starting an SDK node.
func updateAndroidDefaultRoute(name, gateway string) {}

func preparePlatformRuntime(stateDir string) error { return nil }
