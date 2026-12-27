//go:build desktop

package main

import (
	"runtime"
	"testing"
)

func TestProcessorFamilies(t *testing.T) {
	for name, valid := range map[string]bool{
		"Intel(R) Core(TM) Ultra 7 155H":              true,
		"Intel(R) Core(TM) Ultra 7 155H   @ 3.80 GHz": true,
		"Intel(R) Core(TM) Ultra 7 155U":              false,
		"Intel(R) Core(TM) Ultra 7 155HX":             false,
		"Intel Core Ultra 5 125H":                     false,
		"":                                            false,
	} {
		if identifies155H(name) != valid {
			t.Errorf("CPU label %q", name)
		}
	}
	h := currentHardware()
	if h.Threads < 1 || h.Available > h.Physical || (runtime.GOOS == "windows" && h.Physical <= 0) {
		t.Error("Memory or CPU probe invalid")
	}
}
