use std::sync::Arc;

use fabro_dot::{GraphPosition, GraphReferenceKind, WorkflowGraph};
use fabro_graphviz::render;

use super::super::{
    ApiError, AppState, AsyncWriteExt, Command, EnvVars, IntoResponse, Json, LazyLock, Path,
    PathBuf, Query, RenderWorkflowGraphDirection, RenderWorkflowGraphRequest, RequiredUser,
    Response, Router, RunId, Semaphore, State, StatusCode, Stdio, apply_render_graph_env, get,
    parse_run_id_path, post, run_manifest,
};

pub(super) fn manifest_routes() -> Router<Arc<AppState>> {
    Router::new().route("/graph/render", post(render_graph_from_manifest))
}

pub(super) fn run_routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/runs/{id}/graph", get(get_graph))
        .route("/runs/{id}/graph/source", get(get_graph_source))
}

const RENDER_ERROR_PREFIX: &[u8] = b"RENDER_ERROR:";
const GRAPHVIZ_RENDER_CONCURRENCY_LIMIT: usize = 4;

static GRAPHVIZ_RENDER_SEMAPHORE: LazyLock<Semaphore> =
    LazyLock::new(|| Semaphore::new(GRAPHVIZ_RENDER_CONCURRENCY_LIMIT));

#[derive(Debug, thiserror::Error)]
pub(in crate::server) enum RenderSubprocessError {
    #[error("failed to spawn render subprocess: {0}")]
    SpawnFailed(String),
    #[error("render subprocess crashed: {0}")]
    ChildCrashed(String),
    #[error("render subprocess returned invalid output: {0}")]
    ProtocolViolation(String),
    #[error("{0}")]
    RenderFailed(String),
}

async fn render_graph_from_manifest(
    _auth: RequiredUser,
    State(state): State<Arc<AppState>>,
    Json(req): Json<RenderWorkflowGraphRequest>,
) -> Response {
    let manifest_run_defaults = state.manifest_run_defaults();
    let manifest_environment_defaults = state.environment_store().catalog_layer();
    let manifest_mcp_server_catalog = state.mcp_server_store().catalog_settings();
    let prepared = match run_manifest::prepare_manifest_with_environment_defaults(
        manifest_run_defaults.as_ref(),
        manifest_environment_defaults.as_ref(),
        &manifest_mcp_server_catalog,
        &req.manifest,
    ) {
        Ok(prepared) => prepared,
        Err(err) => return ApiError::bad_request(err.to_string()).into_response(),
    };
    let vars = match state.stores.variables.value_map().await {
        Ok(vars) => vars,
        Err(err) => {
            return ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, err.to_string())
                .into_response();
        }
    };
    let (_, ready_providers) = state.resolve_llm_client_with_ready_ids().await;
    let check = match run_manifest::check_prepared_manifest(
        &state,
        &prepared,
        vars,
        &ready_providers,
    )
    .await
    {
        Ok(check) => check,
        Err(err) => return ApiError::bad_request(err.to_string()).into_response(),
    };
    if check.has_errors() {
        return ApiError::bad_request("Validation failed").into_response();
    }

    let direction = req.direction.as_ref().map(|direction| match direction {
        RenderWorkflowGraphDirection::Lr => "LR",
        RenderWorkflowGraphDirection::Tb => "TB",
    });
    let dot_source = run_manifest::graph_source(&prepared, direction);
    render_graph_bytes(&dot_source).await
}

#[expect(
    clippy::disallowed_methods,
    reason = "Render-graph subprocess startup resolves Cargo's test binary env override when present."
)]
fn render_graph_subprocess_exe(
    exe_override: Option<&std::path::Path>,
) -> Result<PathBuf, RenderSubprocessError> {
    if let Some(path) = exe_override {
        Ok(path.to_path_buf())
    } else {
        if let Some(path) = std::env::var_os(EnvVars::CARGO_BIN_EXE_FABRO).map(PathBuf::from) {
            return Ok(path);
        }

        let current = std::env::current_exe()
            .map_err(|err| RenderSubprocessError::SpawnFailed(err.to_string()))?;
        let current_name = current.file_stem().and_then(|name| name.to_str());
        if current_name == Some("fabro") {
            return Ok(current);
        }

        // Cargo 1.100 can put test binaries in <profile>/build/<crate>/<hash>/out.
        let search_depth = if cfg!(test) { 4 } else { 1 };
        let binary = if cfg!(windows) { "fabro.exe" } else { "fabro" };
        if let Some(candidate) = current
            .ancestors()
            .skip(2)
            .take(search_depth)
            .map(|dir| dir.join(binary))
            .find(|path| path.is_file())
        {
            return Ok(candidate);
        }

        Ok(current)
    }
}

