"use client";

import {
	Bot,
	Bug,
	Circle,
	CircleCheck,
	CircleX,
	Glasses,
	Hand,
	Play,
	Rocket,
	Terminal,
	Wrench,
} from "lucide-react";
import type * as React from "react";

import { PersonAvatar } from "./person-avatar.tsx";
import { BranchChip, PrChip } from "./pr-chip.tsx";
import type {
	RunHeader,
	RunKind,
	RunPerson,
	StepKind,
	StepStatus,
} from "./run-model.ts";
import { cn } from "./utils.ts";

/** The run's kind glyph, shared by every surface that draws a run row. */
export const runKindIcon: Record<RunKind, typeof Rocket> = {
	launch: Rocket,
	bug: Bug,
	review: Glasses,
	chore: Wrench,
};

/** A step's kind glyph: an agent, a check, or a human gate. */
export const stepKindIcon: Record<StepKind, typeof Bot> = {
	agent: Bot,
	check: Terminal,
	gate: Hand,
};

/** Named step phases: distinct shapes so color is never the only signal. */
export const stepStatusStamp: Record<
	StepStatus,
	{
		readonly label: string;
		readonly icon: React.ComponentType<{ readonly className?: string }>;
		readonly className: string;
	}
> = {
	passed: { label: "Passed", icon: CircleCheck, className: "text-pr-open" },
	running: { label: "Running", icon: Play, className: "text-brand-ink" },
	blocked: { label: "Blocked", icon: Hand, className: "text-attention" },
	pending: {
		label: "Pending",
		icon: Circle,
		className: "text-muted-foreground",
	},
	failed: { label: "Failed", icon: CircleX, className: "text-destructive" },
};

/** The run's initiating user as a 24px circle — people are round, artifacts are machined. */
export function Initiator({
	person,
	className,
}: InitiatorProps): React.ReactNode {
	return (
		<span title={person.name} className={cn("shrink-0", className)}>
			<PersonAvatar person={person} />
			<span className="sr-only">Started by {person.name}</span>
		</span>
	);
}

/**
 * The run's output: its pull request in its state hue, or the branch it wrote
 * to. "inline" is the ledger row's chip; "boxed" is the run page's header
 * chip, which also counts the run's other pull requests.
 */
export function RunOutputChip({
	run,
	size = "inline",
	extraPrs = 0,
}: RunOutputChipProps): React.ReactNode {
	const { output } = run;
	if (output.type === "branch")
		return <BranchChip name={output.name} size={size} />;
	return (
		<PrChip
			number={output.number}
			state={output.state}
			size={size}
			extra={extraPrs}
		/>
	);
}

export interface InitiatorProps {
	readonly person: RunPerson;
	readonly className?: string;
}
export interface RunOutputChipProps {
	readonly run: Pick<RunHeader, "output">;
	readonly size?: "inline" | "boxed";
	/** The run's other pull requests, counted on a boxed chip. */
	readonly extraPrs?: number;
}
