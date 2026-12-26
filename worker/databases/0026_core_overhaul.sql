-- Core schema overhaul (v2):
-- 1. Switch users.id to immutable IDs (reusing credential_id so TOTP / recovery code AADs remain valid).
-- 2. Move normalized username lookup to users.handle_key (UNIQUE), removing cascading PK updates.
-- 3. Normalize dm_threads (user_low_id < user_high_id) against immutable user IDs.
-- 4. Introduce indexed media_references table to eliminate full-table JSON scans on media access checks.

CREATE TABLE _uid_map (
  old_id TEXT PRIMARY KEY,
  new_id TEXT NOT NULL UNIQUE
);

INSERT INTO _uid_map (old_id, new_id)
SELECT id, COALESCE(NULLIF(credential_id, ''), id)
FROM users;

CREATE TABLE _mig_users AS
SELECT
  m.new_id AS id,
  u.handle,
  u.id AS handle_key,
  u.email,
  u.password_hash,
  u.password_salt,
  u.name,
  u.verified,
  u.bio,
  u.region,
  u.gender,
  u.birthday,
  u.dm_policy,
  u.totp_secret,
  u.pending_totp_secret,
  u.pending_totp_session,
  u.pending_totp_expires,
  u.two_factor_enabled,
  u.avatar_media_id,
  u.avatar_key,
  u.deleted_at,
  u.created_at,
  u.updated_at
FROM users u
JOIN _uid_map m ON m.old_id = u.id;

CREATE TABLE _mig_sessions AS
SELECT s.id, m.new_id AS user_id, s.token_hash, s.expires_at, s.created_at
FROM sessions s
JOIN _uid_map m ON m.old_id = s.user_id;

CREATE TABLE _mig_posts AS
SELECT
  p.id,
  p.slug,
  m.new_id AS author_id,
  p.text,
  p.media_json,
  p.visibility,
  p.source_post_id,
  p.repost_kind,
  p.reply_count,
  p.repost_count,
  p.like_count,
  p.view_count,
  p.created_at,
  p.updated_at,
  p.deleted_at
FROM posts p
JOIN _uid_map m ON m.old_id = p.author_id;

CREATE TABLE _mig_post_views AS
SELECT
  pv.post_id,
  CASE
    WHEN pv.viewer_key LIKE 'user:%' THEN
      COALESCE(
        (SELECT 'user:' || m.new_id FROM _uid_map m WHERE m.old_id = substr(pv.viewer_key, 6)),
        pv.viewer_key
      )
    ELSE pv.viewer_key
  END AS viewer_key,
  pv.created_at
FROM post_views pv;

CREATE TABLE _mig_follows AS
SELECT
  mf.new_id AS follower_id,
  mt.new_id AS followee_id,
  f.created_at
FROM follows f
JOIN _uid_map mf ON mf.old_id = f.follower_id
JOIN _uid_map mt ON mt.old_id = f.followee_id;

CREATE TABLE _mig_blocks AS
SELECT
  mb.new_id AS blocker_id,
  mt.new_id AS blocked_id,
  b.created_at
FROM blocks b
JOIN _uid_map mb ON mb.old_id = b.blocker_id
JOIN _uid_map mt ON mt.old_id = b.blocked_id;

CREATE TABLE _mig_likes AS
SELECT m.new_id AS user_id, l.post_id, l.created_at
FROM likes l
JOIN _uid_map m ON m.old_id = l.user_id;

CREATE TABLE _mig_reposts AS
SELECT m.new_id AS user_id, r.post_id, r.created_at, r.thread_post_id
FROM reposts r
JOIN _uid_map m ON m.old_id = r.user_id;

CREATE TABLE _mig_bookmarks AS
SELECT m.new_id AS user_id, b.post_id, b.created_at
FROM bookmarks b
JOIN _uid_map m ON m.old_id = b.user_id;

CREATE TABLE _mig_comments AS
SELECT
  c.id,
  c.post_id,
  m.new_id AS author_id,
  c.parent_id,
  c.text,
  c.media_json,
  c.created_at,
  c.deleted_at
