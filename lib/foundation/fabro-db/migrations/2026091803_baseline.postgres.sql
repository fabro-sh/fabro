-- Fabro's schema as of migration 2026091803, for PostgreSQL 16 or newer.
--
-- The same tables, columns (in the same order), keys, indexes and checks as
-- 2026091803_baseline.sqlite.sql, translated:
--
-- * Every TEXT column uses COLLATE "C", so text compares and sorts byte by
--   byte as SQLite's BINARY collation does, whatever the database's locale.
-- * INTEGER becomes BIGINT, since SQLite integers are 64-bit, and the four
--   0/1 flag columns become BOOLEAN. BLOB becomes BYTEA.
-- * GLOB character classes become regular expressions; json_valid and
--   json_type become IS JSON predicates. JSON stays TEXT: JSONB would reject
--   \u0000 escapes and reorder object keys, and the stores must return what
--   they stored.
-- * The two triggers that keep an automation's workflow source together
--   become one table check.
--
-- Tables are created after the tables they reference.

CREATE TABLE variables (
    name TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    value TEXT COLLATE "C" NOT NULL,
    description TEXT COLLATE "C",
    created_at TEXT COLLATE "C" NOT NULL,
    updated_at TEXT COLLATE "C" NOT NULL,
    CHECK (length(name) > 0),
    CHECK (substr(name, 1, 1) ~ '[A-Za-z_]'),
    CHECK (name !~ '[^A-Za-z0-9_]'),
    CHECK (length(created_at) > 0),
    CHECK (length(updated_at) > 0)
);

CREATE TABLE environments (
    id TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    revision TEXT COLLATE "C" NOT NULL,
    provider TEXT COLLATE "C" NOT NULL,
    cwd TEXT COLLATE "C",
    image_docker TEXT COLLATE "C",
    image_dockerfile_inline TEXT COLLATE "C",
    resources_cpu BIGINT,
    resources_memory TEXT COLLATE "C",
    resources_disk TEXT COLLATE "C",
    network_mode TEXT COLLATE "C" NOT NULL,
    network_allow_json TEXT COLLATE "C" NOT NULL DEFAULT '[]',
    lifecycle_preserve BOOLEAN NOT NULL,
    lifecycle_stop_on_terminal BOOLEAN NOT NULL,
    lifecycle_auto_stop TEXT COLLATE "C",
    labels_json TEXT COLLATE "C" NOT NULL DEFAULT '{}',
    env_json TEXT COLLATE "C" NOT NULL DEFAULT '{}',
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) ~ '[a-z0-9]'),
    CHECK (id !~ '[^a-z0-9-]'),
    CHECK (id <> 'local'),
    CHECK (length(revision) = 64),
    CHECK (revision !~ '[^0-9a-f]'),
    CHECK (length(provider) BETWEEN 1 AND 64),
    CHECK (substr(provider, 1, 1) ~ '[a-z0-9]'),
    CHECK (right(provider, 1) ~ '[a-z0-9]'),
    CHECK (provider !~ '[^a-z0-9-]'),
    CHECK (network_mode IN ('allow_all', 'block', 'cidr_allow_list')),
    CHECK (network_allow_json IS JSON),
    CHECK (labels_json IS JSON),
    CHECK (env_json IS JSON)
);

CREATE TABLE secrets (
    name TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    secret_type TEXT COLLATE "C" NOT NULL,
    value TEXT COLLATE "C" NOT NULL,
    description TEXT COLLATE "C",
    revision BIGINT NOT NULL DEFAULT 1,
    created_at TEXT COLLATE "C" NOT NULL,
    updated_at TEXT COLLATE "C" NOT NULL,
    CHECK (length(name) > 0),
    CHECK (secret_type IN ('token', 'oauth', 'file')),
    CHECK (revision > 0),
    CHECK (length(created_at) > 0),
    CHECK (length(updated_at) > 0),
    CHECK (
        (secret_type IN ('token', 'oauth')
            AND substr(name, 1, 1) ~ '[A-Za-z_]'
            AND name !~ '[^A-Za-z0-9_]')
        OR
        (secret_type = 'file'
            AND (
                name = 'GITHUB_APP_PRIVATE_KEY'
                OR (
                    substr(name, 1, 1) = '/'
                    AND right(name, 1) <> '/'
                )
            ))
    )
);

