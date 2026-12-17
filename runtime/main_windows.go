//go:build windows && (amd64 || arm64) && !desktop

// The tray and the HTTP server live in the same process. No console,
// subprocess hosting the editor, startup entry, or service is required.
package main

import (
	"fmt"
	"runtime"
	"syscall"
	"time"
	"unsafe"
)

const (
	windowName      = "AirFrames"
	windowClassName = "AirFrames.LocalEditor.{31C5A822-AD4E-42E3-A34B-0EF7CC537CFE}"
	instanceName    = "Local\\AirFrames.LocalEditor.{31C5A822-AD4E-42E3-A34B-0EF7CC537CFE}"
)

type application struct {
	instance, window, icon, taskbarCreated                             uintptr
	host                                                               *localHost
	failures                                                           chan error
	installed, version4, opening, quitting, menuShown, modal, launched bool
	retries                                                            int
	lastLaunch                                                         time.Time
	err                                                                error
}

func main() {
	if commandLine() {
		return
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := run(); err != nil {
		dialog(0, windowName, err.Error(), mbError)
	}
}

// A named handle resolves races between two double-clicks, even before the
// first process has registered its window. Do not start a second listener.
func run() error {
	mutex, _, status := createMutex.Call(0, 0, uintptr(unsafe.Pointer(wide(instanceName))))
	if mutex == 0 {
		return fmt.Errorf("Не удалось запустить AirFrames.\n%v", status)
	}
	defer syscall.CloseHandle(syscall.Handle(mutex))
	if status == syscall.ERROR_ALREADY_EXISTS {
		for i := 0; i < 45; i++ {
			hwnd, _, _ := findWindow.Call(uintptr(unsafe.Pointer(wide(windowClassName))), 0)
			if hwnd != 0 {
				var pid uint32
				getWindowProcess.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
				if pid != 0 {
					allowForeground.Call(uintptr(pid))
				}
				ok, _, _ := post.Call(hwnd, wmOpen, 0, 0)
				if ok != 0 {
					return nil
				}
			}
			time.Sleep(50 * time.Millisecond)
		}
		return fmt.Errorf("AirFrames уже запускается или завершает работу.\nПроверьте значок рядом с часами и попробуйте ещё раз.")
	}
	hr, _, _ := initOLE.Call(0)
	if int32(hr) >= 0 {
		defer uninitOLE.Call()
	}
	instance, _, err := getModule.Call(0)
	if instance == 0 {
		return fmt.Errorf("Не удалось открыть приложение.\n%v", err)
	}
	a := &application{instance: instance, failures: make(chan error, 1)}
	return a.loop()
}

func (a *application) loop() error {
	var err error
	a.taskbarCreated, _, err = registerMessage.Call(uintptr(unsafe.Pointer(wide("TaskbarCreated"))))
	if a.taskbarCreated == 0 {
		return fmt.Errorf("Панель задач недоступна.\n%v", err)
	}
	a.icon, err = appIcon(a.instance, true)
	if err != nil {
		return err
	}
	defer func() { destroyIcon.Call(a.icon) }()
	large, err := appIcon(a.instance, false)
	if err != nil {
		return err
	}
	defer destroyIcon.Call(large)
	class := windowClass{Instance: a.instance, Icon: large, SmallIcon: large, Name: wide(windowClassName),
		Callback: syscall.NewCallback(a.dispatch)}
	class.Size = uint32(unsafe.Sizeof(class))
	atom, _, err := registerClass.Call(uintptr(unsafe.Pointer(&class)))
	if atom == 0 {
		return fmt.Errorf("Не удалось создать класс окна AirFrames.\n%v", err)
	}
	defer unregisterClass.Call(atom, a.instance)

	// A top-level tool window, never shown, receives the shell's broadcast
	// when Explorer is restarted. A message-only window would miss it.
	const toolWindow = 0x80
	const popupWindow = 0x80000000
	a.window, _, err = createWindow.Call(toolWindow, atom, uintptr(unsafe.Pointer(wide(windowName))),
		popupWindow, 0, 0, 0, 0, 0, 0, a.instance, 0)
	if a.window == 0 {
		return fmt.Errorf("Не удалось создать служебное окно.\n%v", err)
	}
	defer destroyWindow.Call(a.window)
	defer func() {
		a.quitting = true
		killTimer.Call(a.window, timerID)
		a.removeIcon()
		a.host.stop()
	}()
	hwnd := a.window
	onError := func(e error) {
		select {
		case a.failures <- e:
			post.Call(hwnd, wmFault, 0, 0)
		default:
		}
	}
	for {
		a.host, err = startDesktop(onError)
		if err == nil {
			break
		}
		answer := a.prompt("AirFrames · локальный сервер",
			fmt.Sprintf("Не удалось запустить локальный сервер. %v", err),
			mbRetryCancel|mbWarning)
		if answer != idRetry || a.quitting {
			return nil
		}
	}
	if ok, _, e := post.Call(a.window, wmInitial, 0, 0); ok == 0 {
		return fmt.Errorf("Не удалось запустить значок AirFrames.\n%v", e)
	}
	var m message
	for {
		r, _, e := getMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) == -1 {
			return fmt.Errorf("Сбой обработки сообщений Windows.\n%v", e)
		}
		if r == 0 {
			break
		}
		translateMessage.Call(uintptr(unsafe.Pointer(&m)))
		dispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
	return a.err
}

func (a *application) prompt(title, text string, flags uintptr) uintptr {
	a.modal = true
	defer func() { a.modal = false }()
	return dialog(a.window, title, text, flags)
}

func (a *application) quit() {
	if a.quitting {
		return
	}
	a.quitting = true
	postQuit.Call(0)
}

func (a *application) confirmExit() {
	if a.modal || a.quitting {
		return
	}
	if a.prompt("Завершить AirFrames?",
		"Остановить локальный сервер и выйти?\n\nДождитесь окончания импорта и экспорта. Убедитесь, что у облачка сохранения горит зелёная точка.\n\nОткрытые вкладки останутся в браузере.", mbYesNo|mbDefaultNo|mbWarning) == idYes {
		a.quit()
	}
}

func (a *application) openEditor() {
	if a.quitting {
		return
	}
	if a.modal {
		h, _, _ := getLastPopup.Call(a.window)
		if h != 0 {
			setForeground.Call(h)
		}
		return
	}
	if a.host == nil || a.opening || !a.installed {
		return
	}
	a.opening = true
	defer func() { a.opening = false }()
	// Multiple notifications can describe a single click, depending on shell version.
	if time.Since(a.lastLaunch) < 600*time.Millisecond {
		return
	}
	a.lastLaunch = time.Now()
	result, _, _ := shellExecute.Call(a.window, uintptr(unsafe.Pointer(wide("open"))),
		uintptr(unsafe.Pointer(wide(a.host.launchURL()))), 0, 0, 1)
	if result <= 32 {
		a.prompt(windowName, "Сервер запущен. Браузер не открылся автоматически.\n\nОткройте "+a.host.URL()+" в Chrome или Edge. Адрес можно скопировать через меню значка рядом с часами.", mbInfo)
	}
}

func (a *application) dispatch(hwnd, msg, w, l uintptr) uintptr {
	if a.taskbarCreated != 0 && msg == a.taskbarCreated {
		if a.host != nil && !a.quitting {
			a.retries = 0
			a.refreshIcon()
		}
		return 0
	}
	switch msg {
	case wmInitial:
		a.ensureIcon()
	case wmTimer:
		if w == timerID {
			a.ensureIcon()
		}
	case wmDPIChanged, wmDisplayChange:
		if a.installed && !a.quitting {
			a.refreshIcon()
		}
	case wmOpen:
		a.openEditor()
	case wmTray:
		if !a.modal && !a.quitting && a.installed {
			a.trayEvent(w, l)
		}
	case wmClose:
		a.confirmExit()
	case wmQueryEndSession:
		return 1
	case wmEndSession:
		if w != 0 {
			a.quit()
		}
	case wmFault:
		select {
		case a.err = <-a.failures:
			a.quit()
		default:
		}
	case wmDestroy:
		a.quit()
	default:
		value, _, _ := defaultProc.Call(hwnd, msg, w, l)
		return value
	}
	return 0
}
