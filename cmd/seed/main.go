// Command seed makes a demo gallery with sample photos, for local testing:
// `make seed`. It is a development tool, not part of the chuno binary.
//
// It reads the same environment variables as the app, runs the migrations,
// draws sample photos, uploads their 400 px and 1600 px copies to the
// current storage with signed links (as the photographer's browser does) and
// registers them in a new draft gallery.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"log/slog"
	"math"
	"net/http"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"golang.org/x/sync/errgroup"

	"github.com/fateh999/chuno/internal/config"
	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/db/dbgen"
	"github.com/fateh999/chuno/internal/storage"
)

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stderr, nil))
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	ctx := context.Background()
	start := time.Now()
	g, err := seed(ctx, cfg, logger)
	if err != nil {
		fmt.Fprintln(os.Stderr, "seed:", err)
		os.Exit(1)
	}
	fmt.Printf("Made %q with %d photos in %s.\nOpen %s/galleries/%s\n", g.name, g.photos, time.Since(start).Round(time.Second), cfg.BaseURL, g.id)
}

// Functions and how many photos each gets. Every fifth photo is portrait.
var functions = []struct {
	name   string
	photos int
	hue    float64
}{
	{"Haldi", 12, 45},
	{"Mehendi", 10, 110},
	{"Wedding", 16, 345},
	{"Reception", 8, 260},
}

// Copy sizes, as in the app (uploads.go): grid and swipe.
var sizes = []int{400, 1600}

type seeded struct {
	id, name string
	photos   int
}

type photo struct {
	id, function pgtype.UUID
	filename     string
	width        int
	height       int
	keys         map[int]string
	bytes        map[int]int64
}

func seed(ctx context.Context, cfg *config.Config, logger *slog.Logger) (seeded, error) {
	if err := db.Migrate(ctx, cfg.DatabaseURL, cfg.DBSchema, logger); err != nil {
		return seeded{}, err
	}
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return seeded{}, err
	}
	defer pool.Close()

	// The gallery and its functions first, so the photos have ids.
	var g dbgen.Gallery
	var bucket *storage.Bucket
	var photos []*photo
	err = db.InSchema(ctx, pool, cfg.DBSchema, func(q *dbgen.Queries) error {
		sc, err := currentStorage(ctx, q, cfg)
		if err != nil {
			return err
		}
		if bucket, err = bucketFor(sc, cfg); err != nil {
			return err
		}
		g, err = q.CreateGallery(ctx, dbgen.CreateGalleryParams{
			Name: "Riya & Kabir (demo)", EventType: "wedding",
			EventDate:  pgtype.Date{Time: time.Now().AddDate(0, 0, -5).Truncate(24 * time.Hour), Valid: true},
			AlbumLimit: 30, ExpiryDays: 15, Watermark: true, Downloads: "off", StorageConfigID: sc.ID,
		})
		if err != nil {
			return err
		}
		for _, f := range functions {
			fid, err := q.UpsertGalleryFunction(ctx, dbgen.UpsertGalleryFunctionParams{GalleryID: g.ID, Name: f.name})
			if err != nil {
				return err
			}
			for i := range f.photos {
				w, h := 1600, 1067
				if i%5 == 4 {
					w, h = h, w
				}
				p := &photo{id: newID(), function: fid, filename: fmt.Sprintf("DSC_%d.JPG", i+1), width: w, height: h,
					keys: map[int]string{}, bytes: map[int]int64{}}
				photos = append(photos, p)
			}
		}
		return nil
	})
	if err != nil {
		return seeded{}, err
	}

	// Draw and upload, a few at a time.
	grp, gctx := errgroup.WithContext(ctx)
	grp.SetLimit(8)
	for i, p := range photos {
		hue := hueOf(i)
		grp.Go(func() error { return upload(gctx, bucket, g.ID.String(), p, hue, i) })
	}
	if err := grp.Wait(); err != nil {
		return seeded{}, fmt.Errorf("upload: %w", err)
	}

	err = db.InSchema(ctx, pool, cfg.DBSchema, func(q *dbgen.Queries) error {
		for _, p := range photos {
			_, err := q.InsertPhoto(ctx, dbgen.InsertPhotoParams{
				ID: p.id, GalleryID: g.ID, FunctionID: p.function, Filename: p.filename,
				Width: int32(p.width), Height: int32(p.height), Format: "jpeg", //nolint:gosec // G115: small
				Key400: p.keys[400], Bytes400: p.bytes[400], Key1600: p.keys[1600], Bytes1600: p.bytes[1600],
			})
			if err != nil {
				return err
			}
		}
		return nil
	})
	return seeded{id: g.ID.String(), name: g.Name, photos: len(photos)}, err
}

// hueOf is the hue of the i-th photo: its function's, a little varied.
func hueOf(i int) float64 {
	for _, f := range functions {
		if i < f.photos {
			return f.hue + float64(i%4)*8
		}
		i -= f.photos
	}
	return 0
}

