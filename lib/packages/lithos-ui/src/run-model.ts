/**
 * The run record every run surface draws from: the Runs index and the run
 * page and its tabs. Each app owns where runs come from and hands the UI
 * these shapes.
 */

/** A person as run surfaces show them: a name, initials, and an optional photo. */
export interface RunPerson {
	readonly name: string;
	readonly initials: string;
	readonly avatar?: string;
}

export type RunKind = "launch" | "bug" | "review" | "chore";

export type RunOutput =
	| { readonly type: "branch"; readonly name: string }
	| {
			readonly type: "pr";
			readonly state: "open" | "merged";
			readonly number: number;
	  };

/** What names a run everywhere it appears: its id, name, kind, and output. */
export interface RunHeader {
	readonly id: string;
	readonly name: string;
	readonly kind: RunKind;
	readonly output: RunOutput;
}

export type StepStatus =
	| "passed"
	| "running"
	| "blocked"
	| "pending"
	| "failed";
export type StepKind = "agent" | "check" | "gate";
export type RunSize = "XS" | "S" | "M" | "L" | "XL";

export interface AgentTaskItem {
	readonly text: string;
	/** rendered as a file chip after the text */
	readonly file?: string;
}

export interface AgentTaskGroup {
	readonly id: string;
	/** header label for tool groups; empty for message entries */
	readonly label: string;
	/** search/edit/test are tool groups; user/agent are chat messages */
	readonly kind: "search" | "edit" | "test" | "user" | "agent";
	readonly items: readonly AgentTaskItem[];
}

export interface RunStep {
	readonly id: string;
	readonly name: string;
	readonly kind: StepKind;
	readonly status: StepStatus;
	/** e.g. "4m 12s"; absent while pending */
	readonly duration?: string;
	/** last output lines, mono; shown when the plate expands */
	readonly detail?: readonly string[];
	/** live agent activity for a running step; streams into the expanded plate */
	readonly activity?: readonly AgentTaskGroup[];
	/** model + effort executing an agent step, e.g. "kimi-k3[high]" */
	readonly model?: string;
	/**
	 * Why a check failed, when the platform can tell. `infra` means the runner,
	 * sandbox, or network failed rather than the code under test — the kind of
	 * failure to report rather than for the reader to debug.
	 */
	readonly cause?: "infra" | "code";
}

export interface RunGraphEdge {
	readonly from: string;
	readonly to: string;
	/** a conditional return path — a check sending work back for rework */
	readonly kind?: "loop";
}

export type RunTaskStatus = "done" | "active" | "pending";

/** One planned unit of work; the agent checks it off as it goes. */
export interface RunTask {
	readonly id: string;
	readonly text: string;
	readonly status: RunTaskStatus;
	/** the step this task was, or is being, worked in */
	readonly step?: string;
}

/**
 * A milestone groups tasks toward one outcome. It is the plan's lens, not the
 * trail's: a milestone can span several steps, and a step can advance several
 * milestones.
 */
export interface RunMilestone {
	readonly id: string;
	readonly name: string;
	readonly tasks: readonly RunTask[];
	/** step ids this milestone spans, in trail order */
	readonly steps: readonly string[];
}

/**
 * The plan the agent wrote for this run in its first agent step. Progress is
 * derived from it (`runProgress`), never stored. No milestones yet means the
 * agent is still writing it.
 */
export interface RunPlan {
	readonly milestones: readonly RunMilestone[];
	/** elapsed from run start when the plan was written, e.g. "+1m"; absent while planning */
	readonly writtenAt?: string;
	/** elapsed from run start when the agent last revised it */
	readonly revisedAt?: string;
}

/**
 * What a run list shows of a run: the facts its summary carries, readable
 * without loading its steps.
 */
export interface RunSummary {
	readonly project: string;
	readonly workflow: string;
	readonly size: RunSize;
	readonly duration: string;
	/** relative time of the run's most recent event, e.g. "2m ago" */
	readonly lastEvent: string;
	readonly startedBy: RunPerson;
	/** the agent's plan: milestones and tasks spanning the whole run */
	readonly plan?: RunPlan;
}

export interface RunDetail extends RunSummary {
	readonly steps: readonly RunStep[];
	/**
	 * The workflow's real shape: fan-out, fan-in, and retry cycles. Node set is
	 * every step id an edge names; label, kind, and status come from that step.
	 * Omitted means a linear chain, derived from step order.
	 */
	readonly graph?: { readonly edges: readonly RunGraphEdge[] };
	/** the run's changed files as full before/after contents */
	readonly diffFiles: readonly DiffFile[];
	readonly outputs: readonly RunOutputArtifact[];
	/** The id of the environment the run's sandbox runs in. */
	readonly environment?: string;
	/** distilled by the agent: what went wrong and what it cost */
	readonly issues?: readonly RunIssue[];
	/** the run start-to-finish as marked moments */
	readonly timeline?: readonly RunTimelineEvent[];
}

