//go:build darwin || dragonfly || freebsd || linux || netbsd || openbsd

package controller

import (
	"os"

	"golang.org/x/sys/unix"
)

func lockYunshuPresentationFile(file *os.File, nonblocking bool) (func() error, error) {
	flags := unix.LOCK_EX
	if nonblocking {
		flags |= unix.LOCK_NB
	}
	var err error
	for {
		err = unix.Flock(int(file.Fd()), flags)
		if err != unix.EINTR {
			break
		}
	}
	if err != nil {
		return nil, err
	}
	return func() error { return unix.Flock(int(file.Fd()), unix.LOCK_UN) }, nil
}

func yunshuPresentationFileLinks(file *os.File) (uint64, error) {
	var info unix.Stat_t
	if err := unix.Fstat(int(file.Fd()), &info); err != nil {
		return 0, err
	}
	return uint64(info.Nlink), nil
}
