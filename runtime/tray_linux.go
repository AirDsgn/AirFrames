//go:build linux

// KDE StatusNotifierItem + Canonical DBusMenu. The desktop shell renders
// the menu without a second GUI runtime in this process.
package main

import (
	"bytes"
	"context"
	"embed"
	"fmt"
	"github.com/godbus/dbus/v5"
	"github.com/godbus/dbus/v5/introspect"
	"github.com/godbus/dbus/v5/prop"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"time"
)

//go:embed mark-*.png
var marks embed.FS

const (
	statusIface = "org.kde.StatusNotifierItem"
	watcher     = "org.kde.StatusNotifierWatcher"
	menuIface   = "com.canonical.dbusmenu"
	menuPath    = dbus.ObjectPath("/Menu")
	itemPath    = dbus.ObjectPath("/StatusNotifierItem")
)

type trayImage struct {
	Width, Height int32
	Pixels        []byte
}
type toolTip struct {
	Icon           string
	Pixmaps        []trayImage
	Title, Message string
}
type tray struct{ target *session }

func (t tray) Activate(x, y int32) *dbus.Error          { t.target.signal("open"); return nil }
func (t tray) SecondaryActivate(x, y int32) *dbus.Error { return t.Activate(x, y) }
func (t tray) ContextMenu(x, y int32) *dbus.Error {
	// Modern shells display /Menu directly. A legacy host may ask the item
	// for its own context menu instead, in which case expose the same menu.
	t.target.signal("menu")
	return nil
}

type dbusMenu struct {
	target  *session
	entries []linuxMenuItem
}
type menuProps map[string]dbus.Variant
type propertyGroup struct {
	ID    int32
	Props menuProps
}
type menuLayout struct {
	ID       int32
	Props    menuProps
	Children []dbus.Variant
}
type menuEvent struct {
	ID    int32
	Event string
	Data  dbus.Variant
	Stamp uint32
}

func (m dbusMenu) props(id int32, keys []string) menuProps {
	p := menuProps{}
	set := func(key string, value any) {
		if len(keys) == 0 {
			p[key] = dbus.MakeVariant(value)
			return
		}
		for _, k := range keys {
			if key == k {
				p[key] = dbus.MakeVariant(value)
				return
			}
		}
	}
	if id == 0 {
		set("children-display", "submenu")
	} else if id > 0 && int(id) <= len(m.entries) {
		e := m.entries[id-1]
		if e.label == "" {
			set("type", "separator")
		} else {
			set("label", e.label)
			set("enabled", true)
			set("visible", true)
		}
	}
	return p
}
func (m dbusMenu) GetLayout(parent, depth int32, keys []string) (uint32, menuLayout, *dbus.Error) {
	row := menuLayout{ID: parent, Props: m.props(parent, keys)}
	if parent == 0 && depth != 0 {
		for i := range m.entries {
			id := int32(i + 1)
			row.Children = append(row.Children, dbus.MakeVariant(menuLayout{ID: id, Props: m.props(id, keys)}))
		}
	}
	return 1, row, nil
}
func (m dbusMenu) GetGroupProperties(ids []int32, keys []string) ([]propertyGroup, *dbus.Error) {
	if len(ids) == 0 {
		for i := 0; i <= len(m.entries); i++ {
			ids = append(ids, int32(i))
		}
	}
	result := make([]propertyGroup, 0, len(ids))
	for _, id := range ids {
		if id >= 0 && int(id) <= len(m.entries) {
			result = append(result, propertyGroup{id, m.props(id, keys)})
		}
	}
	return result, nil
}
func (m dbusMenu) GetProperty(id int32, key string) (dbus.Variant, *dbus.Error) {
	v, ok := m.props(id, nil)[key]
	if !ok {
		return dbus.Variant{}, prop.ErrPropNotFound
	}
	return v, nil
}
func (m dbusMenu) Event(id int32, event string, data dbus.Variant, stamp uint32) *dbus.Error {
	if event == "clicked" && id > 0 && int(id) <= len(m.entries) {
		if action := m.entries[id-1].event; action != "" {
			m.target.signal(action)
		}
	}
	return nil
}
func (m dbusMenu) EventGroup(events []menuEvent) ([]int32, *dbus.Error) {
	var invalid []int32
	for _, e := range events {
		if e.ID < 0 || int(e.ID) > len(m.entries) {
			invalid = append(invalid, e.ID)
			continue
		}
		m.Event(e.ID, e.Event, e.Data, e.Stamp)
	}
	return invalid, nil
}
func (m dbusMenu) AboutToShow(id int32) (bool, *dbus.Error)                     { return false, nil }
func (m dbusMenu) AboutToShowGroup(ids []int32) ([]int32, []int32, *dbus.Error) { return nil, nil, nil }
func iconFamily() ([]trayImage, error) {
	var all []trayImage
	for _, n := range []int{16, 24, 32, 48, 64} {
		raw, err := marks.ReadFile(fmt.Sprintf("mark-%d.png", n))
		if err != nil {
			return nil, err
		}
		pic, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		data := make([]byte, 0, n*n*4)
		for y := 0; y < n; y++ {
			for x := 0; x < n; x++ {
				p := color.NRGBAModel.Convert(pic.At(x, y)).(color.NRGBA)
				data = append(data, p.A, p.R, p.G, p.B)
			}
		}
		all = append(all, trayImage{int32(n), int32(n), data})
	}
	return all, nil
}
func publish(c *dbus.Conn, path dbus.ObjectPath, iface string, value any, p map[string]any) error {
	if err := c.Export(value, path, iface); err != nil {
		return err
	}
	properties := make(map[string]*prop.Prop, len(p))
	for name, v := range p {
		properties[name] = &prop.Prop{Value: v, Emit: prop.EmitConst}
	}
	props, err := prop.Export(c, path, prop.Map{iface: properties})
	if err != nil {
		return err
	}
	n := &introspect.Node{Name: string(path), Interfaces: []introspect.Interface{
		{Name: iface, Properties: props.Introspection(iface), Methods: introspect.Methods(value)},
		prop.IntrospectData,
	}}
	return c.Export(introspect.NewIntrospectable(n), path, "org.freedesktop.DBus.Introspectable")
}

