//go:build desktop

// The native media endpoint is compiled only into Desktop. It accepts a
// bounded, typed job from this process' own WebView, never a path or command.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

func init() { airBench = mediaCommandLine }

var capability = rand.Text()
var encoderSlot = make(chan struct{}, 1)
var runtimeCtx, stopMedia = context.WithCancel(context.Background())

const gridBytes = 33 * 33 * 33 * 3 * 4
const maxInput = 16 << 30

type mediaRequest struct {
	Kind      string  `json:"kind"` // grade, transcode or sequence
	Width     int     `json:"width"`
	Height    int     `json:"height"`
	FPS       float64 `json:"fps"`
	Duration  float64 `json:"duration"`
	Rate      int     `json:"rate"`
	Audio     string  `json:"audio"`
	AudioRate int     `json:"audioRate"`
	Frames    int     `json:"frames"`
}

func (m mediaRequest) valid() bool {
	if m.Width < 2 || m.Height < 2 || m.Width%2 != 0 || m.Height%2 != 0 || m.Width > 8192 || m.Height > 8192 || m.Width*m.Height > 36_000_000 ||
		!(m.Duration > 0 && m.Duration <= 86400 && m.FPS >= 1 && m.FPS <= 240) || m.Rate < 8000 || m.Rate > 150_000_000 {
		return false
	}
	switch m.Audio {
	case "none", "copy":
	case "aac":
		if m.AudioRate < 16000 || m.AudioRate > 512000 {
			return false
		}
	default:
		return false
	}
	if m.Kind == "sequence" {
		return appName == "AirFrames" && m.Audio == "none" && m.Width == 1920 && m.Height == 1080 && m.Frames >= 1 && m.Frames <= 100000 && math.Abs(m.Duration*m.FPS-float64(m.Frames)) < 0.01
	}
	return appName == "AirNotes" && (m.Kind == "transcode" || m.Kind == "grade" && m.Audio == "none") && m.Frames == 0
}

func saveCube(path string, r io.Reader) error {
	data, err := io.ReadAll(io.LimitReader(r, gridBytes+1))
	if err != nil || len(data) != gridBytes {
		return errors.New("expected a 33³ RGB LUT")
	}
	var out bytes.Buffer
	out.Grow(1100000)
	out.WriteString("LUT_3D_SIZE 33\n")
	for i := 0; i < gridBytes; i += 4 {
		f := math.Float32frombits(binary.LittleEndian.Uint32(data[i:]))
		if !(f >= 0 && f <= 1) {
			return errors.New("invalid LUT value")
		}
		out.Write(strconv.AppendFloat(nil, float64(f), 'f', 8, 32))
		if i%12 == 8 {
			out.WriteByte('\n')
		} else {
			out.WriteByte(' ')
		}
	}
	return os.WriteFile(path, out.Bytes(), 0600)
}

func part(reader *multipart.Reader, key string) (*multipart.Part, error) {
	p, err := reader.NextPart()
	if err != nil {
		return nil, err
	}
	if p.FormName() != key {
		return nil, errors.New("bad form field")
	}
	return p, nil
}

func receiveJob(reader *multipart.Reader, dir string) (mediaRequest, error) {
	var m mediaRequest
	p, err := part(reader, "job")
	if err != nil {
		return m, err
	}
	data, err := io.ReadAll(io.LimitReader(p, 2049))
	if err != nil || len(data) > 2048 || json.Unmarshal(data, &m) != nil || !m.valid() {
		return m, errors.New("invalid parameters")
	}
	if m.Kind == "grade" {
		p, err = part(reader, "lut")
		if err != nil {
			return m, err
		}
		if err = saveCube(filepath.Join(dir, "grade.cube"), p); err != nil {
			return m, err
		}
	}
	p, err = part(reader, "source")
	if err != nil {
		return m, err
	}
	out, err := os.OpenFile(filepath.Join(dir, "source.bin"), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return m, err
	}
	n, err := io.Copy(out, io.LimitReader(p, maxInput+1))
	closeErr := out.Close()
	if err != nil || n < 16 || n > maxInput || closeErr != nil {
		return m, errors.New("media could not be stored")
	}
	if _, err = reader.NextPart(); err != io.EOF {
		return m, errors.New("unexpected data")
	}
	return m, nil
}

