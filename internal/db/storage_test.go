package db

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db/dbgen"
)

func TestStorageConfigs(t *testing.T) {
	url := testDatabaseURL(t)
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	schema := newSchema(t, pool, "storage_")
	if err := Migrate(ctx, url, schema, quietLogger); err != nil {
		t.Fatal(err)
	}
	in := func(fn func(q *dbgen.Queries) error) error { return InSchema(ctx, pool, schema, fn) }
	yes, no := true, false

	var first dbgen.StorageConfig
	err = in(func(q *dbgen.Queries) error {
		first, err = q.CreateStorageConfig(ctx, dbgen.CreateStorageConfigParams{
			Source: "app", Provider: "r2", Endpoint: "https://a.r2.cloudflarestorage.com", Region: "auto",
			Bucket: "photos", AccessKeyID: "AKID", SecretKeyEnc: []byte{1, 2, 3},
		})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// A second current connection is refused; retiring the first allows it.
	second := dbgen.CreateStorageConfigParams{Source: "install", Provider: "other", Endpoint: "http://minio:9000", Region: "us-east-1", Bucket: "dev"}
	if err := in(func(q *dbgen.Queries) error { _, err := q.CreateStorageConfig(ctx, second); return err }); err == nil {
		t.Error("two current connections: want error")
	}
	err = in(func(q *dbgen.Queries) error {
		if err := q.RetireStorageConfigs(ctx); err != nil {
			return err
		}
		cur, err := q.CreateStorageConfig(ctx, second)
		if err != nil {
			return err
		}
		got, err := q.GetCurrentStorageConfig(ctx)
		if err == nil && got.ID != cur.ID {
			err = errors.New("current is not the new connection")
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	// The retired one is still there for its galleries.
	err = in(func(q *dbgen.Queries) error {
		old, err := q.GetStorageConfig(ctx, first.ID)
		if err == nil && (!old.RetiredAt.Valid || old.AccessKeyID != "AKID") {
			err = errors.New("retired connection changed")
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// failing_since keeps the first failure and clears on success.
	record := func(failure string) dbgen.StorageConfig {
		t.Helper()
		var row dbgen.StorageConfig
		err := in(func(q *dbgen.Queries) error {
			var err error
			row, err = q.RecordStorageTest(ctx, dbgen.RecordStorageTestParams{
				ID: first.ID, TestWrite: &no, TestRead: &yes, TestDelete: &no, Failure: failure, FailureDetail: "403 AccessDenied",
			})
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	a := record("access_denied")
	if !a.FailingSince.Valid || !a.TestedAt.Valid || *a.TestWrite || !*a.TestRead {
		t.Fatalf("first failure = %+v", a)
	}
	time.Sleep(10 * time.Millisecond)
	if b := record("access_denied"); !b.FailingSince.Time.Equal(a.FailingSince.Time) || !b.TestedAt.Time.After(a.TestedAt.Time) {
		t.Errorf("second failure moved failing_since: %v → %v", a.FailingSince.Time, b.FailingSince.Time)
	}
	if c := record(""); c.FailingSince.Valid || c.Failure != "" {
		t.Errorf("success kept the failure: %+v", c)
	}

	err = in(func(q *dbgen.Queries) error {
		u, err := q.StorageUsage(ctx)
		if err == nil && (u.Bytes != 0 || u.Photos != 0 || u.Galleries != 0) {
			err = errors.New("usage should be zero with no photos")
		}
		return err
	})
	if err != nil {
		t.Error(err)
	}
}
