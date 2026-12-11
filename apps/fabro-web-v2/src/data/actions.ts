import type {
	Run as ApiRun,
	RunIntent,
	RunProjection,
	SubmitAnswerRequest,
	UpdateRunRequest,
} from "@qltysh/fabro-api-client";
import type { FabroWorkflow, OpenQuestion, Run } from "#data/live.ts";

// What the app's buttons change on the Fabro server, through /api/v1. Each
// action reloads the page once the server has the change, so every page reads
// the new state; a failure is reported in a dialog and changes nothing.

async function send<T>(
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	const res = await fetch(`/api/v1${path}`, {
		method,
		credentials: "same-origin",
		headers: { accept: "application/json", "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	if (!res.ok) {
		const problem = (await res.json().catch(() => null)) as {
			errors?: { detail?: string }[];
		} | null;
		throw new Error(
			problem?.errors?.[0]?.detail ?? `${method} ${path}: ${res.status}`,
		);
	}
	return (await res.json().catch(() => null)) as T;
}

/** Runs `change`, then reloads at the hash it returns or the current page. */
async function act(
	what: string,
	change: () => Promise<string | undefined>,
): Promise<void> {
	try {
		const next = await change();
		if (next) window.location.hash = next;
		window.location.reload();
	} catch (error) {
		window.alert(
			`Could not ${what}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

export function answerQuestion(
	run: Run,
	question: OpenQuestion,
	answer: SubmitAnswerRequest,
): Promise<void> {
	return act("answer the question", async () => {
		await send(
			"POST",
			`/runs/${run.id}/questions/${encodeURIComponent(question.id)}/answer`,
			answer,
		);
		return undefined;
	});
}

/** Retries a finished run as a new run, and opens it. */
export function retryRun(run: Run): Promise<void> {
	return act("retry the run", async () => {
		const retried = await send<ApiRun>("POST", `/runs/${run.id}/retry`);
		return `#/runs/${retried.id}`;
	});
}

/** Cancels a run in flight, and waits a little for the run to finish stopping. */
export function cancelRun(run: Run): Promise<void> {
	return act("cancel the run", async () => {
		await send("POST", `/runs/${run.id}/cancel`);
		for (let i = 0; i < 20; i++) {
			const now = await send<ApiRun>("GET", `/runs/${run.id}`);
			if (["succeeded", "failed", "dead"].includes(now.lifecycle.status.kind))
				break;
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		return undefined;
	});
}

export function renameRun(run: Run, title: string): Promise<void> {
	return act("rename the run", async () => {
		const update: UpdateRunRequest = { title };
		await send("PATCH", `/runs/${run.id}`, update);
		return undefined;
	});
}

/**
 * Starts a new run of a workflow with the form's inputs, and opens it. The
 * server has no workflow catalog yet, so the run reuses the workflow version
 * and target of the workflow's newest run: the definition that run recorded,
 * not the repository's current file.
 */
export function startWorkflow(
	workflow: FabroWorkflow,
	inputs: Readonly<Record<string, string>>,
): Promise<void> {
	return act("start the run", async () => {
		const { spec } = await send<RunProjection>(
			"GET",
			`/runs/${workflow.latestRunId}/state`,
		);
		if (!spec.workflow_version_id || !spec.target)
			throw new Error("the newest run records no workflow version or target");
		const intent: RunIntent = {
			workflow_version_id: spec.workflow_version_id,
			target: spec.target,
			environment_id: spec.settings.run.environment.id,
			args: { inputs },
		};
		const created = await send<ApiRun>("POST", "/runs", intent);
		await send("POST", `/runs/${created.id}/start`, {});
		return `#/runs/${created.id}`;
	});
}

/** Ends this browser's session; the reload lands on the sign-in page. */
export function signOut(): Promise<void> {
	return act("sign out", async () => {
		// Logout answers with a redirect to the main UI's /login page; don't follow it.
		const res = await fetch("/auth/logout", {
			method: "POST",
			credentials: "same-origin",
			redirect: "manual",
		});
		if (!res.ok && res.type !== "opaqueredirect")
			throw new Error(`POST /auth/logout: ${res.status}`);
		return "#/";
	});
}
