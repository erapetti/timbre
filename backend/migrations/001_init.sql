-- Compatible con MySQL 8.0 y MariaDB 11. Todas las fechas son UTC y las escribe la aplicación.

CREATE TABLE household (
  id BINARY(16) NOT NULL PRIMARY KEY,
  singleton TINYINT NOT NULL DEFAULT 1,
  address_line VARCHAR(255) NOT NULL,
  display_name VARCHAR(120) NULL,
  visitor_note VARCHAR(200) NULL,
  qr_token VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  geo_lat DECIMAL(9,6) NULL,
  geo_lng DECIMAL(9,6) NULL,
  geo_radius_m INT NOT NULL DEFAULT 80,
  phase1_timeout_s INT NOT NULL DEFAULT 25,
  ack_window_s INT NOT NULL DEFAULT 8,
  visit_timeout_s INT NOT NULL DEFAULT 120,
  allow_calls TINYINT(1) NOT NULL DEFAULT 1,
  allow_video TINYINT(1) NOT NULL DEFAULT 1,
  allow_voice_messages TINYINT(1) NOT NULL DEFAULT 1,
  voice_message_max_s INT NOT NULL DEFAULT 60,
  paused TINYINT(1) NOT NULL DEFAULT 0,
  quiet_hours JSON NULL,
  quick_messages JSON NOT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_household_singleton (singleton),
  UNIQUE KEY uq_household_qr (qr_token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE household_wifi (
  id BINARY(16) NOT NULL PRIMARY KEY,
  household_id BINARY(16) NOT NULL,
  ssid VARCHAR(64) NOT NULL,
  bssid CHAR(17) NULL,
  label VARCHAR(60) NULL,
  FOREIGN KEY (household_id) REFERENCES household (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE member (
  id BINARY(16) NOT NULL PRIMARY KEY,
  household_id BINARY(16) NOT NULL,
  display_name VARCHAR(60) NOT NULL,
  role ENUM('admin','member') NOT NULL DEFAULT 'member',
  dnd_until DATETIME(3) NULL,
  dnd_schedule JSON NULL,
  notify_when_away TINYINT(1) NOT NULL DEFAULT 1,
  recent_activity_min INT NOT NULL DEFAULT 15,
  status ENUM('active','disabled') NOT NULL DEFAULT 'active',
  created_at DATETIME(3) NOT NULL,
  FOREIGN KEY (household_id) REFERENCES household (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE device (
  id BINARY(16) NOT NULL PRIMARY KEY,
  member_id BINARY(16) NOT NULL,
  token_hash BINARY(32) NOT NULL,
  token_issued_at DATETIME(3) NOT NULL,
  next_token_hash BINARY(32) NULL,
  fcm_token VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NULL,
  status ENUM('active','stale','revoked') NOT NULL DEFAULT 'active',
  app_version VARCHAR(40) NULL,
  android_version VARCHAR(40) NULL,
  model VARCHAR(80) NULL,
  last_seen_at DATETIME(3) NULL,
  last_presence ENUM('home','away','unknown') NULL,
  last_presence_at DATETIME(3) NULL,
  last_presence_source ENUM('wifi','gps','none') NULL,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_device_token (token_hash),
  UNIQUE KEY uq_device_next_token (next_token_hash),
  KEY ix_device_member (member_id, status),
  FOREIGN KEY (member_id) REFERENCES member (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE invite (
  id BINARY(16) NOT NULL PRIMARY KEY,
  household_id BINARY(16) NOT NULL,
  code CHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role ENUM('admin','member') NOT NULL DEFAULT 'member',
  member_id BINARY(16) NULL,
  created_by BINARY(16) NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  used_by BINARY(16) NULL,
  used_at DATETIME(3) NULL,
  UNIQUE KEY uq_invite_code (code),
  FOREIGN KEY (household_id) REFERENCES household (id),
  FOREIGN KEY (member_id) REFERENCES member (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE visit (
  id BINARY(16) NOT NULL PRIMARY KEY,
  household_id BINARY(16) NOT NULL,
  visit_token_hash BINARY(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3) NULL,
  state ENUM('RINGING_P1','RINGING_P2','GOING','CALL_REQUESTED','CALL_CONNECTING','IN_CALL','ENDED','EXPIRED','CANCELLED') NOT NULL,
  end_reason VARCHAR(40) NULL,
  phase TINYINT NOT NULL DEFAULT 1,
  quiet TINYINT(1) NOT NULL DEFAULT 0,
  owner_member_id BINARY(16) NULL,
  prior_owner_member_id BINARY(16) NULL,
  call_media ENUM('audio','video') NULL,
  call_requested_at DATETIME(3) NULL,
  call_exclusive TINYINT(1) NOT NULL DEFAULT 0,
  call_retries TINYINT NOT NULL DEFAULT 0,
  call_connecting_at DATETIME(3) NULL,
  call_started_at DATETIME(3) NULL,
  call_duration_s INT NULL,
  going_since DATETIME(3) NULL,
  ring_again_at DATETIME(3) NULL,
  phase_started_at DATETIME(3) NOT NULL,
  deadline_at DATETIME(3) NOT NULL,
  notice VARCHAR(40) NULL,
  version INT NOT NULL DEFAULT 1,
  event_seq INT NOT NULL DEFAULT 0,
  handled_action ENUM('going','voice','video','message') NULL,
  visitor_ip_hash BINARY(32) NULL,
  visitor_user_agent VARCHAR(200) NULL,
  visitor_seen_at DATETIME(3) NOT NULL,
  test_member_id BINARY(16) NULL,
  KEY ix_visit_created (created_at, id),
  KEY ix_visit_ip (visitor_ip_hash, created_at),
  KEY ix_visit_state (state, visitor_seen_at),
  FOREIGN KEY (household_id) REFERENCES household (id),
  FOREIGN KEY (owner_member_id) REFERENCES member (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE visit_ack (
  visit_id BINARY(16) NOT NULL,
  device_id BINARY(16) NOT NULL,
  ts DATETIME(3) NOT NULL,
  phase TINYINT NOT NULL,
  presence ENUM('home','away','unknown') NOT NULL,
  source ENUM('wifi','gps','none') NOT NULL,
  will_ring TINYINT(1) NOT NULL,
  reason ENUM('ringing','away','app_dnd','system_dnd','quiet_inactive','passed','in_call') NOT NULL,
  PRIMARY KEY (visit_id, device_id),
  FOREIGN KEY (visit_id) REFERENCES visit (id) ON DELETE CASCADE,
  FOREIGN KEY (device_id) REFERENCES device (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE scheduled_job (
  id BINARY(16) NOT NULL PRIMARY KEY,
  visit_id BINARY(16) NOT NULL,
  kind ENUM('phase1_timeout','ack_window','visit_timeout','owner_exclusive','going_max','call_connect_timeout','call_max') NOT NULL,
  due_at DATETIME(3) NOT NULL,
  status ENUM('pending','running','done','cancelled') NOT NULL DEFAULT 'pending',
  expected_version INT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  KEY ix_job_due (status, due_at),
  KEY ix_job_visit (visit_id, status),
  FOREIGN KEY (visit_id) REFERENCES visit (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE visitor_message (
  id BINARY(16) NOT NULL PRIMARY KEY,
  visit_id BINARY(16) NOT NULL,
  seq TINYINT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  text VARCHAR(280) NULL,
  audio_object_key VARCHAR(120) NULL,
  audio_mime VARCHAR(40) NULL,
  audio_duration_s DECIMAL(6,2) NULL,
  audio_size_bytes INT NULL,
  UNIQUE KEY uq_message_seq (visit_id, seq),
  KEY ix_message_created (created_at),
  FOREIGN KEY (visit_id) REFERENCES visit (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE visitor_message_heard (
  message_id BINARY(16) NOT NULL,
  member_id BINARY(16) NOT NULL,
  heard_at DATETIME(3) NOT NULL,
  PRIMARY KEY (message_id, member_id),
  FOREIGN KEY (message_id) REFERENCES visitor_message (id) ON DELETE CASCADE,
  FOREIGN KEY (member_id) REFERENCES member (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Bitácora permanente (90 días). Nunca contiene SDP, ICE ni credenciales.
CREATE TABLE visit_event (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  visit_id BINARY(16) NOT NULL,
  ts DATETIME(3) NOT NULL,
  type VARCHAR(40) NOT NULL,
  actor VARCHAR(50) NOT NULL,
  payload JSON NOT NULL,
  KEY ix_event_visit (visit_id, id),
  FOREIGN KEY (visit_id) REFERENCES visit (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Eventos SSE/WS pendientes de reenvío (Last-Event-ID). Se purga al rato de terminar la visita.
CREATE TABLE visit_outbox (
  visit_id BINARY(16) NOT NULL,
  seq INT NOT NULL,
  ts DATETIME(3) NOT NULL,
  audience ENUM('visitor','member') NOT NULL,
  only_member_id BINARY(16) NULL,
  except_member_id BINARY(16) NULL,
  type VARCHAR(40) NOT NULL,
  payload JSON NOT NULL,
  PRIMARY KEY (visit_id, seq),
  FOREIGN KEY (visit_id) REFERENCES visit (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ip_block (
  household_id BINARY(16) NOT NULL,
  ip_hash BINARY(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (household_id, ip_hash),
  FOREIGN KEY (household_id) REFERENCES household (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE audit_log (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ts DATETIME(3) NOT NULL,
  member_id BINARY(16) NULL,
  action VARCHAR(60) NOT NULL,
  payload JSON NOT NULL,
  KEY ix_audit_ts (ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