FROM comments c
JOIN _uid_map m ON m.old_id = c.author_id;

CREATE TABLE _mig_comment_likes AS
SELECT m.new_id AS user_id, cl.comment_id, cl.created_at
FROM comment_likes cl
JOIN _uid_map m ON m.old_id = cl.user_id;

CREATE TABLE _mig_comment_reposts AS
SELECT m.new_id AS user_id, cr.comment_id, cr.created_at
FROM comment_reposts cr
JOIN _uid_map m ON m.old_id = cr.user_id;

CREATE TABLE _mig_recovery_codes AS
SELECT rc.id, m.new_id AS user_id, rc.code_hash, rc.used_at, rc.created_at
FROM recovery_codes rc
JOIN _uid_map m ON m.old_id = rc.user_id;

CREATE TABLE _mig_s3_configs AS
SELECT
  sc.id,
  m.new_id AS user_id,
  sc.name,
  sc.endpoint,
  sc.region,
  sc.bucket,
  sc.access_key_id,
  sc.secret_ciphertext,
  sc.path_style,
  sc.is_default,
  sc.enabled,
  sc.created_at,
  sc.updated_at
FROM s3_configs sc
JOIN _uid_map m ON m.old_id = sc.user_id;

CREATE TABLE _mig_media_objects AS
SELECT
  mo.id,
  m.new_id AS owner_id,
  mo.storage_config_id,
  mo.object_key,
  mo.original_name,
  mo.content_type,
  mo.sha256,
  mo.byte_size,
  mo.status,
  mo.created_at,
  mo.updated_at
FROM media_objects mo
JOIN _uid_map m ON m.old_id = mo.owner_id;

CREATE TABLE _mig_upload_tickets AS
SELECT
  ut.object_key,
  m.new_id AS owner_id,
  ut.storage_config_id,
  ut.original_name,
  ut.content_type,
  ut.expires_at
FROM upload_tickets ut
JOIN _uid_map m ON m.old_id = ut.owner_id;

CREATE TABLE _mig_notifications AS
SELECT
  n.id,
  mr.new_id AS recipient_id,
  ma.new_id AS actor_id,
  n.type,
  n.post_id,
  n.comment_id,
  CASE
    WHEN n.type = 'follow' AND ma.new_id IS NOT NULL THEN 'follow:' || ma.new_id || ':' || mr.new_id
    WHEN n.type = 'like' AND ma.new_id IS NOT NULL AND n.post_id IS NOT NULL THEN 'like:' || ma.new_id || ':' || n.post_id
    WHEN n.type = 'repost' AND ma.new_id IS NOT NULL AND n.post_id IS NOT NULL THEN 'repost:' || ma.new_id || ':' || n.post_id
    WHEN n.event_key LIKE 'system:welcome:%' THEN 'system:welcome:' || mr.new_id
    ELSE n.event_key
  END AS event_key,
  n.data_json,
  n.read_at,
  n.created_at
FROM notifications n
JOIN _uid_map mr ON mr.old_id = n.recipient_id
LEFT JOIN _uid_map ma ON ma.old_id = n.actor_id;

CREATE TABLE _mig_dm_threads AS
SELECT
  t.id,
  CASE WHEN ml.new_id < mh.new_id THEN ml.new_id ELSE mh.new_id END AS user_low_id,
  CASE WHEN ml.new_id < mh.new_id THEN mh.new_id ELSE ml.new_id END AS user_high_id,
  t.created_at,
  t.last_message_at
FROM dm_threads t
JOIN _uid_map ml ON ml.old_id = t.user_low_id
JOIN _uid_map mh ON mh.old_id = t.user_high_id;

CREATE TABLE _mig_dm_messages AS
SELECT
  dm.id,
  dm.thread_id,
  m.new_id AS sender_id,
  dm.body,
  dm.created_at,
  dm.read_at
FROM dm_messages dm
JOIN _uid_map m ON m.old_id = dm.sender_id;

