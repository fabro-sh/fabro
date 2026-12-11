"use client";

import type * as React from "react";

import { parseAgo } from "./format.ts";
import { SegmentedMeter } from "./progress.tsx";
import { Initiator, RunOutputChip } from "./run-meta.tsx";
import type {
	RunHeader,
	RunPhase,
	RunProgress,
	RunSummary,
} from "./run-model.ts";
import { progressLabel, runProgress } from "./run-model.ts";
import { SortableColumnHeader } from "./sortable-column-header.tsx";
import { focusRing, folioLabel, mono } from "./styles.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { cn } from "./utils.ts";

/**
 * The run list's row grammar, shared by every page that lists runs: a Runs
 * index, and a workflow page's Runs tab. One anatomy, one phase model, one
 * set of columns: a phase dot, the run name, then mono facts in fixed columns
 * that drop at breakpoints, closing with the PR chip and the initiator. A
 * caller composes the ledger around these atoms (ItemList, a header row,
 * phase bands) and decides which columns to spend. Rows link to #/runs/:id.
 */

// --- Phase model: the list's live status, richer than a run's phase -------

export type RunListPhase = RunPhase | "merged";

/** A run's phase for the list: its phase, splitting complete into merged. */
export function runListPhase(run: RunHeader, phase: RunPhase): RunListPhase {
	if (phase === "complete") {
		return run.output.type === "pr" && run.output.state === "merged"
			? "merged"
			: "complete";
	}
	return phase;
}

export const runListPhases: Record<
	RunListPhase,
	{
		readonly label: string;
		readonly className: string;
		/** the row's status dot */
		readonly dot: string;
	}
> = {
	running: { label: "Running", className: "text-brand-ink", dot: "bg-brand" },
	blocked: {
		label: "Blocked",
		className: "text-attention",
		dot: "bg-attention",
	},
	failed: {
		label: "Failed",
		className: "text-destructive",
		dot: "bg-destructive",
	},
	complete: {
		label: "Complete",
		className: "text-pr-open",
		dot: "bg-pr-open",
	},
	merged: { label: "Merged", className: "text-pr-merged", dot: "bg-pr-merged" },
};

/** Phases in the order a grouped list shows them. */
export const runListPhaseOrder: readonly RunListPhase[] = [
	"running",
	"blocked",
	"failed",
	"complete",
	"merged",
];

/** Total minutes from a "1h 06m" / "38m" duration label, for sort and display. */
function durationMinutes(label: string): number {
	let minutes = 0;
	const hours = label.match(/(\d+)\s*h/i);
	const mins = label.match(/(\d+)\s*m/i);
	if (hours) minutes += Number(hours[1]) * 60;
	if (mins) minutes += Number(mins[1]);
	return minutes;
}

/** The repo name without its owner prefix: "acme/web" → "web". */
export function repoName(project: string): string {
	const slash = project.lastIndexOf("/");
	return slash === -1 ? project : project.slice(slash + 1);
}

const sizeRank: Record<string, number> = { XS: 0, S: 1, M: 2, L: 3, XL: 4 };

// --- A resolved row: the run, its summary, and what the list derives ------

export interface RunListRowData {
	readonly run: RunHeader;
	readonly summary: RunSummary;
	readonly phase: RunListPhase;
	/** the workflow's display title, e.g. "Feature Delivery" */
	readonly workflow: string;
	/** minutes since the last event; an unknown time sorts oldest */
	readonly recency: number;
	readonly durationMin: number;
	/** plan progress; undefined for a run without a plan */
	readonly progress: RunProgress | undefined;
}

/** Resolve a run once for the list: its phase, sort keys, and progress. */
export function buildRunListRow({
	run,
	summary,
	phase,
	workflow,
}: BuildRunListRowOptions): RunListRowData {
	return {
		run,
		summary,
		phase: runListPhase(run, phase),
		workflow,
		recency: parseAgo(summary.lastEvent) ?? Number.MAX_SAFE_INTEGER,
		durationMin: durationMinutes(summary.duration),
		progress: runProgress(summary),
	};
}

export type RunListSortKey =
	| "name"
	| "repo"
	| "workflow"
	| "size"
	| "duration"
	| "progress"
	| "recency";
