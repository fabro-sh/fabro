// biome-ignore-all lint/style/useNamingConvention: the API shapes below mirror fabro-api.yaml's snake_case fields
import type { HistoryStripItem } from "@lithos/ui/history-strip";
import type {
	DiffFile,
	RunDetail,
	RunGraphEdge,
	RunHeader,
	RunKind,
	RunOutput,
	RunOutputArtifact,
	RunPerson,
	RunPhase,
	RunSize,
	RunStep,
	RunSummary,
	RunTimelineEvent,
	StepKind,
	StepStatus,
} from "@lithos/ui/run-model";
import type { SidebarRunStatus } from "@lithos/ui/sidebar-runs";
import type { WorkflowIcon } from "@lithos/ui/workflow-model";

// The app's data: what it reads from this Fabro server's /api/v1, and how it
// maps that into the run records lithos-ui's run components draw
// (@lithos/ui/run-model). Each page reads only what it shows, through the
// hooks in queries.ts: lists read the /runs summaries, and a run's stages,
// graph, and files load when its page opens. Every action reloads the page.

/** The signed-in person. */
export interface Viewer extends RunPerson {
	readonly login: string;
	readonly email: string;
}

/** A run on this server, read from its /runs summary, in lithos-ui's run record plus what Fabro's actions need. */
export interface Run extends RunHeader {
	/** the rail group it sits in; archived runs have none */
	readonly status?: SidebarRunStatus;
	readonly archived: boolean;
	readonly goal: string;
	/** the API's lifecycle status kind, such as "running" or "failed" */
	readonly lifecycle: string;
	/** the run's phase, read from its lifecycle */
	readonly phase: RunPhase;
	/** why a finished run ended, such as "cancelled" */
	readonly reason?: string;
	/** the question the run waits on, if any */
	readonly question: OpenQuestion | null;
	/** POST /runs/:id/retry accepts it: the run is finished */
	readonly canRetry: boolean;
	/** POST /runs/:id/cancel accepts it: the run is in flight */
	readonly canCancel: boolean;
	readonly summary: RunSummary;
	/** its workflow's name, such as "Feature Delivery" */
	readonly workflowTitle: string;
	/** the files its diff summary counts, which stay at zero until the run finishes */
	readonly changedFiles: number;
	/** the run as /runs returned it */
	readonly api: ApiRun;
}

/** A workflow, read from the run summaries this server has recorded of it. */
export interface FabroWorkflow {
	/** the workflow's slug, such as "feature-delivery" */
	readonly id: string;
	readonly title: string;
	readonly icon: WorkflowIcon;
	/** the goal of its newest run */
	readonly goal: string;
	readonly repos: readonly string[];
	readonly path: string;
	/** its newest run, whose definition START reuses and whose settings and graph describe the workflow */
	readonly latestRunId: string;
	readonly runs: number;
	readonly runs7d: number;
	readonly medianDuration: string;
	readonly passRate: string;
	readonly lastRun: string;
	/** finished runs, oldest first */
	readonly history: readonly HistoryStripItem[];
}

/** A workflow as its newest run recorded it: read when its page opens. */
export interface WorkflowDefinition {
	readonly description: string;
	/** inputs with the value its newest run used */
	readonly inputs: readonly { readonly name: string; readonly value: string }[];
	/** the graph as written, for RunGraph: every step pending */
	readonly blueprint: RunDetail;
}

/** Something waiting on a person, shown in the rail's notifications menu. */
export interface Notification {
	readonly id: string;
	readonly kind: "question" | "failed";
	readonly title: string;
	readonly detail: string;
	readonly href: string;
}

export class Unauthorized extends Error {}

// --- API shapes (the parts of fabro-api.yaml this app reads) ---------------

