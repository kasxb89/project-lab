// Package yunshucatalog embeds the public Node-owned YCAPI catalog mirror.
// It performs no runtime network requests, account checks, pricing or DB writes.
package yunshucatalog

import "embed"

//go:embed model-catalog.json
var publicSnapshot embed.FS

func Snapshot() ([]byte, error) {
	return publicSnapshot.ReadFile("model-catalog.json")
}
