import type { DiffFile, RunDetail, RunOutput } from "@lithos/ui/run-model";
import type {
	PaginatedRunFileList,
	PaginatedRunStageList,
	PullRequestResponse,
	SystemInfoResponse,
	WorkflowSettings,
} from "@qltysh/fabro-api-client";
import { useMemo } from "react";
import type { SWRConfiguration } from "swr";
import useSwr from "swr";
import type {
	FabroWorkflow,
	Run,
	Viewer,
	WorkflowDefinition,
} from "#data/live.ts";
import {
	fetchGraph,
	fetchRuns,
	fetchStageOutputs,
	json,
	toDiffFiles,
	toRun,
	toRunDetail,
	toWorkflowDefinition,
} from "#data/live.ts";

// What each page reads from the server, as SWR hooks keyed by the API path
// they read, so pages that read the same thing share one request.

/** For what a run never changes once written, such as its graph. */
const immutableOptions: SWRConfiguration = {
	revalidateIfStale: false,
	revalidateOnFocus: false,
	revalidateOnReconnect: false,
};

/** Every run's /runs summary, archived included. */
export function useRuns(viewer: Viewer) {
	return useSwr<readonly Run[]>("/runs", async () =>
		(await fetchRuns()).map((run) => toRun(run, viewer)),
	);
}

/** This Fabro server, named for the rail: "Fabro" until its version loads. */
export function useServerName(): string {
	const { data } = useSwr(
		"/system/info",
		(path: string) => json<SystemInfoResponse>(path),
		immutableOptions,
	);
	return data ? `Fabro ${data.version}` : "Fabro";
}

/** A run's stages, every visit of each. */
export function useRunStages(runId: string) {
	return useSwr(
		`/runs/${runId}/stages`,
		async (path: string) => (await json<PaginatedRunStageList>(path)).data,
	);
}

/** A run's graph as written. */
export function useRunGraph(runId: string) {
	return useSwr(
		`/runs/${runId}/graph/source`,
		() => fetchGraph(runId),
		immutableOptions,
	);
}

/** A run's steps, graph, and timeline: its stages, their output, and its graph. */
export function useRunDetail(run: Run): {
	readonly data: RunDetail | undefined;
	readonly error: unknown;
} {
	const stages = useRunStages(run.id);
	const graph = useRunGraph(run.id);
	const stageData = stages.data;
	const outputs = useSwr(
		stageData
			? `/runs/${run.id}/stages/logs/output#${stageData.map((s) => s.id).join()}`
			: null,
		() => fetchStageOutputs(run.id, stageData ?? []),
	);
	const data = useMemo(
		() =>
			stageData && graph.data && outputs.data
				? toRunDetail(run, graph.data, stageData, outputs.data)
				: undefined,
		[run, graph.data, stageData, outputs.data],
	);
	return { data, error: stages.error ?? graph.error ?? outputs.error };
}

/**
 * A run's changed files, once `enabled`. /files reads the run's sandbox,
 * which takes seconds and can be gone for older runs, so it loads only for
 * the view that shows the files, and once per page load.
 */
export function useRunFiles(runId: string, enabled: boolean) {
	return useSwr<readonly DiffFile[]>(
		enabled ? `/runs/${runId}/files` : null,
		async (path: string) =>
			toDiffFiles((await json<PaginatedRunFileList>(path)).data),
		immutableOptions,
	);
}

/** A workflow's description, inputs, and graph, from its newest run. */
export function useWorkflowDefinition(workflow: FabroWorkflow): {
	readonly data: WorkflowDefinition | undefined;
	readonly error: unknown;
} {
	const runId = workflow.latestRunId;
	const settings = useSwr(
		`/runs/${runId}/settings`,
		(path: string) => json<WorkflowSettings>(path),
		immutableOptions,
	);
	const graph = useRunGraph(runId);
	const data = useMemo(
		() =>
			settings.data && graph.data
				? toWorkflowDefinition(workflow, settings.data, graph.data)
				: undefined,
		[workflow, settings.data, graph.data],
	);
	return { data, error: settings.error ?? graph.error };
}

/**
 * A run's output with its pull request's state. The /runs summary links a
 * pull request without saying whether it merged, so a run that links one
 * reads it from GitHub through the server, as the main web UI does.
 */
export function useRunOutput(run: Run): RunOutput {
	const { data } = useSwr(
		run.output.type === "pr" ? `/runs/${run.id}/pull_request` : null,
		(path: string) => json<PullRequestResponse>(path),
	);
	const details = data?.data.details;
	return run.output.type === "pr" && details?.merged
		? { ...run.output, state: "merged" }
		: run.output;
}
