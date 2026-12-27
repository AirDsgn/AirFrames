//go:build desktop && windows

package main

import (
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"unsafe"
)

type memoryStatusEx struct {
	Length, Load                                                        uint32
	Physical, Available, Page, FreePage, Virtual, FreeVirtual, Extended uint64
}

var memoryStatus = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")

func platformHardware(h *hardwareHints) {
	if k, err := registry.OpenKey(registry.LOCAL_MACHINE, `HARDWARE\DESCRIPTION\System\CentralProcessor\0`, registry.QUERY_VALUE); err == nil {
		defer k.Close()
		if name, _, err := k.GetStringValue("ProcessorNameString"); err == nil {
			h.MeteorLake = identifies155H(name)
		}
	}
	var status memoryStatusEx
	status.Length = uint32(unsafe.Sizeof(status))
	if ok, _, _ := memoryStatus.Call(uintptr(unsafe.Pointer(&status))); ok != 0 {
		h.Physical = int(status.Physical >> 20)
		h.Available = int(status.Available >> 20)
	}
}
