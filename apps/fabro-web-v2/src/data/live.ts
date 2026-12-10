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
	RunTimelineEvent,
	StepKind,
	StepStatus,
} from "@lithos/ui/run-model";
import type { SidebarRunStatus } from "@lithos/ui/sidebar-runs";
import type { WorkflowIcon } from "@lithos/ui/workflow-model";

// The app's data, read once from this Fabro server's /api/v1 before the app
// renders (main.tsx), and mapped into the run records lithos-ui's run
// components draw (@lithos/ui/run-model). Every action reloads the page, so
// the pages read this snapshot and never refetch.

export interface LiveData {
	/** this Fabro server, as the rail's scope */
	readonly server: { readonly name: string; readonly version: string };
	readonly viewer: RunPerson & { readonly email: string };
	readonly runs: readonly Run[];
	readonly workflows: readonly FabroWorkflow[];
	readonly notifications: readonly Notification[];
}

/** A run on this server, in lithos-ui's run record plus what Fabro's actions need. */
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
	readonly detail: RunDetail;
}

/** A workflow, read from the runs this server has recorded of it. */
export interface FabroWorkflow {
	/** the workflow's slug, such as "feature-delivery" */
	readonly id: string;
	readonly title: string;
	readonly icon: WorkflowIcon;
	readonly description: string;
	readonly repos: readonly string[];
	readonly path: string;
	/** inputs with the value most runs used */
	readonly inputs: readonly { readonly name: string; readonly value: string }[];
	/** the graph as written, for RunGraph: every step pending */
	readonly blueprint: RunDetail;
	readonly runs: number;
	readonly runs7d: number;
	readonly medianDuration: string;
	readonly passRate: string;
	readonly lastRun: string;
	/** finished runs, oldest first */
	readonly history: readonly HistoryStripItem[];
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

let data: LiveData | undefined;

/** The loaded data; main.tsx loads it before any page module evaluates. */
export function live(): LiveData {
	if (!data) throw new Error("live data read before loadLiveData()");
	return data;
}

// --- API shapes (the parts of fabro-api.yaml this app reads) ---------------

interface ApiRun {
	readonly id: string;
	readonly title: string;
	readonly goal: string;
	readonly workflow: {
		readonly slug: string;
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

interface ApiStage {
	readonly id: string;
	readonly node_id: string;
	readonly handler: string;
	readonly status: string;
	readonly visit: number;
	readonly started_at: string | null;
	readonly wall_time_ms: number | null;
}

interface ApiSettings {
	readonly workflow: {
		readonly name: string | null;
		readonly description: string | null;
	};
	readonly run: { readonly inputs: Record<string, unknown> };
}

interface ApiFile {
	readonly old_file: { readonly name: string; readonly contents: string };
	readonly new_file: { readonly name: string; readonly contents: string };
	readonly change_kind: string;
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

const json = async <T>(path: string): Promise<T> =>
	(await (await request(path)).json()) as T;
const text = async (path: string): Promise<string> =>
	(await request(path)).text();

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

interface DotGraph {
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

const isFinished = (run: ApiRun) =>
	!activeKinds.has(run.lifecycle.status.kind) &&
	run.lifecycle.status.kind !== "blocked" &&
	!run.current_question;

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

interface Loaded {
	readonly run: ApiRun;
	readonly settings: ApiSettings;
	readonly graph: DotGraph;
	readonly stages: readonly ApiStage[];
	readonly outputs: ReadonlyMap<string, string[]>;
	readonly files: readonly ApiFile[];
}

async function loadRun(run: ApiRun): Promise<Loaded> {
	const [settings, source, stages, files] = await Promise.all([
		json<ApiSettings>(`/runs/${run.id}/settings`),
		text(`/runs/${run.id}/graph/source`).catch((error) => {
			if (error instanceof Unauthorized) throw error;
			return "digraph {}";
		}),
		json<{ data: ApiStage[] }>(`/runs/${run.id}/stages`).then((r) => r.data),
		// Always read the files: the run summary's diff stats stay at zero until
		// the run finishes, while /files already lists checkpointed changes.
		// /files reads the run's sandbox, which can be gone for older runs.
		json<{ data: ApiFile[] }>(`/runs/${run.id}/files`)
			.then((r) => r.data)
			.catch((error) => {
				if (error instanceof Unauthorized) throw error;
				return [];
			}),
	]);
	const outputs = new Map<string, string[]>();
	await Promise.all(
		stages
			.filter(
				(stage) => stage.handler === "command" || stage.handler === "agent",
			)
			.map(async (stage) => {
				outputs.set(stage.id, await stageOutput(run.id, stage.id));
			}),
	);
	return { run, settings, graph: parseDot(source), stages, outputs, files };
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

const terminalKinds = new Set(["succeeded", "failed", "dead"]);

function toRun(loaded: Loaded, person: (login?: string) => RunPerson): Run {
	const { run, graph, stages, outputs, files } = loaded;
	const kind = run.lifecycle.status.kind;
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
		const question = status === "blocked" ? run.current_question : null;
		if (question) {
			detail = [
				question.text,
				(question.options ?? []).map((o) => o.label).join("  "),
			];
		}
		if (status === "failed" && detail && detail.length > 1) {
			// The error line leads, so Home's docket shows why it stopped.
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
	// lithos-ui reads a run's phase off its steps, so a run that failed or died
	// outside any stage, such as while publishing, gets a step that says so.
	if (unsuccessfulKinds.has(kind) && !steps.some((s) => s.status === "failed"))
		steps.push({
			id: "run-stopped",
			name:
				kind === "dead"
					? "Run stopped responding"
					: `Run ended: ${(run.lifecycle.status.reason ?? "failed").replaceAll("_", " ")}`,
			kind: "check",
			status: "failed",
		});
	const edges = graphEdges(graph, order);
	const diffFiles: DiffFile[] = files.map((file) => ({
		name: file.new_file.name || file.old_file.name,
		oldContents: file.change_kind === "added" ? null : file.old_file.contents,
		newContents: file.change_kind === "deleted" ? null : file.new_file.contents,
	}));
	const branch = `fabro/run/${run.id}`;
	const pr = run.pull_request;
	const output: RunOutput =
		pr?.number !== undefined
			? {
					type: "pr",
					number: pr.number,
					state: pr.merged || pr.state === "merged" ? "merged" : "open",
				}
			: { type: "branch", name: branch };
	const outputsList: RunOutputArtifact[] =
		pr?.number !== undefined
			? [
					{
						kind: "pr",
						number: pr.number,
						repo: run.repository?.name ?? "",
						title: run.title,
						state: output.type === "pr" ? output.state : "open",
						branch,
					},
				]
			: diffFiles.length > 0
				? [{ kind: "branch", name: branch }]
				: [];
	const started = run.timestamps.started_at ?? run.timestamps.created_at;
	const timeline: RunTimelineEvent[] = stages
		.filter((stage) => stage.handler !== "start" && stage.handler !== "exit")
		.map((stage) => {
			const status = stepStatus(stage, kind);
			const node = graph.nodes.get(stage.node_id);
			return {
				id: stage.id,
				kind:
					status === "failed"
						? "major"
						: status === "blocked"
							? "minor"
							: "event",
				title: node?.attrs.label ?? titleCase(stage.node_id),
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
			description: `${steps.length} steps passed${diffFiles.length ? `, ${diffFiles.length} files changed` : ""}.`,
			at: elapsed(started, run.timestamps.completed_at),
		});
	const live = activeKinds.has(kind);
	const wall = live
		? Date.now() - Date.parse(started)
		: (run.timing?.wall_time_ms ?? 0);
	const status: SidebarRunStatus | undefined = run.lifecycle.archived
		? undefined
		: kind === "blocked" || run.current_question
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
		phase:
			kind === "blocked" || run.current_question
				? "blocked"
				: unsuccessfulKinds.has(kind)
					? "failed"
					: kind === "succeeded"
						? "complete"
						: "running",
		...(run.lifecycle.status.reason
			? { reason: run.lifecycle.status.reason }
			: {}),
		question: run.current_question ? openQuestion(run.current_question) : null,
		canRetry: terminalKinds.has(kind),
		canCancel: !terminalKinds.has(kind),
		detail: {
			project: run.repository?.name ?? "—",
			workflow: run.workflow.slug,
			size: run.size ?? "S",
			duration: duration(wall),
			lastEvent: ago(run.timestamps.last_event_at ?? run.timestamps.created_at),
			startedBy: person(run.created_by?.login),
			steps,
			...(edges.length > 0 ? { graph: { edges } } : {}),
			diffFiles,
			outputs: outputsList,
			timeline,
		},
	};
}

function toWorkflows(loaded: readonly Loaded[]): FabroWorkflow[] {
	const bySlug = new Map<string, Loaded[]>();
	for (const item of loaded) {
		const list = bySlug.get(item.run.workflow.slug) ?? [];
		list.push(item);
		bySlug.set(item.run.workflow.slug, list);
	}
	const catalog = [...bySlug.entries()].sort(
		(a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
	);
	return catalog.map(([slug, items]) => {
		const newest = [...items].sort((a, b) =>
			b.run.timestamps.created_at.localeCompare(a.run.timestamps.created_at),
		);
		const latest = newest[0] as Loaded;
		const repos = [
			...new Set(items.map((i) => i.run.repository?.name).filter(Boolean)),
		] as string[];
		const order = orderedNodes(latest.graph);
		const edges = graphEdges(latest.graph, order);
		const blueprint: RunDetail = {
			project: repos[0] ?? "—",
			workflow: slug,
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
		};
		// Runs record resolved inputs, overrides included, so the value shown
		// is the one most runs used.
		const values = new Map<string, Map<string, number>>();
		for (const item of items)
			for (const [name, value] of Object.entries(
				item.settings.run.inputs ?? {},
			)) {
				const counts = values.get(name) ?? new Map<string, number>();
				counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
				values.set(name, counts);
			}
		const inputs = [...values.entries()].map(([name, counts]) => ({
			name,
			value: [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "",
		}));
		const finished = newest.filter((i) => isFinished(i.run));
		const passed = finished.filter(
			(i) => i.run.lifecycle.status.kind === "succeeded",
		);
		const walls = finished
			.map((i) => i.run.timing?.wall_time_ms ?? 0)
			.sort((a, b) => a - b);
		const median = walls.length ? walls[Math.floor(walls.length / 2)] : 0;
		const week = Date.now() - 7 * 86400_000;
		return {
			id: slug,
			title:
				latest.settings.workflow.name ??
				latest.run.workflow.graph_name ??
				titleCase(slug),
			icon: workflowIcon(slug),
			description:
				latest.settings.workflow.description ??
				latest.graph.goal ??
				latest.run.goal,
			repos,
			path: `.fabro/workflows/${slug}/workflow.toml`,
			inputs,
			blueprint,
			runs: items.length,
			runs7d: items.filter(
				(i) => Date.parse(i.run.timestamps.created_at) >= week,
			).length,
			medianDuration: duration(median),
			passRate: finished.length
				? `${Math.round((100 * passed.length) / finished.length)}%`
				: "—",
			lastRun: ago(latest.run.timestamps.created_at),
			history: [...finished].reverse().map((i) => {
				const ok = i.run.lifecycle.status.kind === "succeeded";
				const wall = duration(i.run.timing?.wall_time_ms);
				return {
					id: i.run.id,
					ok,
					value: Math.max(1, i.run.timing?.wall_time_ms ?? 0),
					label: `${i.run.title}: ${ok ? "passed" : "failed"} in ${wall}`,
					title: i.run.title || i.run.goal,
					when: ago(i.run.timestamps.created_at),
					detail: wall,
					href: `#/runs/${i.run.id}`,
				};
			}),
		};
	});
}

/** Reads everything the app shows. Throws Unauthorized without a session. */
export async function loadLiveData(): Promise<LiveData> {
	const me = await json<{
		user: {
			login: string;
			name: string | null;
			email: string | null;
			avatarUrl: string;
		};
	}>("/auth/me");
	const info = await json<{ version: string }>("/system/info");
	const listed: ApiRun[] = [];
	for (let more = true; more; ) {
		const page = await json<{ data: ApiRun[]; meta: { has_more: boolean } }>(
			`/runs?include_archived=true&page[limit]=100&page[offset]=${listed.length}`,
		);
		listed.push(...page.data);
		more = page.meta.has_more && page.data.length > 0;
	}
	const viewerName = me.user.name || me.user.login;
	const self: RunPerson = {
		name: viewerName,
		initials: initials(viewerName),
		...(me.user.avatarUrl ? { avatar: me.user.avatarUrl } : {}),
	};
	const person = (login?: string): RunPerson =>
		!login || login === me.user.login
			? self
			: { name: login, initials: initials(login) };
	const loaded = await Promise.all(listed.map(loadRun));
	const runs = loaded.map((item) => toRun(item, person));
	const notifications = runs.flatMap((run): Notification[] => {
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
		const failed = run.detail.steps.find((s) => s.status === "failed");
		if (
			failed &&
			unsuccessfulKinds.has(run.lifecycle) &&
			run.reason !== "cancelled"
		)
			return [
				{
					id: `f-${run.id}`,
					kind: "failed",
					title: run.name,
					detail:
						failed.id === "run-stopped" ? failed.name : `${failed.name} failed`,
					href: `#/runs/${run.id}`,
				},
			];
		return [];
	});
	data = {
		server: { name: `Fabro ${info.version}`, version: info.version },
		viewer: { ...self, email: me.user.email ?? "" },
		runs,
		workflows: toWorkflows(loaded),
		notifications,
	};
	return data;
}