func ffmpegPath() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	name := "ffmpeg"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	sibling := filepath.Join(filepath.Dir(exe), name)
	if f, err := os.Stat(sibling); err == nil && f.Mode().IsRegular() {
		return sibling, nil
	}
	found, err := exec.LookPath(name)
	if err != nil || !filepath.IsAbs(found) {
		return "", errors.New("FFmpeg не найден рядом с программой или в PATH")
	}
	return found, nil
}

type codec struct {
	name    string
	options []string
}

var codecs = []codec{
	{"h264_nvenc", []string{"-preset", "p4", "-tune", "hq"}},
	{"h264_qsv", []string{"-preset", "veryfast"}},
	{"h264_amf", []string{"-quality", "speed"}},
	{"libx264", []string{"-preset", "veryfast", "-threads", "0"}},
}
var hardware = codecs[:len(codecs)-1]
var cpu = codecs[len(codecs)-1]
var candidates = sync.OnceValue(func() []codec {
	exe, err := ffmpegPath()
	if err != nil {
		return []codec{cpu}
	}
	return probeEncoders(runtimeCtx, exe)
})

func command(ctx context.Context, exe string, params ...string) *exec.Cmd {
	args := []string{"-nostdin", "-hide_banner", "-v", "error", "-y"}
	cmd := exec.CommandContext(ctx, exe, append(args, params...)...)
	cmd.WaitDelay = 2 * time.Second
	// Ignore a developer's FFREPORT variable to avoid traces of media jobs.
	cmd.Env = append(os.Environ(), "AV_LOG_FORCE_NOCOLOR=1")
	for i, v := range cmd.Env {
		if strings.HasPrefix(strings.ToUpper(v), "FFREPORT=") {
			cmd.Env = append(cmd.Env[:i], cmd.Env[i+1:]...)
			break
		}
	}
	hideConsole(cmd)
	return cmd
}

// An encoder in a listing may have no usable device, driver or session.
func probeEncoders(ctx context.Context, exe string) []codec {
	var valid []codec
	for _, c := range hardware {
		t, cancel := context.WithTimeout(ctx, 4*time.Second)
		args := []string{"-f", "lavfi", "-i", "color=size=640x360:rate=30", "-frames:v", "2", "-pix_fmt", "yuv420p", "-c:v", c.name}
		args = append(args, c.options...)
		args = append(args, "-f", "null", "-")
		err := command(t, exe, args...).Run()
		cancel()
		if err == nil {
			valid = append(valid, c)
		}
	}
	return append(valid, cpu)
}

