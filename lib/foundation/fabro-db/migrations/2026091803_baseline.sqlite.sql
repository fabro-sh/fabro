-- Fabro's schema as of migration 2026091803, for SQLite.
--
-- This baseline replaces the 21 sqlx migrations in ../sqlx-migrations. Each
-- statement is the text SQLite stores for an object those migrations create,
-- copied verbatim from sqlite_master, so a fresh database and an existing one
-- stamped with this baseline hold byte-identical schemas. That is why some
-- tables read the way ALTER TABLE left them. The schema test checks it; edit
-- the schema through a new migration, never here.

CREATE TABLE variables (
    name TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (length(name) > 0),
    CHECK (substr(name, 1, 1) GLOB '[A-Za-z_]'),
    CHECK (name NOT GLOB '*[^A-Za-z0-9_]*'),
    CHECK (length(created_at) > 0),
    CHECK (length(updated_at) > 0)
);

CREATE TABLE "environments" (
    id TEXT PRIMARY KEY NOT NULL,
    revision TEXT NOT NULL,
    provider TEXT NOT NULL,
    cwd TEXT,
    image_docker TEXT,
    image_dockerfile_inline TEXT,
    resources_cpu INTEGER,
    resources_memory TEXT,
    resources_disk TEXT,
    network_mode TEXT NOT NULL,
    network_allow_json TEXT NOT NULL DEFAULT '[]',
    lifecycle_preserve INTEGER NOT NULL,
    lifecycle_stop_on_terminal INTEGER NOT NULL,
    lifecycle_auto_stop TEXT,
    labels_json TEXT NOT NULL DEFAULT '{}',
    env_json TEXT NOT NULL DEFAULT '{}',
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) GLOB '[a-z0-9]'),
    CHECK (id NOT GLOB '*[^a-z0-9-]*'),
    CHECK (id <> 'local'),
    CHECK (length(revision) = 64),
    CHECK (revision NOT GLOB '*[^0-9a-f]*'),
    CHECK (length(provider) BETWEEN 1 AND 64),
    CHECK (substr(provider, 1, 1) GLOB '[a-z0-9]'),
    CHECK (substr(provider, -1, 1) GLOB '[a-z0-9]'),
    CHECK (provider NOT GLOB '*[^a-z0-9-]*'),
    CHECK (network_mode IN ('allow_all', 'block', 'cidr_allow_list')),
    CHECK (lifecycle_preserve IN (0, 1)),
    CHECK (lifecycle_stop_on_terminal IN (0, 1)),
    CHECK (json_valid(network_allow_json)),
    CHECK (json_valid(labels_json)),
    CHECK (json_valid(env_json))
);

CREATE TABLE secrets (
    name TEXT PRIMARY KEY NOT NULL,
    secret_type TEXT NOT NULL,
    value TEXT NOT NULL,
    description TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (length(name) > 0),
    CHECK (secret_type IN ('token', 'oauth', 'file')),
    CHECK (revision > 0),
    CHECK (length(created_at) > 0),
    CHECK (length(updated_at) > 0),
    CHECK (
        (secret_type IN ('token', 'oauth')
            AND substr(name, 1, 1) GLOB '[A-Za-z_]'
            AND name NOT GLOB '*[^A-Za-z0-9_]*')
        OR
        (secret_type = 'file'
            AND (
                name = 'GITHUB_APP_PRIVATE_KEY'
                OR (
                    substr(name, 1, 1) = '/'
                    AND substr(name, -1, 1) <> '/'
                )
            ))
    )
);

CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY NOT NULL,
    revision TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT,
    transport_type TEXT NOT NULL,
    protocol TEXT,
    command_json TEXT,
    url TEXT,
    port INTEGER,
    env_json TEXT,
    headers_json TEXT,
    startup_timeout_secs INTEGER NOT NULL,
    tool_timeout_secs INTEGER NOT NULL,
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) GLOB '[a-z0-9]'),
    CHECK (id NOT GLOB '*[^a-z0-9-]*'),
    CHECK (length(revision) = 64),
    CHECK (revision NOT GLOB '*[^0-9a-f]*'),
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
            AND json_valid(command_json)
            AND json_type(command_json) = 'array'
            AND json_array_length(command_json) > 0
            AND json_type(command_json, '$[0]') = 'text'
            AND length(trim(json_extract(command_json, '$[0]'))) > 0
            AND url IS NULL
            AND port IS NULL
            AND env_json IS NOT NULL
            AND json_valid(env_json)
            AND json_type(env_json) = 'object'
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
            AND json_valid(headers_json)
            AND json_type(headers_json) = 'object'
        )
        OR
        (
            transport_type = 'sandbox'
            AND protocol IS NOT NULL
            AND command_json IS NOT NULL
            AND json_valid(command_json)
            AND json_type(command_json) = 'array'
            AND json_array_length(command_json) > 0
            AND json_type(command_json, '$[0]') = 'text'
            AND length(trim(json_extract(command_json, '$[0]'))) > 0
            AND url IS NULL
            AND port BETWEEN 1 AND 65535
            AND env_json IS NOT NULL
            AND json_valid(env_json)
            AND json_type(env_json) = 'object'
            AND headers_json IS NULL
        )
    )
);