CREATE TABLE mcp_servers (
    id TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    revision TEXT COLLATE "C" NOT NULL,
    display_name TEXT COLLATE "C" NOT NULL,
    description TEXT COLLATE "C",
    transport_type TEXT COLLATE "C" NOT NULL,
    protocol TEXT COLLATE "C",
    command_json TEXT COLLATE "C",
    url TEXT COLLATE "C",
    port BIGINT,
    env_json TEXT COLLATE "C",
    headers_json TEXT COLLATE "C",
    startup_timeout_secs BIGINT NOT NULL,
    tool_timeout_secs BIGINT NOT NULL,
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) ~ '[a-z0-9]'),
    CHECK (id !~ '[^a-z0-9-]'),
    CHECK (length(revision) = 64),
    CHECK (revision !~ '[^0-9a-f]'),
    CHECK (length(trim(display_name)) > 0),
    CHECK (transport_type IN ('stdio', 'http', 'sandbox')),
    CHECK (protocol IS NULL OR protocol IN ('streamable_http', 'sse')),
    CHECK (startup_timeout_secs >= 0),
    CHECK (tool_timeout_secs >= 0),
    CHECK (
        (
            transport_type = 'stdio'
            AND protocol IS NULL
            AND command_json IS NOT NULL
            AND command_json IS JSON ARRAY
            AND json_array_length(command_json::json) > 0
            AND json_typeof(command_json::json -> 0) = 'string'
            AND length(trim(command_json::json ->> 0)) > 0
            AND url IS NULL
            AND port IS NULL
            AND env_json IS NOT NULL
            AND env_json IS JSON OBJECT
            AND headers_json IS NULL
        )
        OR
        (
            transport_type = 'http'
            AND protocol IS NOT NULL
            AND command_json IS NULL
            AND url IS NOT NULL
            AND length(trim(url)) > 0
            AND port IS NULL
            AND env_json IS NULL
            AND headers_json IS NOT NULL
            AND headers_json IS JSON OBJECT
        )
        OR
        (
            transport_type = 'sandbox'
            AND protocol IS NOT NULL
            AND command_json IS NOT NULL
            AND command_json IS JSON ARRAY
            AND json_array_length(command_json::json) > 0
            AND json_typeof(command_json::json -> 0) = 'string'
            AND length(trim(command_json::json ->> 0)) > 0
            AND url IS NULL
            AND port BETWEEN 1 AND 65535
            AND env_json IS NOT NULL
            AND env_json IS JSON OBJECT
            AND headers_json IS NULL
        )
    )
);

CREATE TABLE automations (
    id TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    revision TEXT COLLATE "C" NOT NULL,
    name TEXT COLLATE "C" NOT NULL,
    description TEXT COLLATE "C",
    api_enabled BOOLEAN NOT NULL,
    target_repository TEXT COLLATE "C" NOT NULL,
    target_branch TEXT COLLATE "C" NOT NULL,
    target_workflow TEXT COLLATE "C" NOT NULL,
    target_tag TEXT COLLATE "C"
        CHECK (target_tag IS NULL OR length(target_tag) BETWEEN 1 AND 255),
    target_sha TEXT COLLATE "C"
        CHECK (
            target_sha IS NULL
            OR (
                length(target_sha) = 40
                AND target_sha !~ '[^0-9a-f]'
            )
        ),
    environment_id TEXT COLLATE "C"
        REFERENCES environments(id) ON DELETE RESTRICT,
    last_error TEXT COLLATE "C",
    workflow_source_repository TEXT COLLATE "C"
        CHECK (
            workflow_source_repository IS NULL
            OR length(workflow_source_repository) BETWEEN 3 AND 140
        ),
    workflow_source_branch TEXT COLLATE "C"
        CHECK (
            workflow_source_branch IS NULL
            OR length(workflow_source_branch) BETWEEN 1 AND 255
        ),
    workflow_source_tag TEXT COLLATE "C"
        CHECK (
            workflow_source_tag IS NULL
            OR length(workflow_source_tag) BETWEEN 1 AND 255
        ),
    workflow_source_sha TEXT COLLATE "C"
        CHECK (
            workflow_source_sha IS NULL
            OR (
                length(workflow_source_sha) = 40
                AND workflow_source_sha !~ '[^0-9a-f]'
            )
        ),
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) ~ '[a-z0-9]'),
    CHECK (id !~ '[^a-z0-9-]'),
    CHECK (length(revision) = 64),
    CHECK (revision !~ '[^0-9a-f]'),
    CHECK (length(trim(name)) > 0),
    CHECK (length(target_repository) BETWEEN 3 AND 140),
    CHECK (length(target_branch) BETWEEN 1 AND 255),
    CHECK (length(target_workflow) BETWEEN 1 AND 255),
    -- SQLite enforces this with the triggers
    -- automation_workflow_source_all_or_none_insert and _update.
    CONSTRAINT automation_workflow_source_all_or_none CHECK (
        (workflow_source_repository IS NULL) = (workflow_source_branch IS NULL)
        AND (
            workflow_source_repository IS NOT NULL
            OR (workflow_source_tag IS NULL AND workflow_source_sha IS NULL)
        )
    )
);

