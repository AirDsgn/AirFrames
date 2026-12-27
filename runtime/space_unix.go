//go:build linux || darwin

package main

import (
	"os"

	"golang.org/x/sys/unix"
)

// Browsers normally keep the profile on the user's home volume. The
// browser quota remains an independent limit, especially on custom profiles.
func profileFreeBytes() (uint64, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return 0, err
	}
	var stat unix.Statfs_t
	if err := unix.Statfs(home, &stat); err != nil {
		return 0, err
	}
	return uint64(stat.Bavail) * uint64(stat.Bsize), nil
}