-- Drop in strict child-to-parent order
DROP TABLE IF EXISTS dm_thread_clears;
DROP TABLE comment_likes;
DROP TABLE comment_reposts;
DROP TABLE notifications;
DROP TABLE dm_messages;
DROP TABLE dm_threads;
DROP TABLE post_views;
DROP TABLE likes;
DROP TABLE reposts;
DROP TABLE bookmarks;
DROP TABLE follows;
DROP TABLE blocks;
DROP TABLE sessions;
DROP TABLE recovery_codes;
DROP TABLE upload_tickets;
DROP TABLE s3_configs;
DROP TABLE media_objects;
DROP TABLE comments;
DROP TABLE posts;
DROP TABLE users;

-- Recreate with immutable users.id and clean foreign keys
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  handle_key TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  name TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  bio TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  birthday TEXT NOT NULL DEFAULT '',
  dm_policy TEXT NOT NULL DEFAULT 'everyone',
  totp_secret TEXT,
  pending_totp_secret TEXT,
  pending_totp_session TEXT,
  pending_totp_expires INTEGER,
  two_factor_enabled INTEGER NOT NULL DEFAULT 0,
  avatar_media_id TEXT,
  avatar_key TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX users_deleted_at_idx ON users(deleted_at);
CREATE INDEX users_avatar_media_idx ON users(avatar_media_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX sessions_user_id_idx ON sessions(user_id);
CREATE INDEX sessions_expires_at_idx ON sessions(expires_at);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  media_json TEXT,
  visibility TEXT NOT NULL DEFAULT 'public',
  source_post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  repost_kind TEXT,
  reply_count INTEGER NOT NULL DEFAULT 0,
  repost_count INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  view_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX posts_author_id_created_at_idx ON posts(author_id, created_at DESC);
CREATE INDEX posts_author_visibility_idx ON posts(author_id, visibility, created_at DESC);
CREATE INDEX posts_created_at_idx ON posts(created_at DESC);
CREATE INDEX posts_feed_idx ON posts(deleted_at, created_at DESC, id DESC);
CREATE INDEX posts_likes_feed_idx ON posts(deleted_at, like_count DESC, created_at DESC, id DESC);
CREATE INDEX posts_source_post_id_idx ON posts(source_post_id);

CREATE TABLE post_views (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  viewer_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, viewer_key)
);

CREATE INDEX post_views_post_id_idx ON post_views(post_id);

CREATE TABLE follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);

CREATE INDEX follows_followee_id_idx ON follows(followee_id);

CREATE TABLE blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE INDEX blocks_blocked_id_idx ON blocks(blocked_id);

CREATE TABLE likes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX likes_post_id_idx ON likes(post_id);

CREATE TABLE reposts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  thread_post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX reposts_post_id_idx ON reposts(post_id);
CREATE UNIQUE INDEX reposts_thread_post_id_idx ON reposts(thread_post_id);

CREATE TABLE bookmarks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX bookmarks_user_id_created_at_idx ON bookmarks(user_id, created_at DESC);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES comments(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  media_json TEXT,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX comments_post_id_created_at_idx ON comments(post_id, created_at);
CREATE INDEX comments_post_active_idx ON comments(post_id, deleted_at, created_at);
CREATE INDEX comments_parent_idx ON comments(parent_id);

CREATE TABLE comment_likes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, comment_id)
);

CREATE INDEX comment_likes_comment_id_idx ON comment_likes(comment_id);

CREATE TABLE comment_reposts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, comment_id)
);

CREATE INDEX comment_reposts_comment_id_idx ON comment_reposts(comment_id);

CREATE TABLE recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX recovery_codes_user_id_idx ON recovery_codes(user_id);
CREATE INDEX recovery_codes_user_active_idx ON recovery_codes(user_id, used_at);

CREATE TABLE s3_configs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  region TEXT NOT NULL,
  bucket TEXT NOT NULL,
  access_key_id TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  path_style INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, name)
);

CREATE UNIQUE INDEX s3_configs_one_default_ux
  ON s3_configs(user_id)
  WHERE is_default = 1;
CREATE INDEX s3_configs_user_id_idx ON s3_configs(user_id);

