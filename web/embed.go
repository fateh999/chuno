// Package web holds the built React app. `make build` runs Vite, which writes
// it to web/dist/app, and then embeds it in the Go binary.
//
// web/dist/.gitkeep is committed so this package compiles (and go test runs)
// before the frontend has been built. Built reports whether the app is there.
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// App is the built app: index.html plus its assets. It is empty when
// the frontend has not been built.
func App() fs.FS {
	sub, err := fs.Sub(dist, "dist/app")
	if err != nil {
		panic(err) // only for a malformed path, which "dist/app" isn't
	}
	return sub
}

// Built reports whether app has an index.html.
func Built(app fs.FS) bool {
	_, err := fs.Stat(app, "index.html")
	return err == nil
}
