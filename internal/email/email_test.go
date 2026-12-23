package email

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSend(t *testing.T) {
	var got request
	var auth, key, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path, auth, key = r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("Idempotency-Key")
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Error(err)
		}
		_, _ = w.Write([]byte(`{"id":"e1"}`))
	}))
	defer srv.Close()

	s := New(srv.URL+"/", "re_test", "Marigold <photos@example.com>")
	err := s.Send(context.Background(), Message{To: "asha@example.com", Subject: "Hi", Text: "Hello", HTML: "<p>Hello</p>", IdempotencyKey: "k1"})
	if err != nil {
		t.Fatal(err)
	}
	if path != "/emails" || auth != "Bearer re_test" || key != "k1" {
		t.Errorf("path %q, auth %q, key %q", path, auth, key)
	}
	want := request{From: "Marigold <photos@example.com>", To: []string{"asha@example.com"}, Subject: "Hi", Text: "Hello", HTML: "<p>Hello</p>"}
	if got.From != want.From || len(got.To) != 1 || got.To[0] != want.To[0] || got.Subject != want.Subject || got.Text != want.Text || got.HTML != want.HTML {
		t.Errorf("sent %+v, want %+v", got, want)
	}
}

func TestSendRefused(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"name":"validation_error","message":"The example.com domain is not verified."}`))
	}))
	defer srv.Close()

	err := New(srv.URL, "re_secret", "a@example.com").Send(context.Background(), Message{To: "b@example.com", Subject: "s", Text: "t"})
	if err == nil || !strings.Contains(err.Error(), "403") || !strings.Contains(err.Error(), "domain is not verified") {
		t.Fatalf("err = %v", err)
	}
	if strings.Contains(err.Error(), "re_secret") {
		t.Errorf("error shows the key: %v", err)
	}
}
