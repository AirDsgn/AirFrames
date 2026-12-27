//go:build windows

package main

import (
	"os"

	"golang.org/x/sys/windows"
)

// Use the same root as the WebView2 profile. A query never accepts a
// caller-selected path and only considers bytes available to this user.
func profileFreeBytes() (uint64, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return 0, err
	}
	path, err := windows.UTF16PtrFromString(base)
	if err != nil {
		return 0, err
	}
	var free uint64
	if err := windows.GetDiskFreeSpaceEx(path, &free, nil, nil); err != nil {
		return 0, err
	}
	return free, nil
}
