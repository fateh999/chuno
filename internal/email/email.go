// Package email sends email with Resend's API: POST /emails. Any service that
// answers the same call works too, at another address.
package email

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// DefaultAPI is Resend's address.
const DefaultAPI = "https://api.resend.com"

// Message is one email to one person.
type Message struct {
	To      string
	Subject string
	Text    string
	HTML    string
	// IdempotencyKey sends a retried message once.
	IdempotencyKey string
}

// Sender sends from one address with one API key.
type Sender struct {
	api, key, from string
	client         *http.Client
}

// New returns a sender. api is the service's address with no path, like
// DefaultAPI.
func New(api, key, from string) *Sender {
	return &Sender{api: strings.TrimRight(api, "/"), key: key, from: from, client: &http.Client{Timeout: 20 * time.Second}}
}

type request struct {
	From    string   `json:"from"`
	To      []string `json:"to"`
	Subject string   `json:"subject"`
	Text    string   `json:"text"`
	HTML    string   `json:"html,omitempty"`
}

// maxReply is the most of an answer read.
const maxReply = 64 << 10

// Send sends m. A refusal comes back as an error with the service's message,
// never the key.
func (s *Sender) Send(ctx context.Context, m Message) error {
	body, err := json.Marshal(request{From: s.from, To: []string{m.To}, Subject: m.Subject, Text: m.Text, HTML: m.HTML})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.api+"/emails", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.key)
	req.Header.Set("Content-Type", "application/json")
	if m.IdempotencyKey != "" {
		req.Header.Set("Idempotency-Key", m.IdempotencyKey)
	}
	res, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("send email: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, maxReply))
		return nil
	}
	var e struct {
		Message string `json:"message"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, maxReply)).Decode(&e)
	return fmt.Errorf("send email: %s: %s", res.Status, strings.Join(strings.Fields(e.Message), " "))
}
