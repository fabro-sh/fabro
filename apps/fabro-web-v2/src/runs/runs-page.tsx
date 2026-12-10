import { Action } from "@lithos/ui/action";
import { CheckToggle } from "@lithos/ui/check-toggle";
import { DocumentTitle } from "@lithos/ui/document-title";
import { FilterMenu, SelectFilterMenu } from "@lithos/ui/filter-menu";
import { ItemList } from "@lithos/ui/item-list";
import type {
	RunListRowData,
	RunListSortDir,
	RunListSortKey,
} from "@lithos/ui/run-list";
import {
	buildRunListRow,
	compareRunListRows,
	RunListHeader,
	RunListRow,
	RunPhaseBand,
	repoName,
	runListPhaseOrder,
	runListPhases,
} from "@lithos/ui/run-list";
import { SearchField } from "@lithos/ui/search-field";
import { band, mono, titleType } from "@lithos/ui/styles";
import { cn } from "@lithos/ui/utils";
import {
	Circle,
	Clock,
	FolderGit2,
	ListFilter,
	Search,
	Workflow as WorkflowIcon,
	X,
} from "lucide-react";
import type { ReactNode } from "react";
import { Fragment, useMemo, useState } from "react";
import type { Run } from "#data/live.ts";
import { live } from "#data/live.ts";

/* --------------------------------------------------------------------------
 * The Runs index (#/runs).
 *
 * The searchable record of every run. One hairline ledger of full rows on
 * Sheet white, grouped by phase by default, under a control band (search,
 * filters, group toggle).
 * -------------------------------------------------------------------------- */

/** The page gutter: full width — a register earns the whole sheet. */
const gutter = "w-full px-6 md:px-10";

// --- Time window: last event within the window ----------------------------

type TimeWindow = "any" | "1h" | "24h" | "7d" | "30d";

const timeWindows: readonly {
	readonly value: TimeWindow;
	readonly label: string;
	readonly minutes: number;
}[] = [
	{ value: "any", label: "Any time", minutes: Infinity },
	{ value: "1h", label: "Last hour", minutes: 60 },
	{ value: "24h", label: "Last 24 hours", minutes: 1440 },
	{ value: "7d", label: "Last 7 days", minutes: 7 * 1440 },
	{ value: "30d", label: "Last 30 days", minutes: 30 * 1440 },
];

/** A run resolved once for the list, with its workflow's title. */
export function buildRow(run: Run): RunListRowData {
	return buildRunListRow({
		run,
		summary: run.detail,
		phase: run.phase,
		workflow:
			live().workflows.find((w) => w.id === run.detail.workflow)?.title ??
			run.detail.workflow,
	});
}