// Ayatana serializes icon names and theme paths only. Plasma and other
// clients may use the in-memory ARGB arrays instead.
func iconLocation() (string, string) {
	dir, err := sessionDir()
	if err != nil {
		return "", ""
	}
	image, err := marks.ReadFile("mark-64.png")
	if err != nil {
		return "", ""
	}
	file := filepath.Join(dir, "airframes.png")
	if data, e := os.ReadFile(file); e == nil && bytes.Equal(data, image) {
		return "airframes", dir
	}
	tmp, err := os.CreateTemp(dir, ".airframes-icon-*")
	if err != nil {
		return "", ""
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(image)
	if e := tmp.Close(); e != nil || err != nil {
		return "", ""
	}
	if err = os.Rename(tmp.Name(), file); err != nil {
		return "", ""
	}
	return "airframes", dir
}
func registerTray(c *dbus.Conn, a *session, entries []linuxMenuItem) (bool, error) {
	name := fmt.Sprintf("org.kde.StatusNotifierItem-%d-1", os.Getpid())
	icons, err := iconFamily()
	if err != nil {
		return false, err
	}
	iconName, iconPath := iconLocation()
	if err = publish(c, menuPath, menuIface, dbusMenu{a, entries}, map[string]any{
		"Version": uint32(3), "TextDirection": "ltr", "Status": "normal", "IconThemePath": []string{},
	}); err != nil {
		return false, err
	}
	if err = publish(c, itemPath, statusIface, tray{a}, map[string]any{
		"Category": "ApplicationStatus", "Id": "airframes", "Title": "AirFrames", "Status": "Active",
		"WindowId": int32(0), "IconName": iconName, "IconPixmap": icons, "IconThemePath": iconPath,
		"OverlayIconName": "", "OverlayIconPixmap": []trayImage{}, "AttentionIconName": "",
		"AttentionIconPixmap": []trayImage{}, "AttentionMovieName": "",
		"ToolTip":    toolTip{iconName, icons, "AirFrames", a.host.URL()},
		"ItemIsMenu": false, "Menu": menuPath,
	}); err != nil {
		return false, err
	}
	reply, err := c.RequestName(name, dbus.NameFlagDoNotQueue)
	if err != nil || reply != dbus.RequestNameReplyPrimaryOwner {
		return false, fmt.Errorf("D-Bus name unavailable: %v", err)
	}
	events := make(chan *dbus.Signal, 4)
	c.Signal(events)
	err = c.AddMatchSignal(dbus.WithMatchObjectPath("/org/freedesktop/DBus"), dbus.WithMatchInterface("org.freedesktop.DBus"), dbus.WithMatchMember("NameOwnerChanged"), dbus.WithMatchArg(0, watcher))
	if err != nil {
		return false, err
	}
	attach := func() bool {
		ctx, cancel := context.WithTimeout(context.Background(), 1800*time.Millisecond)
		defer cancel()
		return c.Object(watcher, "/StatusNotifierWatcher").CallWithContext(ctx, watcher+".RegisterStatusNotifierItem", dbus.FlagNoAutoStart, name).Err == nil
	}
	ok := attach()
	go func() {
		for {
			select {
			case <-a.done:
				return
			case s, live := <-events:
				if !live || s == nil {
					return
				}
				if len(s.Body) == 3 && s.Body[0] == watcher {
					if s.Body[2] == "" {
						a.signal("legacy")
					} else if attach() {
						a.signal("modern")
					}
				}
			}
		}
	}()
	return ok, nil
}
