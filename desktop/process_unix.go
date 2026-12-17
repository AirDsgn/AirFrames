//go:build desktop && !windows

// Only for testing the same native encoder on a non-Windows runner.
package main

import "os/exec"

func hideConsole(_ *exec.Cmd) {}
