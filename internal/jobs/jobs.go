// Package jobs runs slow work in the background, inside the chuno binary,
// with Postgres as the queue. There is no Redis and no separate worker.
//
// Enqueue a job in the same transaction as the change that needs it, so the
// two are saved together. The Queue claims due jobs one at a time and runs
// their handler outside any transaction. A claim lasts Lease: if the app
// stops mid-job, the claim runs out and the job runs again after a restart,
// so every handler must be safe to run twice. A handler that fails is
// retried with backoff, up to its maximum attempts.
package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/fateh999/chuno/internal/db"
	"github.com/fateh999/chuno/internal/db/dbgen"
)

// Handler does one job. payload is what Enqueue was given, as JSON.
// Returning an error retries the job later.
type Handler func(ctx context.Context, j Job) error

// Job is a claimed job, as its handler sees it.
type Job struct {
	ID      int64
	Kind    string
	Payload json.RawMessage
	// Attempt counts from 1.
	Attempt int
	// Schema is the studio the job belongs to. Run queries there with
	// db.InSchema.
	Schema string
}

// Decode reads the payload into v.
func (j Job) Decode(v any) error { return json.Unmarshal(j.Payload, v) }

// Defaults for a Queue.
const (
	DefaultLease       = 10 * time.Minute
	DefaultPoll        = 5 * time.Second
	DefaultMaxAttempts = 10
	// Backoff doubles from firstRetry up to maxRetry.
	firstRetry = 30 * time.Second
	maxRetry   = time.Hour
)

// Queue runs jobs for some studio schemas.
type Queue struct {
	pool     *pgxpool.Pool
	schemas  []string
	logger   *slog.Logger
	handlers map[string]Handler
	every    map[string]time.Duration
	// next is set for jobs that run at a time of day instead of every
	// interval: it gives the run after a time.
	next map[string]func(time.Time) time.Time
	wake chan struct{}

	// Lease is how long a claim lasts; a handler gets a little less.
	Lease time.Duration
	// Poll is how often the queue looks for due jobs when idle.
	Poll time.Duration
	// Backoff is the wait before retry n (n counts from 1).
	Backoff func(n int) time.Duration
	// Now is the clock. Tests change it.
	Now func() time.Time
}

// New returns a queue for schemas. Add handlers, then call Run.
func New(pool *pgxpool.Pool, schemas []string, logger *slog.Logger) *Queue {
	return &Queue{
		pool: pool, schemas: schemas, logger: logger,
		handlers: map[string]Handler{}, every: map[string]time.Duration{}, next: map[string]func(time.Time) time.Time{},
		wake:  make(chan struct{}, 1),
		Lease: DefaultLease, Poll: DefaultPoll, Backoff: backoff, Now: time.Now,
	}
}

func backoff(n int) time.Duration {
	d := firstRetry
	for range n - 1 {
		d *= 2
		if d >= maxRetry {
			return maxRetry
		}
	}
	return d
}

// Handle sets the handler for kind.
func (q *Queue) Handle(kind string, h Handler) { q.handlers[kind] = h }

// Every runs kind's handler every interval, in each schema, starting now.
// Starting the app again does not add a second copy.
func (q *Queue) Every(kind string, interval time.Duration, h Handler) {
	q.handlers[kind] = h
	q.every[kind] = interval
}

// Daily runs kind's handler once a day at hour:minute server time (the
// process's local time zone, set with TZ), in each schema. The first run is
// at the next hour:minute, not now. Starting the app again does not add a
// second copy. A failed run is retried with backoff; after its last attempt
// it waits for the next day's run.
func (q *Queue) Daily(kind string, hour, minute int, h Handler) {
	q.handlers[kind] = h
	q.every[kind] = 24 * time.Hour
	q.next[kind] = func(t time.Time) time.Time { return NextDaily(t, hour, minute) }
}

// NextDaily is the first hour:minute after t, in t's time zone. On a day
// when clocks skip that time, it is the moment the clocks jump to.
func NextDaily(t time.Time, hour, minute int) time.Time {
	n := atClock(t.Year(), t.Month(), t.Day(), hour, minute, t.Location())
	if !n.After(t) {
		n = atClock(t.Year(), t.Month(), t.Day()+1, hour, minute, t.Location())
	}
	return n
}

// atClock is hour:minute on a day. If the clocks skip it that day,
// time.Date may land before the jump; this moves it to the jump itself.
func atClock(year int, month time.Month, day, hour, minute int, loc *time.Location) time.Time {
	n := time.Date(year, month, day, hour, minute, 0, 0, loc)
	if n.Hour() != hour || n.Minute() != minute {
		if _, end := n.ZoneBounds(); !end.IsZero() && end.After(n) {
			return end
		}
	}
	return n
}

// nextRun is when a recurring job runs after one that ended at now.
func (q *Queue) nextRun(kind string, every time.Duration, now time.Time) time.Time {
	if next := q.next[kind]; next != nil {
		return next(now)
	}
	return now.Add(every)
}

