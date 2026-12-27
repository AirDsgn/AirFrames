//go:build desktop

package main

import (
	"runtime"
	"strings"
)

// The WebView's reported deviceMemory is rounded and sometimes capped.
// Expose only local scheduling hints to this session. No raw registry
// strings, paths, serial numbers or persistent machine identifiers.
var desktopVariant = "standard"

type hardwareHints struct {
	MeteorLake bool `json:"ultra155h"`
	Threads    int  `json:"threads"`
	Physical   int  `json:"physicalMiB,omitempty"`
	Available  int  `json:"freeMiB,omitempty"`
}

func identifies155H(name string) bool {
	name = strings.ToUpper(name)
	if !strings.Contains(name, "INTEL") || !strings.Contains(name, "ULTRA") {
		return false
	}
	fields := strings.Fields(name)
	for i := 1; i < len(fields); i++ {
		if fields[i] == "155H" && fields[i-1] == "7" {
			return true
		}
	}
	return false
}

func currentHardware() hardwareHints {
	h := hardwareHints{Threads: runtime.NumCPU()}
	platformHardware(&h)
	return h
}
