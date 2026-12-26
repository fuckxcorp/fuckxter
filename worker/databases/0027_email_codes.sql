-- Email verification / password reset one-time codes (hashed via HMAC-SHA256)
CREATE TABLE email_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('password_reset')),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX email_codes_user_purpose_idx
  ON email_codes(user_id, purpose, expires_at);
CREATE INDEX email_codes_expiry_idx
  ON email_codes(expires_at);