CREATE TABLE media_objects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_config_id TEXT,
  object_key TEXT NOT NULL,
  original_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX media_objects_owner_id_idx ON media_objects(owner_id);
CREATE INDEX media_objects_sha256_idx ON media_objects(sha256);
CREATE INDEX media_objects_storage_config_id_idx ON media_objects(storage_config_id);

CREATE TABLE media_references (
  media_id TEXT NOT NULL REFERENCES media_objects(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('post', 'comment', 'avatar')),
  entity_id TEXT NOT NULL,
  PRIMARY KEY (media_id, entity_type, entity_id)
);

CREATE INDEX media_references_entity_idx ON media_references(entity_type, entity_id);

CREATE TABLE upload_tickets (
  object_key TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_config_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX upload_tickets_expiry_idx ON upload_tickets(expires_at);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('reply', 'like', 'repost', 'follow', 'system')),
  post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL UNIQUE,
  data_json TEXT NOT NULL DEFAULT '{}',
  read_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX notifications_recipient_created_idx
  ON notifications(recipient_id, created_at DESC, id DESC);
CREATE INDEX notifications_recipient_unread_idx
  ON notifications(recipient_id, read_at, created_at DESC);
CREATE INDEX notifications_actor_idx ON notifications(actor_id);

CREATE TABLE dm_threads (
  id TEXT PRIMARY KEY,
  user_low_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_high_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_message_at TEXT NOT NULL,
  UNIQUE (user_low_id, user_high_id)
);

CREATE INDEX dm_threads_low_idx ON dm_threads(user_low_id, last_message_at DESC);
CREATE INDEX dm_threads_high_idx ON dm_threads(user_high_id, last_message_at DESC);

CREATE TABLE dm_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES dm_threads(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT
);

CREATE INDEX dm_messages_thread_idx ON dm_messages(thread_id, created_at, id);
CREATE INDEX dm_messages_unread_idx ON dm_messages(thread_id, read_at);

-- Restore data in parent-to-child order (triggers are created after restore)
INSERT INTO users (
  id, handle, handle_key, email, password_hash, password_salt, name, verified,
  bio, region, gender, birthday, dm_policy, totp_secret, pending_totp_secret,
  pending_totp_session, pending_totp_expires, two_factor_enabled,
  avatar_media_id, avatar_key, deleted_at, created_at, updated_at
)
SELECT
  id, handle, handle_key, email, password_hash, password_salt, name, verified,
  bio, region, gender, birthday, dm_policy, totp_secret, pending_totp_secret,
  pending_totp_session, pending_totp_expires, two_factor_enabled,
  avatar_media_id, avatar_key, deleted_at, created_at, updated_at
FROM _mig_users;

INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
SELECT id, user_id, token_hash, expires_at, created_at
FROM _mig_sessions;

-- Insert root posts before reposts/quotes so self-referencing source_post_id satisfies FK
INSERT INTO posts (
  id, slug, author_id, text, media_json, visibility, source_post_id,
  repost_kind, reply_count, repost_count, like_count, view_count,
  created_at, updated_at, deleted_at
)
SELECT
  id, slug, author_id, text, media_json, visibility, NULL,
  repost_kind, reply_count, repost_count, like_count, view_count,
  created_at, updated_at, deleted_at
FROM _mig_posts;

UPDATE posts
SET source_post_id = (
  SELECT mp.source_post_id FROM _mig_posts mp WHERE mp.id = posts.id
)
WHERE EXISTS (
  SELECT 1 FROM _mig_posts mp WHERE mp.id = posts.id AND mp.source_post_id IS NOT NULL
);

INSERT OR IGNORE INTO post_views (post_id, viewer_key, created_at)
SELECT post_id, viewer_key, created_at
FROM _mig_post_views;

INSERT INTO follows (follower_id, followee_id, created_at)
SELECT follower_id, followee_id, created_at
FROM _mig_follows;

INSERT INTO blocks (blocker_id, blocked_id, created_at)
SELECT blocker_id, blocked_id, created_at
FROM _mig_blocks;

