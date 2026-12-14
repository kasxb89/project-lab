//go:build !darwin && !dragonfly && !freebsd && !linux && !netbsd && !openbsd && !windows

package controller

import (
	"errors"
	"os"
)

func lockYunshuPresentationFile(*os.File, bool) (func() error, error) {
	return nil, errors.New("payment journal requires supported OS advisory locking")
}
func yunshuPresentationFileLinks(*os.File) (uint64, error) {
	return 0, errors.New("payment journal link identity unavailable on this platform")
}