CREATE TABLE automation_triggers (
    automation_id TEXT COLLATE "C" NOT NULL,
    id TEXT COLLATE "C" NOT NULL,
    enabled BOOLEAN NOT NULL,
    expression TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (automation_id, id),
    FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE,
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) ~ '[a-z0-9]'),
    CHECK (id !~ '[^a-z0-9_-]'),
    CHECK (length(trim(expression)) > 0)
);

CREATE TABLE runs (
    id TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    created_at_ms BIGINT NOT NULL,
    started_at_ms BIGINT,
    last_event_at_ms BIGINT NOT NULL,
    completed_at_ms BIGINT,
    status TEXT COLLATE "C" NOT NULL,
    archived_at_ms BIGINT,
    parent_id TEXT COLLATE "C",
    title TEXT COLLATE "C" NOT NULL,
    workflow_slug TEXT COLLATE "C",
    workflow_name TEXT COLLATE "C",
    repository_name TEXT COLLATE "C",
    automation_id TEXT COLLATE "C",
    diff_additions BIGINT NOT NULL DEFAULT 0,
    diff_deletions BIGINT NOT NULL DEFAULT 0,
    total_usd_micros BIGINT,
    summary_json TEXT COLLATE "C" NOT NULL,
    CHECK (status IN (
        'submitted',
        'pending',
        'runnable',
        'starting',
        'running',
        'blocked',
        'paused',
        'removing',
        'succeeded',
        'failed',
        'dead'
    )),
    CHECK (diff_additions >= 0),
    CHECK (diff_deletions >= 0),
    CHECK (total_usd_micros IS NULL OR total_usd_micros >= 0),
    CHECK (summary_json IS JSON)
);

CREATE TABLE auth_sessions (
    id                TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    identity_issuer   TEXT COLLATE "C" NOT NULL,
    identity_subject  TEXT COLLATE "C" NOT NULL,
    login             TEXT COLLATE "C" NOT NULL,
    name              TEXT COLLATE "C" NOT NULL,
    email             TEXT COLLATE "C" NOT NULL,
    avatar_url        TEXT COLLATE "C" NOT NULL DEFAULT '',
    user_agent        TEXT COLLATE "C" NOT NULL DEFAULT '',
    created_at_ms     BIGINT NOT NULL,
    last_used_at_ms   BIGINT NOT NULL,
    CHECK (length(id) = 36),
    CHECK (length(identity_issuer) > 0),
    CHECK (length(identity_subject) > 0)
);

CREATE TABLE refresh_tokens (
    token_hash    BYTEA PRIMARY KEY NOT NULL,
    session_id    TEXT COLLATE "C" NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    issued_at_ms  BIGINT NOT NULL,
    expires_at_ms BIGINT NOT NULL,
    used_at_ms    BIGINT,
    CHECK (length(token_hash) = 32),
    CHECK (expires_at_ms > issued_at_ms)
);

CREATE TABLE blobs (
    hash TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    data BYTEA NOT NULL,
    CHECK (length(hash) = 64),
    CHECK (hash = lower(hash)),
    CHECK (hash !~ '[^0-9a-f]')
);

CREATE TABLE oauth_authorization_codes (
    code_hash          BYTEA PRIMARY KEY NOT NULL,
    identity_issuer    TEXT COLLATE "C" NOT NULL,
    identity_subject   TEXT COLLATE "C" NOT NULL,
    login              TEXT COLLATE "C" NOT NULL,
    name               TEXT COLLATE "C" NOT NULL,
    email              TEXT COLLATE "C" NOT NULL,
    avatar_url         TEXT COLLATE "C" NOT NULL DEFAULT '',
    code_challenge     TEXT COLLATE "C" NOT NULL,
    redirect_uri       TEXT COLLATE "C" NOT NULL,
    expires_at_ms      BIGINT NOT NULL,
    CHECK (length(code_hash) = 32),
    CHECK (length(identity_issuer) > 0),
    CHECK (length(identity_subject) > 0)
);