interface ApiRun {
	readonly id: string;
	readonly title: string;
	readonly goal: string;
	readonly workflow: {
		readonly slug: string;
		readonly name: string | null;
		readonly graph_name: string | null;
	};
	readonly repository: { readonly name: string } | null;
	readonly created_by: { readonly login?: string } | null;
	readonly labels: Record<string, string>;
	readonly lifecycle: {
		readonly status: { readonly kind: string; readonly reason?: string };
		readonly archived: boolean;
	};
	readonly timestamps: {
		readonly created_at: string;
		readonly started_at: string | null;
		readonly last_event_at: string | null;
		readonly completed_at: string | null;
	};
	readonly timing: { readonly wall_time_ms: number } | null;
	readonly size: RunSize | null;
	readonly diff: { readonly files_changed: number } | null;
	readonly pull_request: {
		readonly number?: number;
		readonly state?: string;
		readonly merged?: boolean;
	} | null;
	readonly current_question: {
		readonly id: string;
		readonly text: string;
		readonly stage: string;
		readonly question_type: string;
		/** left out when the question has no options */
		readonly options?: readonly {
			readonly key: string;
			readonly label: string;
		}[];
		readonly allow_freeform?: boolean;
	} | null;
}

export interface ApiStage {
	readonly id: string;
	readonly name: string;
	readonly node_id: string;
	readonly handler: string;
	readonly status: string;
	readonly visit: number;
	readonly started_at: string | null;
	readonly wall_time_ms: number | null;
}

export interface ApiSettings {
	readonly workflow: {
		readonly name: string | null;
		readonly description: string | null;
	};
	readonly run: { readonly inputs: Record<string, unknown> };
}

export interface ApiFile {
	readonly old_file: { readonly name: string; readonly contents: string };
	readonly new_file: { readonly name: string; readonly contents: string };
	readonly change_kind: string;
}

export interface ApiMe {
	readonly user: {
		readonly login: string;
		readonly name: string | null;
		readonly email: string | null;
		readonly avatarUrl: string;
	};
}

// --- Fetching ---------------------------------------------------------------

async function request(path: string): Promise<Response> {
	const res = await fetch(`/api/v1${path}`, {
		credentials: "same-origin",
		headers: { accept: "application/json" },
	});
	if (res.status === 401) throw new Unauthorized();
	if (!res.ok) throw new Error(`GET /api/v1${path}: ${res.status}`);
	return res;
}

/** GETs an /api/v1 path as JSON. Throws Unauthorized without a session. */
export const json = async <T>(path: string): Promise<T> =>
	(await (await request(path)).json()) as T;
const text = async (path: string): Promise<string> =>
	(await request(path)).text();

/** Every run on this server, archived included, newest first. */
export async function fetchRuns(): Promise<ApiRun[]> {
	const listed: ApiRun[] = [];
	for (let more = true; more; ) {
		const page = await json<{ data: ApiRun[]; meta: { has_more: boolean } }>(
			`/runs?include_archived=true&page[limit]=100&page[offset]=${listed.length}`,
		);
		listed.push(...page.data);
		more = page.meta.has_more && page.data.length > 0;
	}
	return listed;
}

/** A run's graph as written; an empty graph when the run has no source. */
export async function fetchGraph(runId: string): Promise<DotGraph> {
	const source = await text(`/runs/${runId}/graph/source`).catch((error) => {
		if (error instanceof Unauthorized) throw error;
		return "digraph {}";
	});
	return parseDot(source);
}

async function stageOutput(runId: string, stageId: string): Promise<string[]> {
	try {
		const out = await json<{ bytes_base64: string }>(
			`/runs/${runId}/stages/${encodeURIComponent(stageId)}/logs/output`,
		);
		const bytes = Uint8Array.from(atob(out.bytes_base64), (c) =>
			c.charCodeAt(0),
		);
		return new TextDecoder()
			.decode(bytes)
			.split("\n")
			.filter((line) => line.trim() !== "");
	} catch (error) {
		if (error instanceof Unauthorized) throw error;
		return [];
	}
}

/** The output lines of each agent and command stage, by stage id. */
export async function fetchStageOutputs(
	runId: string,
	stages: readonly ApiStage[],
): Promise<ReadonlyMap<string, string[]>> {
	const outputs = new Map<string, string[]>();
	await Promise.all(
		stages
			.filter(
				(stage) => stage.handler === "command" || stage.handler === "agent",
			)
			.map(async (stage) => {
				outputs.set(stage.id, await stageOutput(runId, stage.id));
			}),
	);
	return outputs;
}

