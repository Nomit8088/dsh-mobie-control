//go:build unix

package tailnet

import (
	"os"
	"syscall"
)

func tryFileLock(f *os.File) bool {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) == nil
}

func singleLink(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode().IsRegular() && info.Sys().(*syscall.Stat_t).Nlink == 1
}