export type RunListSortDir = "asc" | "desc";

export interface RunListColumn {
	readonly key: RunListSortKey;
	readonly label: string;
	/** column width class; hidden columns drop at breakpoints */
	readonly className: string;
	readonly align?: "start" | "center" | "end";
}

export const runListColumns: readonly RunListColumn[] = [
	{ key: "name", label: "Run", className: "flex-1 min-w-0" },
	{ key: "repo", label: "Repo", className: "w-40 max-lg:hidden" },
	{ key: "workflow", label: "Workflow", className: "w-36 max-xl:hidden" },
	{
		key: "size",
		label: "Size",
		className: "w-12 max-md:hidden",
		align: "center",
	},
	{
		key: "duration",
		label: "Dur",
		className: "w-16 max-md:hidden",
		align: "end",
	},
	{
		key: "progress",
		label: "Progress",
		className: "w-20 max-md:hidden",
		align: "end",
	},
];

/** Recency asc = most recent first (fewest minutes ago). */
export function compareRunListRows(
	a: RunListRowData,
	b: RunListRowData,
	sortKey: RunListSortKey,
	sortDir: RunListSortDir,
): number {
	let d = 0;
	switch (sortKey) {
		case "name":
			d = a.run.name.localeCompare(b.run.name);
			break;
		case "repo":
			d = repoName(a.summary.project).localeCompare(repoName(b.summary.project));
			break;
		case "workflow":
			d = a.workflow.localeCompare(b.workflow);
			break;
		case "size":
			d = (sizeRank[a.summary.size] ?? 0) - (sizeRank[b.summary.size] ?? 0);
			break;
		case "duration":
			d = a.durationMin - b.durationMin;
			break;
		case "progress": {
			// Runs without a percent yet (unplanned, or still planning) sort last
			// in either direction.
			const pa = a.progress && !a.progress.planning ? a.progress : undefined;
			const pb = b.progress && !b.progress.planning ? b.progress : undefined;
			if (!pa || !pb) {
				if (!pa && !pb) break;
				return pa ? -1 : 1;
			}
			d = pa.percent - pb.percent;
			break;
		}
		case "recency":
			d = a.recency - b.recency;
			break;
	}
	if (d === 0) d = a.recency - b.recency; // stable tiebreak: most recent first
	return sortDir === "asc" ? d : -d;
}

// --- The row --------------------------------------------------------------

export function RunListRow({
	row,
	current = false,
	showWorkflow = true,
	showProgress = true,
}: RunListRowProps): React.ReactNode {
	const { run, summary, durationMin, phase } = row;
	return (
		<li>
			<a
				href={`#/runs/${run.id}`}
				aria-current={current ? "page" : undefined}
				className={cn(
					focusRing,
					"flex h-10 items-center gap-3 px-3 text-2sm transition-colors duration-150",
					current ? "bg-brand-subtle/25" : "hover:bg-accent",
				)}
			>
				{/* The phase dot: the row's status at a glance in either mode. */}
				<span
					aria-hidden
					className={cn(
						"size-2 shrink-0 rounded-full",
						runListPhases[phase].dot,
					)}
				/>
				<span
					className={cn(
						"min-w-0 flex-1 truncate",
						current ? "text-brand-ink" : "text-foreground",
					)}
				>
					{run.name}
				</span>
				<span
					className={cn(
						mono,
						"w-40 shrink-0 truncate text-muted-foreground max-lg:hidden",
					)}
				>
					{repoName(summary.project)}
				</span>
				{showWorkflow && (
					<span
						className={cn(
							mono,
							"w-36 shrink-0 truncate text-muted-foreground max-xl:hidden",
						)}
					>
						{row.workflow}
					</span>
				)}
				<span className="w-12 shrink-0 text-center font-mono text-[10px] text-muted-foreground tabular-nums max-md:hidden">
					{summary.size}
				</span>
				<span className="w-16 shrink-0 text-right font-mono text-[11px] text-muted-foreground tabular-nums max-md:hidden">
					{durationMin}m
				</span>
				{showProgress && <RunProgressCell progress={row.progress} />}
				{/* PRs only: a branch is the run's working state, not its output. */}
				<span className="flex w-16 shrink-0 items-center justify-end">
					{run.output.type === "pr" && <RunOutputChip run={run} />}
				</span>
				<Initiator person={summary.startedBy} className="max-sm:hidden" />
			</a>
		</li>
	);
}