export interface RunIssue {
	readonly id: string;
	readonly title: string;
	readonly severity: "major" | "minor";
	/** one paragraph */
	readonly description: string;
	/** a single line */
	readonly impact: string;
}

/** red / yellow / grey / green: major issue, minor issue, meaningful event, value provided */
export type RunTimelineKind = "major" | "minor" | "event" | "value";

export interface RunTimelineEvent {
	readonly id: string;
	readonly kind: RunTimelineKind;
	readonly title: string;
	/** one sentence */
	readonly description: string;
	/** elapsed from run start, e.g. "+18m" */
	readonly at: string;
}

/**
 * An artifact a run produced. A branch that backs a PR rides on the PR record
 * (`branch`) and is never listed as its own output row; a standalone `branch`
 * output exists only while no PR has been opened from it. Documents carry
 * their full contents so they can be previewed in place.
 */
export type RunOutputArtifact =
	| {
			readonly kind: "pr";
			readonly number: number;
			readonly repo: string;
			readonly title: string;
			readonly state: "open" | "merged";
			readonly branch?: string;
	  }
	| { readonly kind: "branch"; readonly name: string }
	| {
			readonly kind: "media";
			readonly name: string;
			readonly format: "image" | "video";
			readonly size: string;
			/** served from public/, e.g. /artifacts/… */
			readonly src: string;
			/** video length, e.g. "0:06" */
			readonly duration?: string;
	  }
	| {
			readonly kind: "document";
			readonly name: string;
			readonly format: "markdown" | "html";
			readonly size: string;
			readonly contents: string;
	  }
	| { readonly kind: "file"; readonly name: string; readonly size: string };

/**
 * One changed file, carried as complete before/after contents (UI-first: the
 * mock holds real code so the diff view renders, highlights, and expands like
 * production). null on a side means the file does not exist on that side.
 */
export interface DiffFile {
	readonly name: string;
	readonly oldContents: string | null;
	readonly newContents: string | null;
}

// --- Derived state -------------------------------------------------------

export type RunPhase = "running" | "blocked" | "failed" | "complete";

/** The run's overall phase, derived from its steps. */
export function runPhase(detail: RunDetail): RunPhase {
	if (detail.steps.some((s) => s.status === "blocked")) return "blocked";
	if (detail.steps.some((s) => s.status === "failed")) return "failed";
	if (
		detail.steps.some((s) => s.status === "running" || s.status === "pending")
	)
		return "running";
	return "complete";
}

export interface RunProgressSegment {
	readonly id: string;
	readonly name: string;
	readonly done: number;
	readonly total: number;
}

/** Whole-run progress read from the plan: tasks done over tasks planned. */
export interface RunProgress {
	readonly done: number;
	readonly total: number;
	/** 0–100, rounded */
	readonly percent: number;
	/** one per milestone, in plan order */
	readonly segments: readonly RunProgressSegment[];
	/** the first milestone with unfinished tasks; absent once every task is done */
	readonly current?: { readonly index: number; readonly name: string };
	/** the plan exists but has no milestones yet */
	readonly planning: boolean;
}

/** Progress from the run's plan, or undefined for a run that has no plan. */
export function runProgress(run: RunSummary): RunProgress | undefined {
	const plan = run.plan;
	if (!plan) return undefined;
	const segments = plan.milestones.map((m) => ({
		id: m.id,
		name: m.name,
		done: m.tasks.filter((t) => t.status === "done").length,
		total: m.tasks.length,
	}));
	const done = segments.reduce((sum, m) => sum + m.done, 0);
	const total = segments.reduce((sum, m) => sum + m.total, 0);
	const currentIndex = segments.findIndex((m) => m.done < m.total);
	const currentName = segments[currentIndex]?.name;
	return {
		done,
		total,
		percent: total > 0 ? Math.round((done / total) * 100) : 0,
		segments,
		...(currentName === undefined
			? {}
			: { current: { index: currentIndex, name: currentName } }),
		planning: plan.milestones.length === 0,
	};
}

/** One line naming where the run is in its plan, for tooltips and screen readers. */
export function progressLabel(progress: RunProgress): string {
	if (progress.planning) return "Planning · the agent is writing the plan";
	const milestones = progress.segments.length;
	const tasks = `${progress.done} of ${progress.total} tasks done`;
	if (!progress.current) return `All ${milestones} milestones done · ${tasks}`;
	return `Milestone ${progress.current.index + 1} of ${milestones} · ${progress.current.name} · ${tasks}`;
}
