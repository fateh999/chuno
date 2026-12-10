package auth

import (
	"sync"
	"time"
)

// Login attempts allowed per IP in each window. Every attempt counts, not
// just failures, because each one costs an argon2 hash.
const (
	LoginAttempts = 10
	LoginWindow   = 15 * time.Minute
)

// Limiter counts attempts per key (the client IP) in fixed windows. It is in
// memory only: one service runs per install.
type Limiter struct {
	max    int
	window time.Duration
	now    func() time.Time

	mu        sync.Mutex
	hits      map[string]*window
	lastSweep time.Time
}

type window struct {
	start time.Time
	n     int
}

// NewLimiter allows max attempts per key in each window.
func NewLimiter(maxAttempts int, every time.Duration) *Limiter {
	return &Limiter{max: maxAttempts, window: every, now: time.Now, hits: map[string]*window{}}
}

// Allow records an attempt for key. When the key is over the limit it
// returns false and how long until it may try again.
func (l *Limiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.sweep(now)
	w := l.hits[key]
	if w == nil || now.Sub(w.start) >= l.window {
		w = &window{start: now}
		l.hits[key] = w
	}
	if w.n >= l.max {
		return false, w.start.Add(l.window).Sub(now)
	}
	w.n++
	return true, 0
}

// Reset forgets key, after a successful login.
func (l *Limiter) Reset(key string) {
	l.mu.Lock()
	delete(l.hits, key)
	l.mu.Unlock()
}

// sweep drops finished windows once per window, so memory stays bounded by
// the number of IPs seen recently.
func (l *Limiter) sweep(now time.Time) {
	if now.Sub(l.lastSweep) < l.window {
		return
	}
	l.lastSweep = now
	for k, w := range l.hits {
		if now.Sub(w.start) >= l.window {
			delete(l.hits, k)
		}
	}
}