function uniqueSorted(values: readonly string[]): readonly string[] {
	return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

/** A single-select time window, in the filter menus' dress. */
function TimeMenu({ value, onChange }: TimeMenuProps): ReactNode {
	return (
		<SelectFilterMenu
			label="Time"
			heading="Last event"
			icon={Clock}
			options={timeWindows}
			value={value}
			defaultValue="any"
			onChange={onChange}
		/>
	);
}

// --- The page -------------------------------------------------------------

export function RunsPage(): ReactNode {
	const { runs } = live();
	const archivedCount = runs.filter((run) => run.archived).length;
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<ReadonlySet<string>>(
		new Set(),
	);
	const [repoFilter, setRepoFilter] = useState<ReadonlySet<string>>(new Set());
	const [whoFilter, setWhoFilter] = useState<ReadonlySet<string>>(new Set());
	const [includeArchived, setIncludeArchived] = useState(false);
	const [timeWindow, setTimeWindow] = useState<TimeWindow>("any");
	const [grouped, setGrouped] = useState(true);
	const [sortKey, setSortKey] = useState<RunListSortKey>("recency");
	const [sortDir, setSortDir] = useState<RunListSortDir>("asc"); // asc recency = most recent first

	const rows = useMemo<readonly RunListRowData[]>(
		() => runs.filter((run) => includeArchived || !run.archived).map(buildRow),
		[runs, includeArchived],
	);

	// Filter option lists, each with its live count over the current rows.
	const repoOptions = useMemo(
		() =>
			uniqueSorted(rows.map((r) => r.summary.project)).map((value) => ({
				value,
				label: repoName(value),
				count: rows.filter((r) => r.summary.project === value).length,
			})),
		[rows],
	);

	const authorOptions = useMemo(
		() =>
			uniqueSorted(rows.map((r) => r.summary.startedBy.name)).map((value) => ({
				value,
				label: value,
				count: rows.filter((r) => r.summary.startedBy.name === value).length,
			})),
		[rows],
	);

	const statusOptions = runListPhaseOrder.map((value) => ({
		value,
		label: runListPhases[value].label,
		dot: runListPhases[value].dot,
		count: rows.filter((r) => r.phase === value).length,
	}));

	// Apply search + filters.
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		const within =
			timeWindows.find((w) => w.value === timeWindow)?.minutes ?? Infinity;
		return rows.filter(({ run, summary, phase, recency, workflow }) => {
			if (recency > within) return false;
			if (statusFilter.size && !statusFilter.has(phase)) return false;
			if (repoFilter.size && !repoFilter.has(summary.project)) return false;
			if (whoFilter.size && !whoFilter.has(summary.startedBy.name))
				return false;
			if (!q) return true;
			const branch = run.output.type === "branch" ? run.output.name : "";
			const pr = run.output.type === "pr" ? `#${run.output.number}` : "";
			const hay =
				`${run.name} ${summary.project} ${workflow} ${branch} ${pr}`.toLowerCase();
			return hay.includes(q);
		});
	}, [rows, query, statusFilter, repoFilter, whoFilter, timeWindow]);

	const sorted = useMemo(
		() =>
			[...filtered].sort((a, b) => compareRunListRows(a, b, sortKey, sortDir)),
		[filtered, sortKey, sortDir],
	);

	const onSort = (key: RunListSortKey) => {
		if (key === sortKey) {
			setSortDir((d) => (d === "asc" ? "desc" : "asc"));
		} else {
			setSortKey(key);
			setSortDir("asc");
		}
	};

	const total = rows.length;
	const shown = sorted.length;
	const anyFilter =
		query.trim() !== "" ||
		statusFilter.size > 0 ||
		repoFilter.size > 0 ||
		whoFilter.size > 0 ||
		timeWindow !== "any";

	const clearAll = () => {
		setQuery("");
		setStatusFilter(new Set());
		setRepoFilter(new Set());
		setWhoFilter(new Set());
		setTimeWindow("any");
	};

	// Phase sections for the grouped ledger; empty phases drop out.
	const sections = useMemo(
		() =>
			runListPhaseOrder
				.map((phase) => ({
					phase,
					rows: sorted.filter((r) => r.phase === phase),
				}))
				.filter((s) => s.rows.length > 0),
		[sorted],
	);

	return (
		<div>
			<DocumentTitle parts={["Runs"]} />
			{/* The letterhead plate: two 48px bands on Sheet white, closed by
          full-width rules registered to the sidebar's logo row and its
          picker row. */}
			<div className="bg-card">
				{/* Band 1: title left; when filtered, the match count and Clear right */}
				<header className={cn(band, "flex items-center")}>
					<div className={cn(gutter, "flex min-w-0 items-center gap-3")}>
						<h1 className={cn(titleType, "min-w-0 truncate")}>Runs</h1>
						<span
							className={cn(
								mono,
								"ml-auto flex shrink-0 items-center gap-3 text-muted-foreground",
							)}
						>
							{anyFilter && (
								<Action
									type="button"
									onClick={clearAll}
									className="flex items-center gap-1 uppercase transition-colors duration-150 hover:text-foreground"
								>
									<X aria-hidden className="size-3.5" />
									Clear
								</Action>
							)}
							{anyFilter && (
								<span>
									{shown} <span className="text-muted-foreground/70">of</span>{" "}
									{total} runs
								</span>
							)}
						</span>
					</div>
				</header>

				{/* Band 2: the control line — search, filter menus, the archive
            toggle; the group toggle at the right rail. */}
				<div className={band}>
					<div
						className={cn(
							gutter,
							"flex h-full items-center gap-2 overflow-x-auto",
						)}
					>
						<SearchField
							value={query}
							onChange={setQuery}
							label="Search runs"
							placeholder="Search runs, repos, branches, PRs"
							className="h-8 w-64 min-w-40 shrink"
						/>

						<FilterMenu
							label="Status"
							icon={Circle}
							options={statusOptions}
							selected={statusFilter}
							onChange={setStatusFilter}
						/>
						<FilterMenu
							label="Repo"
							icon={FolderGit2}
							options={repoOptions}
							selected={repoFilter}
							onChange={setRepoFilter}
						/>
						<FilterMenu
							label="Author"
							icon={WorkflowIcon}
							options={authorOptions}
							selected={whoFilter}
							onChange={setWhoFilter}
						/>
						<TimeMenu value={timeWindow} onChange={setTimeWindow} />

						{archivedCount > 0 && (
							<CheckToggle
								checked={includeArchived}
								onChange={setIncludeArchived}
								className="ml-1"
							>
								Show archived
							</CheckToggle>
						)}

						<Action
							type="button"
							aria-pressed={grouped}
							onClick={() => setGrouped((g) => !g)}
							className={cn(
								mono,
								"ml-auto flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 uppercase transition-colors duration-150",
								grouped
									? "border-brand-subtle bg-brand-subtle/25 text-brand-ink"
									: "border-input bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
							)}
						>
							<ListFilter aria-hidden className="size-3.5" />
							Group
						</Action>
					</div>
				</div>
			</div>

			<div className={cn(gutter, "py-8")}>
				<RunListHeader sortKey={sortKey} sortDir={sortDir} onSort={onSort} />

				{/* The ledger. */}
				{shown === 0 ? (
					<div className="mt-2 flex items-center gap-2 border-y border-border bg-card px-4 py-6">
						<Search
							aria-hidden
							className="size-3.5 shrink-0 text-muted-foreground"
						/>
						<span className="text-2sm text-muted-foreground">
							No runs match.{" "}
							{anyFilter && (
								<Action
									type="button"
									onClick={clearAll}
									className="text-brand-ink underline underline-offset-2 hover:text-brand"
								>
									Clear filters
								</Action>
							)}
						</span>
					</div>
				) : grouped ? (
					/* One continuous ledger under one set of column headers. Each
             phase opens with a band on the Page ground — a channel cut into
             the Sheet — whose label sits on the Run rail. */
					<ItemList className="mt-1">
						{sections.map(({ phase, rows: sectionRows }) => (
							<Fragment key={phase}>
								<RunPhaseBand phase={phase} count={sectionRows.length} />
								{sectionRows.map((row) => (
									<RunListRow key={row.run.id} row={row} />
								))}
							</Fragment>
						))}
					</ItemList>
				) : (
					<ItemList className="mt-1">
						{sorted.map((row) => (
							<RunListRow key={row.run.id} row={row} />
						))}
					</ItemList>
				)}
			</div>
		</div>
	);
}

interface TimeMenuProps {
	readonly value: TimeWindow;
	readonly onChange: (value: TimeWindow) => void;
}
