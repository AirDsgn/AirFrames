//go:build !desktop

package main

import "net/http"

// The Web launcher has a read-only HTTP surface, with no native media bridge.
func wrapHost(next http.Handler, _ int) http.Handler { return next }