// --- DOT: the workflow graph as written -------------------------------------

interface DotAttrs {
	label?: string;
	shape?: string;
	script?: string;
	goal?: string;
	[key: string]: string | undefined;
}

interface DotNode {
	readonly id: string;
	readonly attrs: DotAttrs;
}

export interface DotGraph {
	readonly nodes: Map<string, DotNode>;
	readonly edges: readonly (readonly [string, string])[];
	readonly goal?: string | undefined;
}

function tokenize(source: string): string[] {
	const tokens: string[] = [];
	let i = 0;
	while (i < source.length) {
		const c = source[i] as string;
		if (/\s/.test(c)) i++;
		else if (source.startsWith("//", i) || c === "#")
			i =
				source.indexOf("\n", i) === -1
					? source.length
					: source.indexOf("\n", i);
		else if (source.startsWith("/*", i)) i = source.indexOf("*/", i + 2) + 2;
		else if (source.startsWith("->", i)) {
			tokens.push("->");
			i += 2;
		} else if ("{}[]=,;".includes(c)) {
			tokens.push(c);
			i++;
		} else if (c === '"') {
			let value = "";
			i++;
			while (i < source.length && source[i] !== '"') {
				if (source[i] === "\\" && i + 1 < source.length) {
					value += source[i + 1];
					i += 2;
				} else value += source[i++];
			}
			i++;
			tokens.push(`"${value}`); // a leading quote marks a string token
		} else {
			let word = "";
			while (i < source.length && /[^\s{}[\]=,;"]/.test(source[i] as string)) {
				if (source.startsWith("->", i)) break;
				word += source[i++];
			}
			tokens.push(word);
		}
	}
	return tokens;
}

const unquote = (token: string) =>
	token.startsWith('"') ? token.slice(1) : token;

function parseDot(source: string): DotGraph {
	const tokens = tokenize(source);
	const nodes = new Map<string, DotNode>();
	const edges: (readonly [string, string])[] = [];
	let goal: string | undefined;
	let i = tokens.indexOf("{") + 1;
	const attrs = (): DotAttrs => {
		const out: DotAttrs = {};
		if (tokens[i] !== "[") return out;
		i++;
		while (i < tokens.length && tokens[i] !== "]") {
			const key = unquote(tokens[i] as string);
			if (tokens[i + 1] === "=") {
				out[key] = unquote(tokens[i + 2] as string);
				i += 3;
			} else i++;
			if (tokens[i] === "," || tokens[i] === ";") i++;
		}
		i++;
		return out;
	};
	const touch = (id: string) => {
		if (!nodes.has(id)) nodes.set(id, { id, attrs: {} });
	};
	while (i < tokens.length) {
		const token = tokens[i] as string;
		if (token === "}" || token === "{" || token === ";") {
			i++;
		} else if (token === "graph" || token === "node" || token === "edge") {
			i++;
			const a = attrs();
			if (token === "graph" && a.goal) goal = a.goal;
		} else if (token === "subgraph") {
			i += tokens[i + 1] === "{" ? 1 : 2;
		} else if (tokens[i + 1] === "=") {
			if (unquote(token) === "goal") goal = unquote(tokens[i + 2] as string);
			i += 3;
		} else {
			const chain = [unquote(token)];
			i++;
			while (tokens[i] === "->") {
				chain.push(unquote(tokens[i + 1] as string));
				i += 2;
			}
			const a = attrs();
			for (const id of chain) touch(id);
			if (chain.length === 1) {
				const node = nodes.get(chain[0] as string) as DotNode;
				nodes.set(node.id, { id: node.id, attrs: { ...node.attrs, ...a } });
			}
			for (let k = 0; k + 1 < chain.length; k++)
				edges.push([chain[k] as string, chain[k + 1] as string]);
		}
	}
	return { nodes, edges, goal };
}

const isTerminal = (node: DotNode) =>
	node.attrs.shape === "Mdiamond" ||
	node.attrs.shape === "Msquare" ||
	node.id === "start" ||
	node.id === "exit";

function stepKind(node: DotNode | undefined, handler?: string): StepKind {
	const shape = node?.attrs.shape;
	if (handler === "human" || shape === "hexagon") return "gate";
	if (
		handler === "command" ||
		handler === "conditional" ||
		shape === "parallelogram" ||
		shape === "diamond" ||
		node?.attrs.script !== undefined
	)
		return "check";
	return "agent";
}

/** Work nodes in the order a run reaches them: breadth-first from start. */
function orderedNodes(graph: DotGraph): DotNode[] {
	const start =
		[...graph.nodes.values()].find((n) => n.attrs.shape === "Mdiamond") ??
		graph.nodes.get("start");
	const seen = new Set<string>();
	const queue = start ? [start.id] : [];
	const order: string[] = [];
	while (queue.length > 0) {
		const id = queue.shift() as string;
		if (seen.has(id)) continue;
		seen.add(id);
		order.push(id);
		for (const [from, to] of graph.edges) if (from === id) queue.push(to);
	}
	for (const id of graph.nodes.keys()) if (!seen.has(id)) order.push(id);
	return order
		.map((id) => graph.nodes.get(id) as DotNode)
		.filter((node) => !isTerminal(node));
}

function graphEdges(
	graph: DotGraph,
	order: readonly DotNode[],
): RunGraphEdge[] {
	const rank = new Map(order.map((node, index) => [node.id, index]));
	return graph.edges.flatMap(([from, to]) => {
		const a = rank.get(from);
		const b = rank.get(to);
		if (a === undefined || b === undefined) return [];
		return [b <= a ? { from, to, kind: "loop" as const } : { from, to }];
	});
}

// --- Formatting -------------------------------------------------------------

function duration(ms: number | null | undefined): string {
	if (!ms || ms < 0) return "0s";
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return s % 60 === 0 ? `${m}m` : `${m}m ${s % 60}s`;
	const h = Math.floor(m / 60);
	return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
}

function ago(iso: string | null | undefined): string {
	if (!iso) return "—";
	const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
	if (s < 60) return `${Math.round(s)}s ago`;
	if (s < 3600) return `${Math.round(s / 60)}m ago`;
	if (s < 86400) return `${Math.round(s / 3600)}h ago`;
	return `${Math.round(s / 86400)}d ago`;
}

function elapsed(fromIso: string | null, toIso: string | null): string {
	if (!fromIso || !toIso) return "+0m";
	const m = Math.max(
		0,
		Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60000),
	);
	return m < 60
		? `+${m}m`
		: `+${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

function initials(name: string): string {
	const parts = name.split(/[\s._-]+/).filter(Boolean);
	return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

function titleCase(slug: string): string {
	return slug
		.split(/[-_]+/)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}

// --- Mapping to the lithos records ------------------------------------------

const activeKinds = new Set([
	"submitted",
	"pending",
	"runnable",
	"starting",
	"running",
	"paused",
	"removing",
]);

/** Run status kinds that ended without succeeding. */
const unsuccessfulKinds = new Set(["failed", "dead"]);

const terminalKinds = new Set(["succeeded", "failed", "dead"]);

function runKind(slug: string): RunKind {
	if (/bug|fix/.test(slug)) return "bug";
	if (/review/.test(slug)) return "review";
	if (/maint|migrat|chore|upkeep/.test(slug)) return "chore";
	return "launch";
}

function workflowIcon(slug: string): WorkflowIcon {
	if (/bug|fix/.test(slug)) return "bug";
	if (/review/.test(slug)) return "glasses";
	if (/migrat|data/.test(slug)) return "database";
	if (/maint|upkeep/.test(slug)) return "wrench";
	if (/visual|screenshot/.test(slug)) return "camera";
	return "rocket";
}

function stepStatus(stage: ApiStage | undefined, runKind: string): StepStatus {
	if (!stage) return "pending";
	switch (stage.status) {
		case "succeeded":
		case "partially_succeeded":
		case "skipped":
			return "passed";
		case "failed":
		case "cancelled":
			return "failed";
		case "running":
		case "retrying":
			// A stage still open when its run ended is where the run stopped.
			if (unsuccessfulKinds.has(runKind)) return "failed";
			return stage.handler === "human" ? "blocked" : "running";
		default:
			return "pending";
	}
}

/** The question a blocked run waits on, with the answers it accepts. */
export interface OpenQuestion {
	readonly id: string;
	readonly text: string;
	/** the API's question_type: yes_no, confirmation, multiple_choice, multi_select, or freeform */
	readonly type: string;
	/** options for selection questions, without Fabro's "[A] " hotkey prefix */
	readonly options: readonly { readonly key: string; readonly label: string }[];
	/** a text answer is accepted beside the options */
	readonly allowFreeform: boolean;
}

function openQuestion(
	question: NonNullable<ApiRun["current_question"]>,
): OpenQuestion {
	return {
		id: question.id,
		text: question.text,
		type: question.question_type,
		options: (question.options ?? []).map((option) => ({
			key: option.key,
			label: option.label.replace(/^\[[^\]]+\]\s*/, ""),
		})),
		allowFreeform:
			question.allow_freeform === true || question.question_type === "freeform",
	};
}

export function toViewer(me: ApiMe): Viewer {
	const name = me.user.name || me.user.login;
	return {
		login: me.user.login,
		name,
		initials: initials(name),
		...(me.user.avatarUrl ? { avatar: me.user.avatarUrl } : {}),
		email: me.user.email ?? "",
	};
}

/** A run from its /runs summary. */
export function toRun(run: ApiRun, viewer: Viewer): Run {
	const kind = run.lifecycle.status.kind;
	const login = run.created_by?.login;
	const startedBy: RunPerson =
		!login || login === viewer.login
			? viewer
			: { name: login, initials: initials(login) };
	const pr = run.pull_request;
	const output: RunOutput =
		pr?.number !== undefined
			? {
					type: "pr",
					number: pr.number,
					state: pr.merged || pr.state === "merged" ? "merged" : "open",
				}
			: { type: "branch", name: `fabro/run/${run.id}` };
	const live = activeKinds.has(kind);
	const started = run.timestamps.started_at ?? run.timestamps.created_at;
	const wall = live
		? Date.now() - Date.parse(started)
		: (run.timing?.wall_time_ms ?? 0);
	const blocked = kind === "blocked" || run.current_question !== null;
	const status: SidebarRunStatus | undefined = run.lifecycle.archived
		? undefined
		: blocked
			? "blocked"
			: live
				? "active"
				: "older";
	return {
		id: run.id,
		name: run.title || run.goal,
		kind: runKind(run.workflow.slug),
		output,
		...(status ? { status } : {}),
		archived: run.lifecycle.archived,
		goal: run.goal,
		lifecycle: kind,
		phase: unsuccessfulKinds.has(kind)
			? "failed"
			: kind === "succeeded"
				? "complete"
				: blocked
					? "blocked"
					: "running",
		...(run.lifecycle.status.reason
			? { reason: run.lifecycle.status.reason }
			: {}),
		question: run.current_question ? openQuestion(run.current_question) : null,
		canRetry: terminalKinds.has(kind),
		canCancel: !terminalKinds.has(kind),
		summary: {
			project: run.repository?.name ?? "—",
			workflow: run.workflow.slug,
			size: run.size ?? "S",
			duration: duration(wall),
			lastEvent: ago(run.timestamps.last_event_at ?? run.timestamps.created_at),
			startedBy,
		},
		workflowTitle:
			run.workflow.name ??
			run.workflow.graph_name ??
			titleCase(run.workflow.slug),
		changedFiles: run.diff?.files_changed ?? 0,
		api: run,
	};
}

/** A step's name: its node's label in the graph, or its id title-cased. */
export function stepName(graph: DotGraph, nodeId: string): string {
	return graph.nodes.get(nodeId)?.attrs.label ?? titleCase(nodeId);
}

/** Why a failed run stopped, when no failed step says so. */
function stoppedLine(run: Run): string {
	return run.lifecycle === "dead"
		? "Run stopped responding"
		: `Run ended: ${(run.reason ?? "failed").replaceAll("_", " ")}`;
}

/** A run's files, as the changes view reads them. */
export function toDiffFiles(files: readonly ApiFile[]): DiffFile[] {
	return files.map((file) => ({
		name: file.new_file.name || file.old_file.name,
		oldContents: file.change_kind === "added" ? null : file.old_file.contents,
		newContents: file.change_kind === "deleted" ? null : file.new_file.contents,
	}));
}

/** A run's steps, graph, and timeline, from its stages, their output, and its graph. */
export function toRunDetail(
	run: Run,
	graph: DotGraph,
	stages: readonly ApiStage[],
	outputs: ReadonlyMap<string, string[]>,
): RunDetail {
	const { api } = run;
	const kind = run.lifecycle;
	const lastVisit = new Map<string, ApiStage>();
	for (const stage of stages) {
		const prior = lastVisit.get(stage.node_id);
		if (!prior || stage.visit >= prior.visit)
			lastVisit.set(stage.node_id, stage);
	}
	const order = orderedNodes(graph);
	const steps: RunStep[] = order.flatMap((node) => {
		const stage = lastVisit.get(node.id);
		const status = stepStatus(stage, kind);
		// A finished run skipped the branches it never reached.
		if (!stage && kind === "succeeded") return [];
		let detail = stage ? outputs.get(stage.id)?.slice(-6) : undefined;
		const question = status === "blocked" ? api.current_question : null;
		if (question) {
			detail = [
				question.text,
				(question.options ?? []).map((o) => o.label).join("  "),
			];
		}
		if (status === "failed" && detail && detail.length > 1) {
			// The error line leads, so the failure reads first.
			detail = [detail[detail.length - 1] as string, ...detail.slice(0, -1)];
		}
		return [
			{
				id: node.id,
				name: node.attrs.label ?? titleCase(node.id),
				kind: stepKind(node, stage?.handler),
				status,
				...(stage && status !== "pending"
					? { duration: duration(stage.wall_time_ms) }
					: {}),
				...(detail && detail.length > 0 ? { detail } : {}),
			},
		];
	});
	// A run that failed or died outside any stage, such as while publishing,
	// gets a step that says so.
	if (unsuccessfulKinds.has(kind) && !steps.some((s) => s.status === "failed"))
		steps.push({
			id: "run-stopped",
			name: stoppedLine(run),
			kind: "check",
			status: "failed",
		});
	const edges = graphEdges(graph, order);
	const branch = `fabro/run/${run.id}`;
	const outputsList: RunOutputArtifact[] =
		run.output.type === "pr"
			? [
					{
						kind: "pr",
						number: run.output.number,
						repo: api.repository?.name ?? "",
						title: api.title,
						state: run.output.state,
						branch,
					},
				]
			: run.changedFiles > 0
				? [{ kind: "branch", name: branch }]
				: [];
	const started = api.timestamps.started_at ?? api.timestamps.created_at;
	const timeline: RunTimelineEvent[] = stages
		.filter((stage) => stage.handler !== "start" && stage.handler !== "exit")
		.map((stage) => {
			const status = stepStatus(stage, kind);
			return {
				id: stage.id,
				kind:
					status === "failed"
						? "major"
						: status === "blocked"
							? "minor"
							: "event",
				title: stepName(graph, stage.node_id),
				description:
					status === "failed"
						? "This step failed and the run stopped."
						: status === "blocked"
							? "Waiting on a person to answer."
							: `${stage.handler === "human" ? "Answered" : "Finished"} in ${duration(stage.wall_time_ms)}.`,
				at: elapsed(started, stage.started_at),
			};
		});
	if (kind === "succeeded")
		timeline.push({
			id: "done",
			kind: "value",
			title: "Run succeeded",
			description: `${steps.length} steps passed${run.changedFiles ? `, ${run.changedFiles} files changed` : ""}.`,
			at: elapsed(started, api.timestamps.completed_at),
		});
	return {
		...run.summary,
		steps,
		...(edges.length > 0 ? { graph: { edges } } : {}),
		diffFiles: [],
		outputs: outputsList,
		timeline,
	};
}

/** The workflows this server has run, most-run first, from their runs' summaries. */
export function toWorkflows(runs: readonly Run[]): FabroWorkflow[] {
	const bySlug = new Map<string, Run[]>();
	for (const run of runs) {
		const list = bySlug.get(run.summary.workflow) ?? [];
		list.push(run);
		bySlug.set(run.summary.workflow, list);
	}
	const catalog = [...bySlug.entries()].sort(
		(a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
	);
	const createdAt = (run: Run) => run.api.timestamps.created_at;
	const wallMs = (run: Run) => run.api.timing?.wall_time_ms ?? 0;
	return catalog.map(([slug, items]) => {
		const newest = [...items].sort((a, b) =>
			createdAt(b).localeCompare(createdAt(a)),
		);
		const latest = newest[0] as Run;
		const repos = [
			...new Set(items.map((run) => run.api.repository?.name).filter(Boolean)),
		] as string[];
		const finished = newest.filter(
			(run) => run.phase === "complete" || run.phase === "failed",
		);
		const passed = finished.filter((run) => run.lifecycle === "succeeded");
		const walls = finished.map(wallMs).sort((a, b) => a - b);
		const median = walls.length ? walls[Math.floor(walls.length / 2)] : 0;
		const week = Date.now() - 7 * 86400_000;
		return {
			id: slug,
			title: latest.workflowTitle,
			icon: workflowIcon(slug),
			goal: latest.goal,
			repos,
			path: `.fabro/workflows/${slug}/workflow.toml`,
			latestRunId: latest.id,
			runs: items.length,
			runs7d: items.filter((run) => Date.parse(createdAt(run)) >= week).length,
			medianDuration: duration(median),
			passRate: finished.length
				? `${Math.round((100 * passed.length) / finished.length)}%`
				: "—",
			lastRun: ago(createdAt(latest)),
			history: [...finished].reverse().map((run) => {
				const ok = run.lifecycle === "succeeded";
				const wall = duration(wallMs(run));
				return {
					id: run.id,
					ok,
					value: Math.max(1, wallMs(run)),
					label: `${run.api.title}: ${ok ? "passed" : "failed"} in ${wall}`,
					title: run.name,
					when: ago(createdAt(run)),
					detail: wall,
					href: `#/runs/${run.id}`,
				};
			}),
		};
	});
}

