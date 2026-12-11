package jobs

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

func TestBackoff(t *testing.T) {
	for n, want := range map[int]time.Duration{1: 30 * time.Second, 2: time.Minute, 3: 2 * time.Minute, 8: time.Hour, 50: time.Hour} {
		if got := backoff(n); got != want {
			t.Errorf("backoff(%d) = %v, want %v", n, got, want)
		}
	}
}

// fixture is a migrated schema and a clock the test moves by hand.
type fixture struct {
	t      *testing.T
	ctx    context.Context
	pool   *pgxpool.Pool
	schema string
	now    time.Time
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping Postgres test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	schema := "jobs_" + hex.EncodeToString(b)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+pgx.Identifier{schema}.Sanitize()+" CASCADE")
	})
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err := db.Migrate(ctx, url, schema, quiet); err != nil {
		t.Fatal(err)
	}
	return &fixture{t: t, ctx: ctx, pool: pool, schema: schema, now: time.Now()}
}

// queue is a new Queue on the fixture's schema and clock, as after a start.
func (f *fixture) queue() *Queue {
	q := New(f.pool, []string{f.schema}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	q.Now = func() time.Time { return f.now }
	return q
}

func (f *fixture) enqueue(kind string, payload any, o Options) {
	f.t.Helper()
	if o.RunAt.IsZero() {
		o.RunAt = f.now
	}
	err := db.InSchema(f.ctx, f.pool, f.schema, func(qs *dbgen.Queries) error { return Enqueue(f.ctx, qs, kind, payload, o) })
	if err != nil {
		f.t.Fatal(err)
	}
}

// jobs lists every row, oldest first.
func (f *fixture) jobs() []dbgen.Job {
	f.t.Helper()
	var out []dbgen.Job
	err := db.InSchema(f.ctx, f.pool, f.schema, func(qs *dbgen.Queries) error {
		var err error
		out, err = qs.ListJobs(f.ctx)
		return err
	})
	if err != nil {
		f.t.Fatal(err)
	}
	return out
}

func TestRetryThenSucceed(t *testing.T) {
	f := newFixture(t)
	q := f.queue()
	var calls atomic.Int32
	var got struct{ Gallery string }
	q.Handle("delete_gallery", func(_ context.Context, j Job) error {
		if err := j.Decode(&got); err != nil {
			return err
		}
		if calls.Add(1) == 1 {
			return errors.New("bucket unreachable")
		}
		return nil
	})
	f.enqueue("delete_gallery", map[string]string{"gallery": "g1"}, Options{})

	q.RunDue(f.ctx)
	if calls.Load() != 1 || got.Gallery != "g1" {
		t.Fatalf("first run: calls %d, payload %+v", calls.Load(), got)
	}
	rows := f.jobs()
	if len(rows) != 1 || rows[0].Attempts != 1 || rows[0].LastError == nil || *rows[0].LastError != "bucket unreachable" ||
		rows[0].LockedUntil.Valid || rows[0].FailedAt.Valid {
		t.Fatalf("after failure: %+v", rows)
	}
	if want := f.now.Add(30 * time.Second); !rows[0].RunAt.Time.Equal(want.Truncate(time.Microsecond)) {
		t.Errorf("retry at %v, want %v", rows[0].RunAt.Time, want)
	}

	// Not before the backoff.
	q.RunDue(f.ctx)
	if calls.Load() != 1 {
		t.Fatalf("retried early: %d calls", calls.Load())
	}
	f.now = f.now.Add(31 * time.Second)
	q.RunDue(f.ctx)
	if calls.Load() != 2 {
		t.Fatalf("calls after backoff = %d", calls.Load())
	}
	if rows := f.jobs(); len(rows) != 0 {
		t.Fatalf("done job kept: %+v", rows)
	}
}

func TestSurvivesRestart(t *testing.T) {
	f := newFixture(t)
	f.enqueue("delete_gallery", map[string]string{"gallery": "g1"}, Options{})

	// The first app claims the job and stops before finishing it: the handler
	// never returns, as if the process died.
	first := f.queue()
	started := make(chan struct{})
	ctx, stop := context.WithCancel(f.ctx)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	first.Handle("delete_gallery", func(context.Context, Job) error {
		close(started)
		<-release // hangs until the test ends, like a process that died mid-job
		return errors.New("stopped")
	})
	go first.RunDue(ctx)
	<-started
	stop()

	// Restarted while the claim still holds: nobody runs it twice at once.
	second := f.queue()
	var ran atomic.Int32
	second.Handle("delete_gallery", func(_ context.Context, j Job) error {
		ran.Add(1)
		if j.Attempt != 2 {
			t.Errorf("attempt %d, want 2", j.Attempt)
		}
		return nil
	})
	second.RunDue(f.ctx)
	if ran.Load() != 0 {
		t.Fatal("ran while another app still held the job")
	}

	// Once the claim runs out, the restarted app finishes it.
	f.now = f.now.Add(DefaultLease + time.Second)
	second.RunDue(f.ctx)
	if ran.Load() != 1 {
		t.Fatalf("ran %d times after the lease, want 1", ran.Load())
	}
	if rows := f.jobs(); len(rows) != 0 {
		t.Fatalf("job kept: %+v", rows)
	}
}

func TestGivesUp(t *testing.T) {
	f := newFixture(t)
	q := f.queue()
	q.Backoff = func(int) time.Duration { return time.Second }
	var calls atomic.Int32
	q.Handle("flaky", func(context.Context, Job) error { calls.Add(1); panic("boom") })
	f.enqueue("flaky", nil, Options{MaxAttempts: 3})
	for range 5 {
		q.RunDue(f.ctx)
		f.now = f.now.Add(2 * time.Second)
	}
	if calls.Load() != 3 {
		t.Fatalf("calls = %d, want 3", calls.Load())
	}
	rows := f.jobs()
	if len(rows) != 1 || !rows[0].FailedAt.Valid || *rows[0].LastError != "panic: boom" {
		t.Fatalf("not marked failed: %+v", rows)
	}
}

func TestUnknownKindWaits(t *testing.T) {
	f := newFixture(t)
	f.enqueue("from_a_newer_version", nil, Options{})
	q := f.queue()
	q.Handle("other", func(context.Context, Job) error { return nil })
	q.RunDue(f.ctx)
	if rows := f.jobs(); len(rows) != 1 || rows[0].Attempts != 0 {
		t.Fatalf("an app without the handler touched the job: %+v", rows)
	}
}

func TestEvery(t *testing.T) {
	f := newFixture(t)
	var runs atomic.Int32
	start := func() *Queue {
		q := f.queue()
		q.Every("cleanup", time.Hour, func(context.Context, Job) error { runs.Add(1); return nil })
		if err := q.schedule(f.ctx); err != nil {
			t.Fatal(err)
		}
		return q
	}
	q := start()
	q.RunDue(f.ctx)
	if runs.Load() != 1 {
		t.Fatalf("runs = %d, want 1 right away", runs.Load())
	}
	rows := f.jobs()
	if len(rows) != 1 || !rows[0].RunAt.Time.Equal(f.now.Add(time.Hour).Truncate(time.Microsecond)) || rows[0].Attempts != 0 {
		t.Fatalf("next run: %+v", rows)
	}

	// A restart keeps one row and its next run time.
	q = start()
	q.RunDue(f.ctx)
	if rows := f.jobs(); len(rows) != 1 || runs.Load() != 1 {
		t.Fatalf("restart: %d rows, %d runs", len(rows), runs.Load())
	}
	f.now = f.now.Add(time.Hour)
	q.RunDue(f.ctx)
	if runs.Load() != 2 {
		t.Fatalf("runs after an hour = %d", runs.Load())
	}
}

func TestRunWakes(t *testing.T) {
	f := newFixture(t)
	q := f.queue()
	q.Poll = time.Hour
	done := make(chan struct{})
	q.Handle("ping", func(context.Context, Job) error { close(done); return nil })
	ctx, stop := context.WithCancel(f.ctx)
	defer stop()
	errc := make(chan error, 1)
	go func() { errc <- q.Run(ctx) }()

	time.Sleep(50 * time.Millisecond) // let the first, empty pass finish
	f.enqueue("ping", nil, Options{})
	q.Wake()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Wake did not run the job")
	}
	stop()
	if err := <-errc; err != nil {
		t.Fatal(err)
	}
}