CREATE TABLE run_session_records (
    session_id TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    run_id TEXT COLLATE "C" NOT NULL,
    record_json TEXT COLLATE "C" NOT NULL,
    updated_at_ms BIGINT NOT NULL,
    CHECK (record_json IS JSON)
);

CREATE TABLE petri_runs (
    run_id TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    created_at_ms BIGINT NOT NULL,
    owner_id TEXT COLLATE "C" NULL,
    acquired_at_ms BIGINT NULL
);

CREATE TABLE petri_records (
    run_id TEXT COLLATE "C" NOT NULL,
    log TEXT COLLATE "C" NOT NULL,
    seq BIGINT NOT NULL,
    recorded_at BIGINT NOT NULL,
    record_json TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (run_id, log, seq),
    CHECK (record_json IS JSON)
);

CREATE TABLE platform_records (
    run_id TEXT COLLATE "C" NOT NULL,
    seq BIGINT NOT NULL,
    recorded_at BIGINT NOT NULL,
    kind TEXT COLLATE "C" NOT NULL,
    record_json TEXT COLLATE "C" NOT NULL,
    execution BIGINT NULL,
    firing BIGINT NULL,
    PRIMARY KEY (run_id, seq),
    CHECK (seq >= 1),
    CHECK (record_json IS JSON)
);

CREATE TABLE petri_projection (
    run_id TEXT COLLATE "C" PRIMARY KEY NOT NULL,
    projection_json TEXT COLLATE "C" NOT NULL,
    fold_json TEXT COLLATE "C" NOT NULL,
    positions_json TEXT COLLATE "C" NOT NULL,
    stream_seq BIGINT NOT NULL,
    updated_at_ms BIGINT NOT NULL,
    CHECK (stream_seq >= 0),
    CHECK (projection_json IS JSON),
    CHECK (fold_json IS JSON),
    CHECK (positions_json IS JSON)
);

CREATE TABLE petri_stream (
    run_id TEXT COLLATE "C" NOT NULL,
    stream_seq BIGINT NOT NULL,
    item_kind TEXT COLLATE "C" NOT NULL,
    item_id TEXT COLLATE "C" NOT NULL,
    event_json TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (run_id, stream_seq),
    CHECK (stream_seq >= 1),
    CHECK (item_kind IN ('petri', 'platform')),
    CHECK (event_json IS JSON)
);

CREATE TABLE run_session_events (
    session_id TEXT COLLATE "C" NOT NULL,
    seq BIGINT NOT NULL,
    run_id TEXT COLLATE "C" NOT NULL,
    turn_id TEXT COLLATE "C",
    event_name TEXT COLLATE "C" NOT NULL,
    recorded_at_ms BIGINT NOT NULL,
    properties_json TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (session_id, seq),
    CHECK (seq >= 1),
    CHECK (properties_json IS JSON)
);

CREATE INDEX auth_sessions_by_identity
    ON auth_sessions (identity_issuer, identity_subject, last_used_at_ms DESC);

CREATE INDEX automations_environment_id_idx
ON automations(environment_id);

CREATE INDEX oauth_authorization_codes_by_expiry
    ON oauth_authorization_codes (expires_at_ms);

CREATE INDEX platform_records_by_kind
ON platform_records(run_id, kind, seq);

CREATE INDEX refresh_tokens_by_expiry ON refresh_tokens (expires_at_ms);

CREATE UNIQUE INDEX refresh_tokens_one_live_per_session
    ON refresh_tokens (session_id) WHERE used_at_ms IS NULL;

CREATE INDEX run_session_events_by_run
ON run_session_events(run_id, session_id, seq);

CREATE INDEX run_session_records_by_run
ON run_session_records(run_id);

CREATE INDEX runs_by_automation ON runs(automation_id, created_at_ms DESC, id DESC);

CREATE INDEX runs_by_created_at ON runs(created_at_ms DESC, id DESC);

CREATE INDEX runs_by_parent ON runs(parent_id, created_at_ms DESC, id DESC);

CREATE INDEX runs_by_status ON runs(archived_at_ms, status, last_event_at_ms DESC, id DESC);

CREATE INDEX runs_by_updated_at ON runs(last_event_at_ms DESC, id DESC);