/** A workflow's description, inputs, and graph, from its newest run's settings and graph. */
export function toWorkflowDefinition(
	workflow: FabroWorkflow,
	settings: ApiSettings,
	graph: DotGraph,
): WorkflowDefinition {
	const order = orderedNodes(graph);
	const edges = graphEdges(graph, order);
	return {
		description: settings.workflow.description ?? graph.goal ?? workflow.goal,
		inputs: Object.entries(settings.run.inputs ?? {}).map(([name, value]) => ({
			name,
			value: String(value),
		})),
		blueprint: {
			project: workflow.repos[0] ?? "—",
			workflow: workflow.id,
			size: "S",
			duration: "0s",
			lastEvent: "—",
			startedBy: { name: "", initials: "" },
			steps: order.map((node) => ({
				id: node.id,
				name: node.attrs.label ?? titleCase(node.id),
				kind: stepKind(node),
				status: "pending",
			})),
			...(edges.length > 0 ? { graph: { edges } } : {}),
			diffFiles: [],
			outputs: [],
		},
	};
}

/** The runs waiting on an answer, and the failed runs. */
export function toNotifications(runs: readonly Run[]): Notification[] {
	return runs.flatMap((run): Notification[] => {
		if (run.archived) return [];
		if (run.question)
			return [
				{
					id: `q-${run.id}`,
					kind: "question",
					title: run.name,
					detail: run.question.text,
					href: `#/runs/${run.id}`,
				},
			];
		if (run.phase === "failed" && run.reason !== "cancelled")
			return [
				{
					id: `f-${run.id}`,
					kind: "failed",
					title: run.name,
					detail: stoppedLine(run),
					href: `#/runs/${run.id}`,
				},
			];
		return [];
	});
}