INSERT INTO likes (user_id, post_id, created_at)
SELECT user_id, post_id, created_at
FROM _mig_likes;

INSERT INTO reposts (user_id, post_id, created_at, thread_post_id)
SELECT user_id, post_id, created_at, thread_post_id
FROM _mig_reposts;

INSERT INTO bookmarks (user_id, post_id, created_at)
SELECT user_id, post_id, created_at
FROM _mig_bookmarks;

-- Insert comments without parent_id first so self-referencing parent_id satisfies FK
INSERT INTO comments (
  id, post_id, author_id, parent_id, text, media_json, created_at, deleted_at
)
SELECT id, post_id, author_id, NULL, text, media_json, created_at, deleted_at
FROM _mig_comments;

UPDATE comments
SET parent_id = (
  SELECT mc.parent_id FROM _mig_comments mc WHERE mc.id = comments.id
)
WHERE EXISTS (
  SELECT 1 FROM _mig_comments mc WHERE mc.id = comments.id AND mc.parent_id IS NOT NULL
);

INSERT INTO comment_likes (user_id, comment_id, created_at)
SELECT user_id, comment_id, created_at
FROM _mig_comment_likes;

INSERT INTO comment_reposts (user_id, comment_id, created_at)
SELECT user_id, comment_id, created_at
FROM _mig_comment_reposts;

INSERT INTO recovery_codes (id, user_id, code_hash, used_at, created_at)
SELECT id, user_id, code_hash, used_at, created_at
FROM _mig_recovery_codes;

INSERT INTO s3_configs (
  id, user_id, name, endpoint, region, bucket, access_key_id,
  secret_ciphertext, path_style, is_default, enabled, created_at, updated_at
)
SELECT
  id, user_id, name, endpoint, region, bucket, access_key_id,
  secret_ciphertext, path_style, is_default, enabled, created_at, updated_at
FROM _mig_s3_configs;

INSERT INTO media_objects (
  id, owner_id, storage_config_id, object_key, original_name, content_type,
  sha256, byte_size, status, created_at, updated_at
)
SELECT
  id, owner_id, storage_config_id, object_key, original_name, content_type,
  sha256, byte_size, status, created_at, updated_at
FROM _mig_media_objects;

INSERT INTO upload_tickets (
  object_key, owner_id, storage_config_id, original_name, content_type, expires_at
)
SELECT
  object_key, owner_id, storage_config_id, original_name, content_type, expires_at
FROM _mig_upload_tickets;

INSERT OR IGNORE INTO notifications (
  id, recipient_id, actor_id, type, post_id, comment_id,
  event_key, data_json, read_at, created_at
)
SELECT
  id, recipient_id, actor_id, type, post_id, comment_id,
  event_key, data_json, read_at, created_at
FROM _mig_notifications;

INSERT INTO dm_threads (id, user_low_id, user_high_id, created_at, last_message_at)
SELECT id, user_low_id, user_high_id, created_at, last_message_at
FROM _mig_dm_threads;

INSERT INTO dm_messages (id, thread_id, sender_id, body, created_at, read_at)
SELECT id, thread_id, sender_id, body, created_at, read_at
FROM _mig_dm_messages;

-- Backfill media_references from avatars, posts, and comments
INSERT OR IGNORE INTO media_references (media_id, entity_type, entity_id)
SELECT u.avatar_media_id, 'avatar', u.id
FROM users u
JOIN media_objects mo ON mo.id = u.avatar_media_id
WHERE u.avatar_media_id IS NOT NULL;

INSERT OR IGNORE INTO media_references (media_id, entity_type, entity_id)
SELECT json_extract(m.value, '$.id'), 'post', p.id
FROM posts p,
  json_each(
    CASE
      WHEN json_valid(p.media_json) THEN
        CASE json_type(p.media_json)
          WHEN 'array' THEN p.media_json
          WHEN 'object' THEN json_array(json(p.media_json))
          ELSE '[]'
        END
      ELSE '[]'
    END
  ) m