// Wake makes Run look for jobs now instead of at its next poll. Call it
// after a request enqueues a job.
func (q *Queue) Wake() {
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

// Options for one job.
type Options struct {
	// RunAt delays the job. Zero means now.
	RunAt time.Time
	// MaxAttempts before giving up. Zero means DefaultMaxAttempts.
	MaxAttempts int
}

// Enqueue adds a job in the caller's transaction, so it is saved with the
// change that needs it.
func Enqueue(ctx context.Context, qs *dbgen.Queries, kind string, payload any, o Options) error {
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	runAt := o.RunAt
	if runAt.IsZero() {
		runAt = time.Now()
	}
	maxAttempts := o.MaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = DefaultMaxAttempts
	}
	return qs.EnqueueJob(ctx, dbgen.EnqueueJobParams{
		Kind: kind, Payload: b, RunAt: ts(runAt), MaxAttempts: int32(maxAttempts), //nolint:gosec // G115: small
	})
}

// Run schedules the recurring jobs, then runs due jobs until ctx ends. A
// database that is down only delays jobs: Run keeps trying.
func (q *Queue) Run(ctx context.Context) error {
	scheduled := false
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-q.wake:
		case <-timer.C:
		}
		if !scheduled {
			if err := q.schedule(ctx); err != nil {
				q.logger.Error("jobs: schedule failed", "err", err)
			} else {
				scheduled = true
			}
		}
		q.RunDue(ctx)
		timer.Reset(q.Poll)
	}
}

// schedule adds each recurring job once per schema.
func (q *Queue) schedule(ctx context.Context) error {
	for _, schema := range q.schemas {
		err := db.InSchema(ctx, q.pool, schema, func(qs *dbgen.Queries) error {
			for kind, every := range q.every {
				key := "every:" + kind
				secs := int32(every / time.Second) //nolint:gosec // G115: small
				first := q.Now()
				if next := q.next[kind]; next != nil {
					first = next(first)
				}
				err := qs.ScheduleJob(ctx, dbgen.ScheduleJobParams{Kind: kind, UniqueKey: &key, EverySeconds: &secs, RunAt: ts(first)})
				if err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("schedule jobs in %s: %w", schema, err)
		}
	}
	return nil
}

// RunDue runs every job that is due now, in every schema, one at a time.
// Run calls it; tests call it directly.
func (q *Queue) RunDue(ctx context.Context) {
	for _, schema := range q.schemas {
		for ctx.Err() == nil {
			ran, err := q.runOne(ctx, schema)
			if err != nil {
				q.logger.Error("jobs: claim failed", "schema", schema, "err", err)
				break
			}
			if !ran {
				break
			}
		}
	}
}

// runOne claims and runs one due job. It reports false when none is due.
func (q *Queue) runOne(ctx context.Context, schema string) (bool, error) {
	kinds := make([]string, 0, len(q.handlers))
	for k := range q.handlers {
		kinds = append(kinds, k)
	}
	slices.Sort(kinds)

	now := q.Now()
	var row dbgen.Job
	err := db.InSchema(ctx, q.pool, schema, func(qs *dbgen.Queries) error {
		var err error
		row, err = qs.ClaimJob(ctx, dbgen.ClaimJobParams{LockedUntil: ts(now.Add(q.Lease)), Now: ts(now), Kinds: kinds})
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	j := Job{ID: row.ID, Kind: row.Kind, Payload: row.Payload, Attempt: int(row.Attempts), Schema: schema}
	start := time.Now()
	runErr := q.call(ctx, j)
	log := q.logger.With("job", j.ID, "kind", j.Kind, "schema", schema, "attempt", j.Attempt, "duration", time.Since(start))

	// Record the outcome even while shutting down, so a finished job isn't run again.
	bctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	err = db.InSchema(bctx, q.pool, schema, func(qs *dbgen.Queries) error {
		return q.finish(bctx, qs, row, runErr)
	})
	switch {
	case runErr == nil:
		log.Info("job done")
	case row.EverySeconds == nil && int(row.Attempts) >= int(row.MaxAttempts):
		log.Error("job failed for good", "err", runErr)
	default:
		log.Warn("job failed, will retry", "err", runErr)
	}
	return true, err
}

// call runs the handler with a deadline inside the lease, and turns a panic
// into an error so one bad job can't stop the queue.
func (q *Queue) call(ctx context.Context, j Job) (err error) {
	h := q.handlers[j.Kind]
	ctx, cancel := context.WithTimeout(ctx, q.Lease*9/10)
	defer cancel()
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("panic: %v", p)
		}
	}()
	return h(ctx, j)
}

// finish deletes a done job, sets the next run of a recurring one, and
// schedules a retry (or gives up) after a failure.
func (q *Queue) finish(ctx context.Context, qs *dbgen.Queries, row dbgen.Job, runErr error) error {
	now := q.Now()
	if runErr == nil {
		if row.EverySeconds == nil {
			return qs.DeleteJob(ctx, row.ID)
		}
		next := q.nextRun(row.Kind, time.Duration(*row.EverySeconds)*time.Second, now)
		return qs.RescheduleJob(ctx, dbgen.RescheduleJobParams{ID: row.ID, RunAt: ts(next), ResetAttempts: true})
	}
	msg := runErr.Error()
	p := dbgen.RescheduleJobParams{ID: row.ID, LastError: &msg, RunAt: ts(now.Add(q.Backoff(int(row.Attempts))))}
	if int(row.Attempts) >= int(row.MaxAttempts) {
		if row.EverySeconds == nil {
			p.FailedAt = ts(now)
		} else {
			// A recurring job doesn't give up: it tries again at its next turn.
			p.RunAt, p.ResetAttempts = ts(q.nextRun(row.Kind, time.Duration(*row.EverySeconds)*time.Second, now)), true
		}
	}
	return qs.RescheduleJob(ctx, p)
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }
