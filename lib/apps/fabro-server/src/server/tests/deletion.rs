//! Cleanup failures leave completed workflow results intact. These tests run
//! real Host scopes and temporarily obstruct the provider registry to exercise
//! Petri's prune error path without Docker or process-wide environment changes.

use fabro_petri::petri::RunKey;
use fabro_types::RunProjection;

use super::*;

struct DeletionRun {
    state:      Arc<AppState>,
    app:        Router,
    id:         RunId,
    vault_path: PathBuf,
    _source:    tempfile::TempDir,
}

fn deletion_state_builder(vault_path: PathBuf) -> TestAppStateBuilder {
    TestAppStateBuilder::new()
        .vault_path(vault_path)
        .default_environment_provider(Some(SandboxProviderKind::LOCAL))
        .runtime_settings(
            default_test_server_settings(),
            manifest_run_defaults_from_toml("_version = 1\n\n[run.environment]\nid = \"local\"\n"),
        )
}

/// A run created over the API on a Host environment, not yet started.
async fn created_deletion_run(script: &str) -> DeletionRun {
    let vault_path = test_secret_store_path();
    let state = deletion_state_builder(vault_path.clone())
        .in_process_execution()
        .build();
    let app = build_test_router(Arc::clone(&state));
    spawn_scheduler(Arc::clone(&state));
    let workflow = format!(
        r#"digraph Cleanup {{
    graph [goal="Finish the required command", default_max_retries=0]
    start [shape=Mdiamond]
    work [shape=parallelogram, script="{script}", goal_gate=true, max_retries=0]
    exit [shape=Msquare]
    start -> work -> exit
}}"#,
    );
    let source = tempfile::tempdir().unwrap();
    let mut intent = test_intent(&app, &workflow).await;
    intent["target"] = json!({ "kind": "folder", "path": source.path() });
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(api("/runs"))
                .header("content-type", "application/json")
                .body(Body::from(intent.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let created = response_json!(response, StatusCode::CREATED).await;
    let id = created["id"].as_str().unwrap().parse::<RunId>().unwrap();
    DeletionRun {
        state,
        app,
        id,
        vault_path,
        _source: source,
    }
}

async fn start_deletion_run(run: &DeletionRun) {
    let response = run
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(api(&format!("/runs/{}/start", run.id)))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_status!(response, StatusCode::OK).await;
}

async fn wait_until_finished(run: &DeletionRun) {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let projection = run_records::require_projection(&run.state, run.id)
                .await
                .unwrap();
            let key = RunKey::new(run.id.to_string());
            if projection.status.is_terminal()
                && run
                    .state
                    .petri_runs
                    .store()
                    .owner(&key)
                    .await
                    .unwrap()
                    .is_none()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the run finishes and releases its lease");
}

async fn completed_deletion_run(script: &str, cancel: bool) -> DeletionRun {
    let run = created_deletion_run(script).await;
    start_deletion_run(&run).await;
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let projection = run_records::require_projection(&run.state, run.id)
                .await
                .unwrap();
            if projection
                .sandbox
                .as_ref()
                .and_then(fabro_types::RunSandbox::instance)
                .is_some()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the run acquires a Host scope");
    if cancel {
        let response = run
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(api(&format!("/runs/{}/cancel", run.id)))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_status!(response, StatusCode::ACCEPTED).await;
    }
    wait_until_finished(&run).await;
    run
}

fn obstruct_host_registry(run: &DeletionRun) -> (PathBuf, PathBuf) {
    let petri_dir = Storage::new(run.state.server_storage_dir())
        .run_scratch(&run.id)
        .root()
        .join("petri");
    let registry = petri_dir.join("host-registry");
    let saved = petri_dir.join("saved-host-registry");
    // Fault injection belongs in this server unit test: all workflow state was
    // created through the API, and only the temporary provider filesystem is
    // obstructed. The managed workspace remains available for a later retry.
    std::fs::rename(&registry, &saved).unwrap();
    std::fs::write(&registry, "provider unavailable").unwrap();
    (registry, saved)
}

async fn deletion_response(app: &Router, id: RunId, force: bool) -> Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(api(&format!("/runs/{id}?force={force}")))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn assert_completed_result(app: &Router, id: RunId, before: &RunProjection) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(api(&format!("/runs/{id}/state")))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let after = response_json!(response, StatusCode::OK).await;
    assert_eq!(
        after["status"],
        serde_json::to_value(before.status).unwrap()
    );
    assert_eq!(
        after["status_updated_at"],
        serde_json::to_value(before.status_updated_at).unwrap()
    );
    assert_eq!(
        after["conclusion"],
        serde_json::to_value(&before.conclusion).unwrap()
    );
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(api("/runs"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let list = response_json!(response, StatusCode::OK).await;
    assert!(
        list["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|run| run_json_id(run) == Some(id.to_string().as_str())),
        "failed cleanup must not hide the run from the default list"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_cleanup_preserves_completed_results_across_retries_and_restart() {
    for (script, cancel, expected) in [
        ("echo completed", false, RunStatus::Succeeded {
            reason: SuccessReason::Completed,
        }),
        ("exit 1", false, RunStatus::Failed {
            reason: FailureReason::WorkflowError,
        }),
        ("sleep 30", true, RunStatus::Failed {
            reason: FailureReason::Cancelled,
        }),
    ] {
        let run = completed_deletion_run(script, cancel).await;
        let before = run_records::require_projection(&run.state, run.id)
            .await
            .unwrap();
        assert_eq!(before.status, expected);
        let workspace = PathBuf::from(
            &before
                .sandbox
                .as_ref()
                .unwrap()
                .instance()
                .unwrap()
                .runtime
                .working_directory,
        );
        let (registry, saved) = obstruct_host_registry(&run);
        for _ in 0..2 {
            let response = deletion_response(&run.app, run.id, false).await;
            let error = response_json!(response, StatusCode::CONFLICT).await;
            let detail = error["errors"][0]["detail"].as_str().unwrap();
            assert!(detail.contains("Failed to delete the run's sandboxes"));
            assert!(detail.contains("delete it again to retry"));
            assert!(workspace.is_dir());
            assert_completed_result(&run.app, run.id, &before).await;
        }
        run.state.shutdown.cancel();
        let after = deletion_state_builder(run.vault_path.clone())
            .store_bundle(
                Arc::clone(&run.state.stores.runs),
                run.state.artifact_store.clone(),
            )
            .build();
        let app = build_test_router(Arc::clone(&after));
        assert_eq!(
            reconcile_incomplete_runs_on_startup(&after).await.unwrap(),
            0
        );
        assert_completed_result(&app, run.id, &before).await;
        let response = deletion_response(&app, run.id, false).await;
        assert_status!(response, StatusCode::CONFLICT).await;
        assert_completed_result(&app, run.id, &before).await;
        std::fs::remove_file(&registry).unwrap();
        std::fs::rename(saved, registry).unwrap();
        let response = deletion_response(&app, run.id, false).await;
        assert_status!(response, StatusCode::NO_CONTENT).await;
        assert!(!workspace.exists());
        let response = app
            .oneshot(
                Request::builder()
                    .uri(api(&format!("/runs/{}", run.id)))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_status!(response, StatusCode::NOT_FOUND).await;
        after.shutdown.cancel();
    }
}

/// The `sandbox_cleanup_failed` notices recorded on the run.
async fn cleanup_failure_notices(run: &DeletionRun) -> usize {
    run.state
        .stores
        .run_summaries
        .platform_records()
        .read_after(&run.id, 0)
        .await
        .unwrap()
        .iter()
        .filter(|stored| {
            matches!(
                &stored.record,
                PlatformRecord::RunNotice(notice)
                    if notice.code == RunNoticeCode::SandboxCleanupFailed.to_string()
            )
        })
        .count()
}

async fn assert_run_gone(run: &DeletionRun) {
    let response = run
        .app
        .clone()
        .oneshot(
            Request::builder()
                .uri(api(&format!("/runs/{}", run.id)))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_status!(response, StatusCode::NOT_FOUND).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn force_keeps_a_run_whose_cleanup_failed_until_a_retry_cleans_it() {
    let run = completed_deletion_run("echo completed", false).await;
    let projection = run_records::require_projection(&run.state, run.id)
        .await
        .unwrap();
    let workspace = PathBuf::from(
        &projection
            .sandbox
            .as_ref()
            .unwrap()
            .instance()
            .unwrap()
            .runtime
            .working_directory,
    );
    let (registry, saved) = obstruct_host_registry(&run);
    // A Removing run needs no force, and force bypasses only the active-run
    // check: neither leaves the run's sandboxes behind untracked.
    run_records::lifecycle(
        &run.state,
        run.id,
        run_records::transition(RunLifecycleKind::Removing, RunStatus::Removing),
    )
    .await
    .unwrap();
    for force in [false, true] {
        let response = deletion_response(&run.app, run.id, force).await;
        let error = response_json!(response, StatusCode::CONFLICT).await;
        let detail = error["errors"][0]["detail"].as_str().unwrap();
        assert!(detail.contains("Failed to delete the run's sandboxes"));
        assert!(workspace.is_dir());
    }
    assert_eq!(cleanup_failure_notices(&run).await, 2);
    std::fs::remove_file(&registry).unwrap();
    std::fs::rename(saved, registry).unwrap();
    let response = deletion_response(&run.app, run.id, true).await;
    assert_status!(response, StatusCode::NO_CONTENT).await;
    assert!(!workspace.exists());
    assert_run_gone(&run).await;
    run.state.shutdown.cancel();
}

/// A run stopped before its sandbox reached the projection still holds the
/// lease Petri recorded before asking the provider to create. Deletion
/// prunes it through Petri rather than calling the run clean.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_interrupted_allocation_is_pruned_before_its_run_is_deleted() {
    let run = created_deletion_run("echo completed").await;
    let petri_dir = Storage::new(run.state.server_storage_dir())
        .run_scratch(&run.id)
        .root()
        .join("petri");
    let registry = petri_dir.join("host-registry");
    std::fs::create_dir_all(&petri_dir).unwrap();
    std::fs::write(&registry, "provider unavailable").unwrap();
    start_deletion_run(&run).await;
    wait_until_finished(&run).await;
    let projection = run_records::require_projection(&run.state, run.id)
        .await
        .unwrap();
    assert!(
        projection
            .sandbox
            .as_ref()
            .and_then(fabro_types::RunSandbox::instance)
            .is_none(),
        "the allocation never reached the projection"
    );
    assert!(
        fabro_petri::prune::holds_sandboxes(
            &*run.state.petri_runs.shared_store(),
            &run.id.to_string()
        )
        .await
        .unwrap(),
        "Petri recorded the allocation"
    );
    // The provider is still unreachable: the delete must try it and fail,
    // not report a run with no projected sandbox as clean.
    let response = deletion_response(&run.app, run.id, true).await;
    assert_status!(response, StatusCode::CONFLICT).await;
    assert_eq!(cleanup_failure_notices(&run).await, 1);
    std::fs::remove_file(&registry).unwrap();
    let response = deletion_response(&run.app, run.id, false).await;
    assert_status!(response, StatusCode::NO_CONTENT).await;
    assert_run_gone(&run).await;
    run.state.shutdown.cancel();
}
