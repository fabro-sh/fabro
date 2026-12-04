"use client";

import type * as React from "react";

import { PrChip } from "./pr-chip.tsx";
import { runKindIcon } from "./run-meta.tsx";
import type { RunHeader } from "./run-model.ts";
import { SidebarGroup, SidebarItem } from "./sidebar.tsx";

/** Where a run sits in the rail: in flight, waiting on a person, or done. */
export type SidebarRunStatus = "active" | "blocked" | "older";

/** A run as the rail lists it. */
export interface SidebarRun extends RunHeader {
	readonly status: SidebarRunStatus;
}

const runGroups: readonly {
	readonly label: string;
	readonly status: SidebarRunStatus;
	readonly limit: number;
	readonly showMore: boolean;
	readonly defaultOpen: boolean;
}[] = [
	{
		label: "Active",
		status: "active",
		limit: 3,
		showMore: false,
		defaultOpen: true,
	},
	{
		label: "Blocked",
		status: "blocked",
		limit: 3,
		showMore: true,
		defaultOpen: true,
	},
	{
		label: "Older",
		status: "older",
		limit: 3,
		showMore: true,
		defaultOpen: false,
	},
];

/** One run in the rail: its kind glyph, its name, and its pull request. Opens #/runs/:id. */
export function SidebarRunRow({
	run,
	current,
}: SidebarRunRowProps): React.ReactNode {
	return (
		<SidebarItem
			label={run.name}
			icon={runKindIcon[run.kind]}
			current={current}
			onSelect={() => {
				window.location.hash = `/runs/${run.id}`;
			}}
			trailing={
				run.output.type === "pr" ? (
					<PrChip
						number={run.output.number}
						state={run.output.state}
						size="icon"
					/>
				) : null
			}
		/>
	);
}

/**
 * The rail's runs by status, for SidebarContent: Active and Blocked open,
 * Older closed, three runs each. A group with no runs and no extra rows does
 * not render.
 * `extra` adds rows after a group's runs, such as conversations in flight
 * under Active. `onMore` makes a group's "More · N" row do something, such as
 * opening the Runs index.
 */
export function SidebarRunGroups({
	runs,
	activeRunId,
	extra,
	onMore,
}: SidebarRunGroupsProps): React.ReactNode {
	return runGroups.map(({ label, status, limit, showMore, defaultOpen }) => {
		const groupRuns = runs.filter((run) => run.status === status);
		if (groupRuns.length === 0 && !extra?.[status]) return null;
		const shown = groupRuns.slice(0, limit);
		const hidden = groupRuns.length - shown.length;
		return (
			<SidebarGroup
				key={status}
				label={label}
				name={`${label} runs`}
				count={groupRuns.length}
				// Counts surface only on collapsed groups, and never on Older.
				showCount={status !== "older"}
				defaultOpen={defaultOpen}
				{...(showMore
					? {
							more: {
								count: hidden,
								...(onMore === undefined
									? {}
									: { onSelect: () => onMore(status) }),
							},
						}
					: {})}
			>
				{shown.map((run) => (
					<SidebarRunRow
						key={run.id}
						run={run}
						current={run.id === activeRunId}
					/>
				))}
				{extra?.[status]}
			</SidebarGroup>
		);
	});
}

export interface SidebarRunRowProps {
	readonly run: RunHeader;
	readonly current: boolean;
}
export interface SidebarRunGroupsProps {
	/** the rail's runs, in the order each group lists them */
	readonly runs: readonly SidebarRun[];
	/** the run open in the page, marked current */
	readonly activeRunId: string | null;
	/** rows after a group's runs */
	readonly extra?: Partial<Record<SidebarRunStatus, React.ReactNode>>;
	readonly onMore?: (status: SidebarRunStatus) => void;
}