CREATE TABLE automations (
    id TEXT PRIMARY KEY NOT NULL,
    revision TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    api_enabled INTEGER NOT NULL,
    target_repository TEXT NOT NULL,
    target_branch TEXT NOT NULL,
    target_workflow TEXT NOT NULL, target_tag TEXT
    CHECK (target_tag IS NULL OR length(target_tag) BETWEEN 1 AND 255), target_sha TEXT
    CHECK (
        target_sha IS NULL
        OR (
            length(target_sha) = 40
            AND target_sha NOT GLOB '*[^0-9a-f]*'
        )
    ), environment_id TEXT
REFERENCES environments(id) ON DELETE RESTRICT, last_error TEXT, workflow_source_repository TEXT
    CHECK (
        workflow_source_repository IS NULL
        OR length(workflow_source_repository) BETWEEN 3 AND 140
    ), workflow_source_branch TEXT
    CHECK (
        workflow_source_branch IS NULL
        OR length(workflow_source_branch) BETWEEN 1 AND 255
    ), workflow_source_tag TEXT
    CHECK (
        workflow_source_tag IS NULL
        OR length(workflow_source_tag) BETWEEN 1 AND 255
    ), workflow_source_sha TEXT
    CHECK (
        workflow_source_sha IS NULL
        OR (
            length(workflow_source_sha) = 40
            AND workflow_source_sha NOT GLOB '*[^0-9a-f]*'
        )
    ),
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) GLOB '[a-z0-9]'),
    CHECK (id NOT GLOB '*[^a-z0-9-]*'),
    CHECK (length(revision) = 64),
    CHECK (revision NOT GLOB '*[^0-9a-f]*'),
    CHECK (length(trim(name)) > 0),
    CHECK (api_enabled IN (0, 1)),
    CHECK (length(target_repository) BETWEEN 3 AND 140),
    CHECK (length(target_branch) BETWEEN 1 AND 255),
    CHECK (length(target_workflow) BETWEEN 1 AND 255)
);

CREATE TABLE automation_triggers (
    automation_id TEXT NOT NULL,
    id TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    expression TEXT NOT NULL,
    PRIMARY KEY (automation_id, id),
    FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE,
    CHECK (length(id) BETWEEN 1 AND 63),
    CHECK (substr(id, 1, 1) GLOB '[a-z0-9]'),
    CHECK (id NOT GLOB '*[^a-z0-9_-]*'),
    CHECK (enabled IN (0, 1)),
    CHECK (length(trim(expression)) > 0)
);

CREATE TABLE "runs" (
    id TEXT PRIMARY KEY NOT NULL,
    created_at_ms INTEGER NOT NULL,
    started_at_ms INTEGER,
    last_event_at_ms INTEGER NOT NULL,
    completed_at_ms INTEGER,
    status TEXT NOT NULL,
    archived_at_ms INTEGER,
    parent_id TEXT,
    title TEXT NOT NULL,
    workflow_slug TEXT,
    workflow_name TEXT,
    repository_name TEXT,
    automation_id TEXT,
    diff_additions INTEGER NOT NULL DEFAULT 0,
    diff_deletions INTEGER NOT NULL DEFAULT 0,
    total_usd_micros INTEGER,
    summary_json TEXT NOT NULL,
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
    CHECK (json_valid(summary_json))
);

CREATE TABLE auth_sessions (
    id                TEXT PRIMARY KEY NOT NULL,
    identity_issuer   TEXT NOT NULL,
    identity_subject  TEXT NOT NULL,
    login             TEXT NOT NULL,
    name              TEXT NOT NULL,
    email             TEXT NOT NULL,
    avatar_url        TEXT NOT NULL DEFAULT '',
    user_agent        TEXT NOT NULL DEFAULT '',
    created_at_ms     INTEGER NOT NULL,
    last_used_at_ms   INTEGER NOT NULL,
    CHECK (length(id) = 36),
    CHECK (length(identity_issuer) > 0),
    CHECK (length(identity_subject) > 0)
);

