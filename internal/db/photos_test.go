package db

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db/dbgen"
)

func TestPhotos(t *testing.T) {
	url := testDatabaseURL(t)
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	schema := newSchema(t, pool, "photos_")
	if err := Migrate(ctx, url, schema, quietLogger); err != nil {
		t.Fatal(err)
	}
	in := func(fn func(q *dbgen.Queries) error) error { return InSchema(ctx, pool, schema, fn) }

	var gallery dbgen.Gallery
	err = in(func(q *dbgen.Queries) error {
		sc, err := q.CreateStorageConfig(ctx, dbgen.CreateStorageConfigParams{Source: "install", Provider: "other", Endpoint: "http://x", Region: "us-east-1", Bucket: "photos"})
		if err != nil {
			return err
		}
		gallery, err = q.CreateGallery(ctx, dbgen.CreateGalleryParams{
			Name: "Riya & Kabir", EventType: "wedding", EventDate: pgtype.Date{Time: time.Now(), Valid: true},
			AlbumLimit: 300, ExpiryDays: 15, Downloads: "off", StorageConfigID: sc.ID,
		})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	id := func(b byte) pgtype.UUID { return pgtype.UUID{Bytes: [16]byte{15: b}, Valid: true} }
	photo := func(pid, fn pgtype.UUID) dbgen.InsertPhotoParams {
		return dbgen.InsertPhotoParams{
			ID: pid, GalleryID: gallery.ID, FunctionID: fn, Filename: "DSC_0001.JPG", Width: 6000, Height: 4000, Format: "webp",
			Key400: "a/400.webp", Bytes400: 10, Key1600: "a/1600.webp", Bytes1600: 100,
		}
	}

	// Functions are numbered in the order they first appear; a repeat finds the same one.
	var haldi, wedding, again pgtype.UUID
	err = in(func(q *dbgen.Queries) error {
		up := func(name string) (pgtype.UUID, error) {
			return q.UpsertGalleryFunction(ctx, dbgen.UpsertGalleryFunctionParams{GalleryID: gallery.ID, Name: name})
		}
		if haldi, err = up("Haldi"); err != nil {
			return err
		}
		if wedding, err = up("Wedding"); err != nil {
			return err
		}
		again, err = up("Haldi")
		return err
	})
	if err != nil || again != haldi || haldi == wedding {
		t.Fatalf("functions: %v %v %v %v", haldi, wedding, again, err)
	}

	// A photo registered twice is stored once.
	err = in(func(q *dbgen.Queries) error {
		for _, p := range []dbgen.InsertPhotoParams{photo(id(1), wedding), photo(id(2), haldi), photo(id(1), wedding)} {
			if _, err := q.InsertPhoto(ctx, p); err != nil {
				return err
			}
		}
		n, err := q.InsertPhoto(ctx, photo(id(2), haldi))
		if n != 0 {
			t.Errorf("repeat inserted %d rows", n)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	err = in(func(q *dbgen.Queries) error {
		fns, err := q.GalleryFunctions(ctx, gallery.ID)
		if len(fns) != 2 || fns[0].Name != "Haldi" || fns[0].Position != 1 || fns[0].Photos != 1 || fns[1].Name != "Wedding" || fns[1].Photos != 1 {
			t.Errorf("functions = %+v", fns)
		}
		u, _ := q.StorageUsage(ctx)
		if u.Bytes != 220 || u.Photos != 2 {
			t.Errorf("usage = %+v", u)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// A 3000 px key needs its size.
	err = in(func(q *dbgen.Queries) error {
		p := photo(id(3), haldi)
		k := "a/3000.webp"
		p.Key3000 = &k
		_, err := q.InsertPhoto(ctx, p)
		return err
	})
	if err == nil {
		t.Error("3000 px key without bytes: stored")
	}
}
