// Package version holds the build version, set at build time with:
//
//	-ldflags "-X github.com/fateh999/chuno/internal/version.Version=v1.2.3"
package version

// Version is "dev" for builds without -ldflags.
var Version = "dev"
