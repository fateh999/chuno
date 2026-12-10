package storage

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"errors"
)

// Sealer encrypts secret access keys before they are stored, with AES-256-GCM
// under a key derived from SECRET_KEY by HKDF-SHA256. The access key ID is
// bound in as associated data, so a sealed secret can't be moved to another
// row's key. Changing SECRET_KEY makes stored secrets unreadable: the Storage
// card then asks for the keys again.
type Sealer struct{ aead cipher.AEAD }

// sealVersion is the first byte of every sealed value, so the scheme can
// change later without guessing.
const sealVersion = 1

// ErrUnreadable is returned when a sealed secret can't be opened.
var ErrUnreadable = errors.New("storage: stored key can't be decrypted (was SECRET_KEY changed?)")

// NewSealer derives the encryption key from secretKey.
func NewSealer(secretKey string) (*Sealer, error) {
	key, err := hkdf.Key(sha256.New, []byte(secretKey), nil, "chuno storage secret v1", 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Sealer{aead: aead}, nil
}

// Seal encrypts secret for the access key accessKeyID. The result is the
// version byte, a random nonce and the ciphertext.
func (s *Sealer) Seal(secret, accessKeyID string) []byte {
	nonce := make([]byte, s.aead.NonceSize())
	_, _ = rand.Read(nonce)
	out := append([]byte{sealVersion}, nonce...)
	return s.aead.Seal(out, nonce, []byte(secret), []byte(accessKeyID))
}

// Open decrypts what Seal returned for the same access key ID.
func (s *Sealer) Open(sealed []byte, accessKeyID string) (string, error) {
	n := s.aead.NonceSize()
	if len(sealed) < 1+n || sealed[0] != sealVersion {
		return "", ErrUnreadable
	}
	plain, err := s.aead.Open(nil, sealed[1:1+n], sealed[1+n:], []byte(accessKeyID))
	if err != nil {
		return "", ErrUnreadable
	}
	return string(plain), nil
}