JOIN media_objects mo ON mo.id = json_extract(m.value, '$.id')
WHERE (p.repost_kind IS NULL OR p.repost_kind != 'repost')
  AND m.type = 'object'
  AND json_extract(m.value, '$.id') IS NOT NULL;

INSERT OR IGNORE INTO media_references (media_id, entity_type, entity_id)
SELECT json_extract(m.value, '$.id'), 'comment', c.id
FROM comments c,
  json_each(
    CASE
      WHEN json_valid(c.media_json) THEN
        CASE json_type(c.media_json)
          WHEN 'array' THEN c.media_json
          WHEN 'object' THEN json_array(json(c.media_json))
          ELSE '[]'
        END
      ELSE '[]'
    END
  ) m
JOIN media_objects mo ON mo.id = json_extract(m.value, '$.id')
WHERE m.type = 'object'
  AND json_extract(m.value, '$.id') IS NOT NULL;

-- Recreate triggers after data restore
CREATE TRIGGER likes_insert_count AFTER INSERT ON likes BEGIN
  UPDATE posts SET like_count = like_count + 1 WHERE id = NEW.post_id;
END;

CREATE TRIGGER likes_delete_count AFTER DELETE ON likes BEGIN
  UPDATE posts SET like_count = MAX(like_count - 1, 0) WHERE id = OLD.post_id;
END;

CREATE TRIGGER post_views_insert_count AFTER INSERT ON post_views BEGIN
  UPDATE posts SET view_count = view_count + 1 WHERE id = NEW.post_id;
END;

CREATE TRIGGER comments_insert_count
AFTER INSERT ON comments
WHEN NEW.deleted_at IS NULL
BEGIN
  UPDATE posts SET reply_count = reply_count + 1 WHERE id = NEW.post_id;
END;

CREATE TRIGGER comments_delete_count
AFTER DELETE ON comments
WHEN OLD.deleted_at IS NULL
BEGIN
  UPDATE posts SET reply_count = MAX(reply_count - 1, 0) WHERE id = OLD.post_id;
END;

CREATE TRIGGER comments_hide_count
AFTER UPDATE OF deleted_at ON comments
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  UPDATE posts SET reply_count = MAX(reply_count - 1, 0) WHERE id = NEW.post_id;
END;

CREATE TRIGGER comments_restore_count
AFTER UPDATE OF deleted_at ON comments
WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  UPDATE posts SET reply_count = reply_count + 1 WHERE id = NEW.post_id;
END;

CREATE TRIGGER reposts_insert_count AFTER INSERT ON reposts BEGIN
  UPDATE posts SET repost_count = repost_count + 1 WHERE id = NEW.post_id;
END;

CREATE TRIGGER reposts_delete_count AFTER DELETE ON reposts BEGIN
  UPDATE posts SET repost_count = MAX(repost_count - 1, 0) WHERE id = OLD.post_id;
END;

CREATE TRIGGER posts_fts_insert AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts (post_id, text) VALUES (NEW.id, NEW.text);
END;

CREATE TRIGGER posts_fts_update AFTER UPDATE OF text ON posts
WHEN OLD.text IS NOT NEW.text
BEGIN
  INSERT INTO posts_fts (post_id, text) VALUES (NEW.id, NEW.text);
END;

-- Cleanup migration staging tables
DROP TABLE _mig_dm_messages;
DROP TABLE _mig_dm_threads;
DROP TABLE _mig_notifications;
DROP TABLE _mig_upload_tickets;
DROP TABLE _mig_media_objects;
DROP TABLE _mig_s3_configs;
DROP TABLE _mig_recovery_codes;
DROP TABLE _mig_comment_reposts;
DROP TABLE _mig_comment_likes;
DROP TABLE _mig_comments;
DROP TABLE _mig_bookmarks;
DROP TABLE _mig_reposts;
DROP TABLE _mig_likes;
DROP TABLE _mig_blocks;
DROP TABLE _mig_follows;
DROP TABLE _mig_post_views;
DROP TABLE _mig_posts;
DROP TABLE _mig_sessions;
DROP TABLE _mig_users;
DROP TABLE _uid_map;