CREATE TABLE refresh_tokens (
    token_hash    BLOB PRIMARY KEY NOT NULL,
    session_id    TEXT NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    issued_at_ms  INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    used_at_ms    INTEGER,
    CHECK (length(token_hash) = 32),
    CHECK (expires_at_ms > issued_at_ms)
);

CREATE TABLE blobs (
    hash TEXT PRIMARY KEY NOT NULL,
    data BLOB NOT NULL,
    CHECK (length(hash) = 64),
    CHECK (hash = lower(hash)),
    CHECK (hash NOT GLOB '*[^0-9a-f]*')
);

CREATE TABLE oauth_authorization_codes (
    code_hash          BLOB PRIMARY KEY NOT NULL,
    identity_issuer    TEXT NOT NULL,
    identity_subject   TEXT NOT NULL,
    login              TEXT NOT NULL,
    name               TEXT NOT NULL,
    email              TEXT NOT NULL,
    avatar_url         TEXT NOT NULL DEFAULT '',
    code_challenge     TEXT NOT NULL,
    redirect_uri       TEXT NOT NULL,
    expires_at_ms      INTEGER NOT NULL,

    CHECK (length(code_hash) = 32),
    CHECK (length(identity_issuer) > 0),
    CHECK (length(identity_subject) > 0)
);

CREATE TABLE run_session_records (
    session_id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL,
    record_json TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    CHECK (json_valid(record_json))
);

CREATE TABLE petri_runs (
    run_id TEXT PRIMARY KEY NOT NULL,
    created_at_ms INTEGER NOT NULL,
    owner_id TEXT NULL,
    acquired_at_ms INTEGER NULL
);

CREATE TABLE petri_records (
    run_id TEXT NOT NULL,
    log TEXT NOT NULL,
    seq INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL,
    record_json TEXT NOT NULL,
    PRIMARY KEY (run_id, log, seq),
    CHECK (json_valid(record_json))
);

CREATE TABLE platform_records (
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    record_json TEXT NOT NULL,
    execution INTEGER NULL,
    firing INTEGER NULL,
    PRIMARY KEY (run_id, seq),
    CHECK (seq >= 1),
    CHECK (json_valid(record_json))
);

CREATE TABLE petri_projection (
    run_id TEXT PRIMARY KEY NOT NULL,
    projection_json TEXT NOT NULL,
    fold_json TEXT NOT NULL,
    positions_json TEXT NOT NULL,
    stream_seq INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    CHECK (stream_seq >= 0),
    CHECK (json_valid(projection_json)),
    CHECK (json_valid(fold_json)),
    CHECK (json_valid(positions_json))
);

CREATE TABLE petri_stream (
    run_id TEXT NOT NULL,
    stream_seq INTEGER NOT NULL,
    item_kind TEXT NOT NULL,
    item_id TEXT NOT NULL,
    event_json TEXT NOT NULL,
    PRIMARY KEY (run_id, stream_seq),
    CHECK (stream_seq >= 1),
    CHECK (item_kind IN ('petri', 'platform')),
    CHECK (json_valid(event_json))
);

CREATE TABLE run_session_events (
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    run_id TEXT NOT NULL,
    turn_id TEXT,
    event_name TEXT NOT NULL,
    recorded_at_ms INTEGER NOT NULL,
    properties_json TEXT NOT NULL,
    PRIMARY KEY (session_id, seq),
    CHECK (seq >= 1),
    CHECK (json_valid(properties_json))
) WITHOUT ROWID;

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

CREATE TRIGGER automation_workflow_source_all_or_none_insert
BEFORE INSERT ON automations
WHEN
    (NEW.workflow_source_repository IS NULL)
    + (NEW.workflow_source_branch IS NULL) NOT IN (0, 2)
    OR (
        NEW.workflow_source_repository IS NULL
        AND (NEW.workflow_source_tag IS NOT NULL OR NEW.workflow_source_sha IS NOT NULL)
    )
BEGIN
    SELECT RAISE(ABORT, 'automation workflow source requires repository and branch together');
END;

CREATE TRIGGER automation_workflow_source_all_or_none_update
BEFORE UPDATE OF
    workflow_source_repository,
    workflow_source_branch,
    workflow_source_tag,
    workflow_source_sha
ON automations
WHEN
    (NEW.workflow_source_repository IS NULL)
    + (NEW.workflow_source_branch IS NULL) NOT IN (0, 2)
    OR (
        NEW.workflow_source_repository IS NULL
        AND (NEW.workflow_source_tag IS NOT NULL OR NEW.workflow_source_sha IS NOT NULL)
    )
BEGIN
    SELECT RAISE(ABORT, 'automation workflow source requires repository and branch together');
END;
