//go:build desktop

package main

import (
	_ "embed"
	"strconv"
	"strings"
)

//go:embed bridge.js
var mediaScript string

func bridgeScript(address string, test bool) string {
	return strings.NewReplacer("__ORIGIN__", strconv.Quote(strings.TrimSuffix(address, "/")),
		"__KEY__", strconv.Quote(capability), "__APP__", strconv.Quote(appName), "__CHECK__", strconv.FormatBool(test), "__AF_VARIANT__", desktopVariant).Replace(mediaScript)
}