/**
 * The Progress cell: a segmented ink meter, one segment per milestone. The
 * percent lives in the tooltip and the meter's value text, not in the row.
 * Unplanned runs show a dash; a run still writing its plan shows the bare
 * track. The phase dot carries running/blocked/failed, so the meter stays
 * neutral ink and carries only extent.
 */
export function RunProgressCell({
	progress,
}: RunProgressCellProps): React.ReactNode {
	if (!progress) {
		return (
			<span className="flex w-20 shrink-0 items-center justify-end max-md:hidden">
				<span
					aria-hidden
					className={cn(mono, "text-right text-muted-foreground")}
				>
					—
				</span>
				<span className="sr-only">No plan</span>
			</span>
		);
	}
	const label = progress.planning
		? progressLabel(progress)
		: `${progress.percent}% · ${progressLabel(progress)}`;
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="flex w-20 shrink-0 items-center justify-end max-md:hidden">
					<SegmentedMeter
						segments={progress.segments}
						className="w-16"
						label="Progress"
						valueText={label}
					/>
				</span>
			</TooltipTrigger>
			<TooltipContent side="top">{label}</TooltipContent>
		</Tooltip>
	);
}

// --- Column header row: click-to-sort -------------------------------------

/**
 * The folio labels over the ledger, on the Page ground. An 8px spacer stands
 * in for the phase dot so Run lines up with the run names; unlabeled spacers
 * stand over the PR chip and the initiator avatar.
 */
export function RunListHeader({
	columns = runListColumns,
	sortKey,
	sortDir,
	onSort,
}: RunListHeaderProps): React.ReactNode {
	return (
		<div className="flex items-center gap-3 px-3">
			<span className="w-2 shrink-0" aria-hidden />
			{columns.map((col) => (
				<SortableColumnHeader
					key={col.key}
					as="div"
					column={col.key}
					label={col.label}
					className={col.className}
					align={col.align ?? "start"}
					active={sortKey === col.key}
					direction={sortDir}
					onSort={onSort}
				/>
			))}
			<span className="w-16 shrink-0" aria-hidden />
			<span className="size-6 shrink-0 max-sm:hidden" aria-hidden />
		</div>
	);
}

/**
 * A phase's band inside the ledger: a channel cut into the Sheet, its label on
 * the Run rail so it reads as a heading over the names beneath it.
 */
export function RunPhaseBand({
	phase,
	count,
}: RunPhaseBandProps): React.ReactNode {
	return (
		<li
			className="flex h-8 items-center gap-3 bg-background px-3"
			aria-label={`${runListPhases[phase].label} runs`}
		>
			<span className="w-2 shrink-0" aria-hidden />
			<h2 className={cn(folioLabel, "flex items-center gap-1.5")}>
				<span className={runListPhases[phase].className}>
					{runListPhases[phase].label}
				</span>
				<span className="text-muted-foreground tabular-nums">· {count}</span>
			</h2>
		</li>
	);
}

export interface BuildRunListRowOptions {
	readonly run: RunHeader;
	readonly summary: RunSummary;
	/**
	 * the run's phase: runPhase(detail) for a run with its steps, or one read
	 * from the run's own status
	 */
	readonly phase: RunPhase;
	/** the workflow's display title */
	readonly workflow: string;
}
export interface RunListRowProps {
	readonly row: RunListRowData;
	/** the run open beside the list, washed in the selection tone */
	readonly current?: boolean;
	/** false where every row runs the same workflow, so the column says nothing */
	readonly showWorkflow?: boolean;
	/** false drops the Progress column; drop it from the header's columns too */
	readonly showProgress?: boolean;
}
export interface RunProgressCellProps {
	readonly progress: RunProgress | undefined;
}
export interface RunListHeaderProps {
	readonly columns?: readonly RunListColumn[];
	readonly sortKey: RunListSortKey;
	readonly sortDir: RunListSortDir;
	readonly onSort: (key: RunListSortKey) => void;
}
export interface RunPhaseBandProps {
	readonly phase: RunListPhase;
	readonly count: number;
}