fn render_subprocess_failure(
    status: std::process::ExitStatus,
    stderr: &[u8],
) -> RenderSubprocessError {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;

        if let Some(signal) = status.signal() {
            let stderr = String::from_utf8_lossy(stderr).trim().to_string();
            let detail = if stderr.is_empty() {
                format!("terminated by signal {signal}")
            } else {
                format!("terminated by signal {signal}: {stderr}")
            };
            return RenderSubprocessError::ChildCrashed(detail);
        }
    }

    let stderr = String::from_utf8_lossy(stderr).trim().to_string();
    let detail = match status.code() {
        Some(code) if stderr.is_empty() => format!("exited with status {code}"),
        Some(code) => format!("exited with status {code}: {stderr}"),
        None if stderr.is_empty() => "child exited unsuccessfully".to_string(),
        None => format!("child exited unsuccessfully: {stderr}"),
    };
    RenderSubprocessError::ChildCrashed(detail)
}

pub(in crate::server) async fn render_dot_subprocess(
    dot_source: &str,
    exe_override: Option<&std::path::Path>,
) -> Result<Vec<u8>, RenderSubprocessError> {
    let _permit = GRAPHVIZ_RENDER_SEMAPHORE
        .acquire()
        .await
        .map_err(|err| RenderSubprocessError::SpawnFailed(err.to_string()))?;
    let exe = render_graph_subprocess_exe(exe_override)?;
    let mut cmd = Command::new(exe);
    apply_render_graph_env(&mut cmd);
    cmd.arg("__render-graph")
        .env(EnvVars::FABRO_TELEMETRY, "off")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|err| RenderSubprocessError::SpawnFailed(err.to_string()))?;
    let mut stdin = child.stdin.take().ok_or_else(|| {
        RenderSubprocessError::SpawnFailed("render subprocess stdin was not piped".to_string())
    })?;
    if let Err(err) = stdin.write_all(dot_source.as_bytes()).await {
        drop(stdin);
        let output = child
            .wait_with_output()
            .await
            .map_err(|wait_err| RenderSubprocessError::SpawnFailed(wait_err.to_string()))?;
        return Err(RenderSubprocessError::ChildCrashed(format!(
            "failed writing DOT to child stdin: {err}; {}",
            render_subprocess_failure(output.status, &output.stderr)
        )));
    }
    drop(stdin);

    let output = child
        .wait_with_output()
        .await
        .map_err(|err| RenderSubprocessError::SpawnFailed(err.to_string()))?;

    if !output.status.success() {
        return Err(render_subprocess_failure(output.status, &output.stderr));
    }

    if let Some(error) = output.stdout.strip_prefix(RENDER_ERROR_PREFIX) {
        return Err(RenderSubprocessError::RenderFailed(
            String::from_utf8_lossy(error).trim().to_string(),
        ));
    }

    if output.stdout.starts_with(b"<?xml") || output.stdout.starts_with(b"<svg") {
        return Ok(output.stdout);
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(RenderSubprocessError::ProtocolViolation(format!(
        "stdout did not contain SVG or error protocol (stdout: {:?}, stderr: {:?})",
        stdout.trim(),
        stderr.trim()
    )))
}

async fn render_graph_response(
    dot_source: &str,
    exe_override: Option<&std::path::Path>,
) -> Response {
    use fabro_graphviz::render::postprocess_svg;

    match render_dot_subprocess(dot_source, exe_override).await {
        Ok(raw) => {
            let bytes = postprocess_svg(raw);
            (StatusCode::OK, [("content-type", "image/svg+xml")], bytes).into_response()
        }
        Err(RenderSubprocessError::RenderFailed(err)) => {
            ApiError::new(StatusCode::BAD_REQUEST, err).into_response()
        }
        Err(err) => {
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response()
        }
    }
}

pub(crate) async fn render_graph_bytes(dot_source: &str) -> Response {
    render_graph_response(dot_source, None).await
}

#[cfg(test)]
pub(in crate::server) async fn render_graph_bytes_with_exe_override(
    dot_source: &str,
    exe_override: Option<&std::path::Path>,
) -> Response {
    render_graph_response(dot_source, exe_override).await
}

#[derive(serde::Deserialize)]
struct GraphParams {
    #[serde(default)]
    direction: Option<String>,
}

fn live_run_dot_source(state: &AppState, id: &RunId) -> Option<String> {
    let runs = state.runs.lock().expect("runs lock poisoned");
    runs.get(id)
        .filter(|run| !run.dot_source.is_empty())
        .map(|run| run.dot_source.clone())
}

fn graph_not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "Graph not found.")
}

async fn load_run_dot_source(state: &AppState, id: &RunId) -> Result<String, Response> {
    let dot_source = if let Some(dot) = live_run_dot_source(state, id) {
        Some(dot)
    } else {
        state
            .load_run_projection(id)
            .await
            .map_err(IntoResponse::into_response)?
            .spec
            .graph_source
            .clone()
    };

    dot_source.ok_or_else(|| graph_not_found().into_response())
}

/// The admitted graph contains expanded imported nodes, but it is a reduced
/// projection without edge labels or clusters. For workflows with `import=`,
/// rendering it is the only way to show and highlight those nodes; other
/// workflows keep their authored DOT unchanged.
fn authored_imports(authored: &str) -> Option<WorkflowGraph> {
    let parsed = WorkflowGraph::parse("workflow.fabro", authored).ok()?;
    let has_imports = parsed
        .references(GraphPosition::Entrypoint)
        .ok()?
        .iter()
        .any(|reference| matches!(reference.kind, GraphReferenceKind::Import { .. }));
    has_imports.then_some(parsed)
}

async fn load_run_graph_dot(
    state: &AppState,
    id: &RunId,
    direction: Option<&str>,
) -> Result<String, ApiError> {
    let live = live_run_dot_source(state, id);
    let projection = if live.is_none() {
        Some(state.load_run_projection(id).await?)
    } else {
        None
    };
    let authored = live
        .or_else(|| projection.as_ref()?.spec.graph_source.clone())
        .ok_or_else(graph_not_found)?;

    if let Some(parsed) = authored_imports(&authored) {
        let projection = match projection {
            Some(projection) => projection,
            None => state.load_run_projection(id).await?,
        };
        let admitted = &projection.spec.graph;
        if !admitted.nodes.is_empty() {
            // Set the layout attribute directly; labels and goals can contain rankdir text.
            return Ok(admitted.to_dot(direction.or_else(|| parsed.rankdir())));
        }
    }

    Ok(match direction {
        Some(dir) => render::apply_direction(&authored, dir).into_owned(),
        None => authored,
    })
}

async fn get_graph(
    _auth: RequiredUser,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(params): Query<GraphParams>,
) -> Response {
    let id = match parse_run_id_path(&id) {
        Ok(id) => id,
        Err(response) => return response,
    };

    let direction = params
        .direction
        .as_deref()
        .filter(|dir| matches!(*dir, "LR" | "TB" | "BT" | "RL"));
    let dot = match load_run_graph_dot(&state, &id, direction).await {
        Ok(dot) => dot,
        Err(error) => return error.into_response(),
    };

    render_graph_bytes(&dot).await
}

async fn get_graph_source(
    _auth: RequiredUser,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    let id = match parse_run_id_path(&id) {
        Ok(id) => id,
        Err(response) => return response,
    };

    match load_run_dot_source(&state, &id).await {
        Ok(dot) => (StatusCode::OK, [("content-type", "text/vnd.graphviz")], dot).into_response(),
        Err(response) => response,
    }
}
