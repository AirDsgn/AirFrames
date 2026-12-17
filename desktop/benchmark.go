//go:build desktop

package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)

// A one-second hardware check. Both codecs use the same local input, bit
// budget and filter. This is separate from tests/benchmark.py (end to end).
func benchmark() error {
	base, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	folder := filepath.Join(base, "AirDsgn", appName)
	if err = os.MkdirAll(folder, 0700); err != nil {
		return err
	}
	f, err := os.Create(filepath.Join(folder, "benchmark.txt"))
	if err != nil {
		return err
	}
	defer f.Close()
	out := io.MultiWriter(os.Stdout, f)
	fmt.Fprintln(out, appName, "- 1920x1080, 30 fps, 1 second, H.264 / 8 Mbit/s")
	if err = measure(out); err != nil {
		fmt.Fprintln(out, err)
		return err
	}
	return nil
}

func measure(out io.Writer) error {
	exe, err := ffmpegPath()
	if err != nil {
		return err
	}
	dir, err := os.MkdirTemp("", appName+"-bench-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	args := []string{"-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30", "-frames:v", "30", "-an"}
	job := mediaRequest{Width: 1920, Height: 1080, FPS: 30, Duration: 1, Rate: 8000000, Audio: "none", Kind: "transcode"}
	if appName == "AirFrames" {
		args = append(args, "-c:v", "mjpeg", "-q:v", "3", "-f", "mjpeg")
		job.Kind, job.Frames = "sequence", 30
		fmt.Fprintln(out, "30 JPEG frames -> MP4, native encoder test")
	} else {
		args = append(args, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-f", "mp4")
		var buf bytes.Buffer
		for b := 0; b < 33; b++ {
			for g := 0; g < 33; g++ {
				for r := 0; r < 33; r++ {
					if err := binary.Write(&buf, binary.LittleEndian, [3]float32{float32(r) / 32, float32(g) / 34, float32(b) / 38}); err != nil {
						return err
					}
				}
			}
		}
		if err := saveCube(filepath.Join(dir, "grade.cube"), &buf); err != nil {
			return err
		}
		fmt.Fprintln(out, "MP4 -> MP4, 33x33x33 LUT and native encoder test")
	}
	cmd := command(ctx, exe, append(args, "source.bin")...)
	cmd.Dir = dir
	if data, e := cmd.CombinedOutput(); e != nil {
		return fmt.Errorf("FFmpeg input: %w %s", e, data)
	}
	list := probeEncoders(ctx, exe)
	bench := func(label string, m mediaRequest, c []codec) (float64, string, error) {
		start := time.Now()
		name, e := encodeFile(ctx, exe, dir, m, c, nil)
		secs := time.Since(start).Seconds()
		if e == nil {
			fmt.Fprintf(out, "%s %s: %.3f s / %.1f fps\n", label, name, secs, 30/secs)
		}
		return secs, name, e
	}
	// Report the selected encoder only after an actual Full HD encode.
	var selected = []codec{cpu}
	base, _, err := bench("CPU export ", job, selected)
	if err != nil {
		return err
	}
	if len(list) > 1 {
		elapsed, name, e := bench("Auto export", job, list)
		if e != nil {
			return e
		}
		if name != cpu.name {
			fmt.Fprintf(out, "Export ratio: %.2fx vs libx264\n", base/elapsed)
			selected = list
		}
	}
	if len(selected) == 1 {
		fmt.Fprintln(out, "No usable hardware encoder at Full HD. Using CPU.")
	}
	if appName == "AirNotes" {
		job.Kind = "grade"
		_, _, err = bench("LUT + export", job, selected)
	}
	return err
}