// currentStorage is the storage new galleries use. Like the app, storage
// from the S3_* variables gets its row the first time it is seen.
func currentStorage(ctx context.Context, q *dbgen.Queries, cfg *config.Config) (dbgen.StorageConfig, error) {
	sc, err := q.GetCurrentStorageConfig(ctx)
	switch {
	case err == nil:
		return sc, nil
	case !errors.Is(err, pgx.ErrNoRows):
		return sc, err
	case !cfg.S3.Configured():
		return sc, errors.New("no storage connected: set S3_* in .env, or connect it in Settings → Storage")
	}
	p := storage.GuessProvider(cfg.S3.Endpoint)
	return q.CreateStorageConfig(ctx, dbgen.CreateStorageConfigParams{
		Source: "install", Provider: string(p), Endpoint: cfg.S3.Endpoint, Region: storage.RegionFor(p, cfg.S3.Endpoint),
		Bucket: cfg.S3.Bucket, Prefix: cfg.S3.Prefix,
	})
}

// bucketFor is the bucket of a storage row, with its keys: from the S3_*
// variables for install storage, decrypted for storage set in the app.
func bucketFor(sc dbgen.StorageConfig, cfg *config.Config) (*storage.Bucket, error) {
	b := &storage.Bucket{
		Provider: storage.Provider(sc.Provider), Endpoint: sc.Endpoint, Region: sc.Region,
		Name: sc.Bucket, Prefix: sc.Prefix, AccessKeyID: sc.AccessKeyID,
	}
	if sc.Source == "install" {
		if sc.Endpoint != cfg.S3.Endpoint || sc.Bucket != cfg.S3.Bucket {
			return nil, errors.New("the S3_* variables changed since this storage was set up: start the app once, then seed again")
		}
		b.AccessKeyID, b.SecretAccessKey = cfg.S3.AccessKeyID, cfg.S3.SecretAccessKey
		return b, nil
	}
	sealer, err := storage.NewSealer(cfg.SecretKey)
	if err != nil {
		return nil, err
	}
	b.SecretAccessKey, err = sealer.Open(sc.SecretKeyEnc, sc.AccessKeyID)
	return b, err
}

// upload draws p at each size and PUTs it to the bucket.
func upload(ctx context.Context, b *storage.Bucket, galleryID string, p *photo, hue float64, n int) error {
	for _, size := range sizes {
		w, h := p.width*size/1600, p.height*size/1600
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, draw(w, h, hue, n), &jpeg.Options{Quality: 80}); err != nil {
			return err
		}
		// Same layout as the app's photoKey: galleries/<gallery>/<photo>/<size>.jpg
		key := fmt.Sprintf("galleries/%s/%s/%d.jpg", galleryID, p.id.String(), size)
		url, err := b.PresignPut(ctx, key, "image/jpeg", time.Now())
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, url, bytes.NewReader(buf.Bytes()))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "image/jpeg")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return err
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return fmt.Errorf("PUT %s: %s", key, res.Status)
		}
		p.keys[size], p.bytes[size] = key, int64(buf.Len())
	}
	return nil
}

// draw makes a soft sample photo: a sky fading to warm ground, a sun, and
// a few hills, so thumbnails look like photos and differ from each other.
func draw(w, h int, hue float64, n int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	sunX, sunY := float64(w)*(0.2+0.6*float64(n%7)/6), float64(h)*0.32
	sunR := float64(min(w, h)) * 0.09
	for y := range h {
		fy := float64(y) / float64(h)
		for x := range w {
			fx := float64(x) / float64(w)
			ground := 0.62 + 0.08*math.Sin(fx*6+float64(n))
			var c color.RGBA
			if fy < ground {
				c = hsl(hue+fy*30, 0.45, 0.78-fy*0.35)
			} else {
				c = hsl(hue+180, 0.25, 0.32-(fy-ground)*0.3)
			}
			if d := math.Hypot(float64(x)-sunX, float64(y)-sunY); d < sunR {
				c = hsl(hue+20, 0.8, 0.9)
			}
			img.SetRGBA(x, y, c)
		}
	}
	return img
}

// hsl turns hue (degrees), saturation and lightness (0–1) into a colour.
func hsl(h, s, l float64) color.RGBA {
	h = math.Mod(math.Mod(h, 360)+360, 360) / 360
	l = math.Max(0, math.Min(1, l))
	q := l + s - l*s
	if l < 0.5 {
		q = l * (1 + s)
	}
	p := 2*l - q
	ch := func(t float64) uint8 {
		t = math.Mod(t+1, 1)
		var v float64
		switch {
		case t < 1.0/6:
			v = p + (q-p)*6*t
		case t < 0.5:
			v = q
		case t < 2.0/3:
			v = p + (q-p)*(2.0/3-t)*6
		default:
			v = p
		}
		return uint8(math.Round(v * 255))
	}
	return color.RGBA{ch(h + 1.0/3), ch(h), ch(h - 1.0/3), 255}
}

// newID is a random UUID (v4), like the app's photo ids.
func newID() pgtype.UUID {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return pgtype.UUID{Bytes: b, Valid: true}
}