func (m mediaRequest) arguments(c codec) []string {
	fps := strconv.FormatFloat(m.FPS, 'f', 8, 64)
	dim := fmt.Sprintf("%d:%d", m.Width, m.Height)
	a := []string{"-progress", "pipe:1", "-nostats", "-protocol_whitelist", "file,pipe", "-filter_threads", "4"}
	// Pin the demuxer. No HLS, playlists, file URLs or caller-provided graphs.
	if m.Kind == "sequence" {
		a = append(a, "-f", "mjpeg", "-framerate", fps)
	} else {
		a = append(a, "-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0")
	}
	a = append(a, "-i", "source.bin", "-map", "0:v:0", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1")
	switch m.Audio {
	case "none":
		a = append(a, "-an")
	case "copy":
		a = append(a, "-map", "0:a:0", "-c:a", "copy")
	case "aac":
		a = append(a, "-map", "0:a:0", "-c:a", "aac", "-b:a", strconv.Itoa(m.AudioRate))
	}
	switch m.Kind {
	case "grade":
		a = append(a, "-vf", "fps="+fps+",scale="+dim+":flags=lanczos,format=gbrp,lut3d=file=grade.cube:interp=trilinear,format=yuv420p,setsar=1",
			"-t", strconv.FormatFloat(m.Duration, 'f', 8, 64))
	case "sequence":
		a = append(a, "-vf", "scale="+dim+":force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p", "-frames:v", strconv.Itoa(m.Frames))
	case "transcode":
		a = append(a, "-fps_mode", "passthrough")
	}
	a = append(a, "-c:v", c.name, "-pix_fmt", "yuv420p", "-b:v", strconv.Itoa(m.Rate))
	a = append(a, c.options...)
	return append(a, "-movflags", "+faststart", "-f", "mp4", "movie.mp4")
}

func encodeFile(ctx context.Context, exe, dir string, m mediaRequest, list []codec, report func(float64)) (string, error) {
	var last error
	for _, c := range list {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		cmd := command(ctx, exe, m.arguments(c)...)
		cmd.Dir = dir
		pipe, err := cmd.StdoutPipe()
		if err != nil {
			return "", err
		}
		if err = cmd.Start(); err != nil {
			last = err
			continue
		}
		scan := bufio.NewScanner(pipe)
		for scan.Scan() {
			if v, ok := strings.CutPrefix(scan.Text(), "out_time_us="); ok {
				us, e := strconv.ParseFloat(v, 64)
				if e == nil && report != nil {
					report(min(.999, max(0., us/(1e6*m.Duration))))
				}
			}
		}
		last = cmd.Wait()
		if last == nil {
			if s, e := os.Stat(filepath.Join(dir, "movie.mp4")); e == nil && s.Size() > 128 {
				return c.name, nil
			}
			last = errors.New("empty output")
		}
		// Errors can occur after a successful probe (VRAM, size, busy hardware).
		// Retry with another codec using the original input, never a partial file.
	}
	return "", fmt.Errorf("no encoder could finish the export: %w", last)
}

type mediaState struct {
	sync.Mutex
	job      string
	fraction float64
}

func (s *mediaState) set(id string, p float64) { s.Lock(); s.job = id; s.fraction = p; s.Unlock() }
func (s *mediaState) progress(id string) float64 {
	s.Lock()
	defer s.Unlock()
	if s.job == id {
		return s.fraction
	}
	return 0
}

func wrapHost(next http.Handler, port int) http.Handler {
	host := "localhost:" + strconv.Itoa(port)
	state := &mediaState{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/__desktop/") {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Host != host || r.Method != "POST" || r.Header.Get("Origin") != "http://"+host ||
			subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Air-Session")), []byte(capability)) != 1 {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/__desktop/hardware" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(currentHardware())
			return
		}
		if r.URL.Path == "/__desktop/ready" {
			select {
			case viewReady <- true:
			default:
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		job := r.Header.Get("X-Air-Job")
		if len(job) < 8 || len(job) > 64 {
			http.Error(w, "Invalid job", 400)
			return
		}
		if r.URL.Path == "/__desktop/progress" {
			fmt.Fprint(w, state.progress(job))
			return
		}
		if r.URL.Path != "/__desktop/encode" {
			http.NotFound(w, r)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Hour)
		defer cancel()
		defer context.AfterFunc(runtimeCtx, cancel)()
		select {
		case encoderSlot <- struct{}{}:
			defer func() { <-encoderSlot }()
		case <-ctx.Done():
			return
		}
		state.set(job, 0)
		defer state.set("", 0)
		exe, err := ffmpegPath()
		if err != nil {
			http.Error(w, err.Error(), 503)
			return
		}
		dir, err := os.MkdirTemp("", appName+"-media-")
		if err != nil {
			http.Error(w, "Temporary storage is unavailable", 507)
			return
		}
		defer os.RemoveAll(dir)
		r.Body = http.MaxBytesReader(w, r.Body, maxInput+(2<<20))
		parts, err := r.MultipartReader()
		if err != nil {
			http.Error(w, "Expected multipart job", 400)
			return
		}
		m, err := receiveJob(parts, dir)
		if err != nil {
			http.Error(w, "Invalid native media job", 422)
			return
		}
		codec, err := encodeFile(ctx, exe, dir, m, candidates(), func(p float64) { state.set(job, p) })
		if err != nil {
			http.Error(w, "FFmpeg could not encode the supplied media", 422)
			return
		}
		f, err := os.Open(filepath.Join(dir, "movie.mp4"))
		if err != nil {
			http.Error(w, "Missing output", 500)
			return
		}
		defer f.Close()
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("X-Air-Encoder", codec)
		http.ServeContent(w, r, "movie.mp4", time.Time{}, f)
	})
}

var viewReady = make(chan bool, 1)

func mediaCommandLine() bool {
	if len(os.Args) < 2 {
		return false
	}
	switch os.Args[1] {
	case "--benchmark":
		if err := benchmark(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "--benchmark-server":
		// Explicit QA mode only. The normal --serve and Web edition never print a key.
		os.Args = []string{os.Args[0], "--serve", "0"}
		fmt.Println(capability)
		if err := serveOnly(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	default:
		return false
	}
	return true
}
