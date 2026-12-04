import { GitBranch, GitMerge, GitPullRequestArrow } from "lucide-react";
import type * as React from "react";

import { focusRing, mono } from "./styles.ts";
import { cn } from "./utils.ts";

const stateTone = {
	open: "text-pr-open",
	merged: "text-pr-merged",
} as const;

/**
 * A pull request: its icon and number in its state's hue, open or merged, or
 * muted when the state does not matter. `size` picks the setting: "icon" is
 * the icon alone, for a rail row's trailing mark; "inline" adds the number,
 * for ledger rows; "boxed" frames it at 28px, for a page header, and can
 * count `extra` pull requests. With `href` the chip is a link. Screen readers
 * hear the state and number.
 */
export function PrChip({
	number,
	state,
	size = "inline",
	extra = 0,
	href,
	label,
}: PrChipProps): React.ReactNode {
	const Icon = state === "merged" ? GitMerge : GitPullRequestArrow;
	const spoken = `${state ? `${state} ` : ""}pull request ${number}${extra > 0 ? `, plus ${extra} more` : ""}`;
	const className = cn(
		"flex shrink-0 items-center",
		state ? stateTone[state] : "text-muted-foreground",
		size === "inline" && "gap-1.5",
		size === "boxed" &&
			"h-7 gap-1.5 rounded-xs border border-border bg-card px-2.5",
	);
	const body = (
		<>
			<Icon
				aria-hidden
				className={size === "boxed" ? "size-4" : "size-3.5 shrink-0"}
			/>
			{size !== "icon" && (
				<span
					aria-hidden
					className={
						size === "boxed"
							? "font-mono text-xs tracking-[0.02em] tabular-nums"
							: mono
					}
				>
					#{number}
				</span>
			)}
			{size === "boxed" && extra > 0 && (
				<span
					aria-hidden
					className="font-mono text-xs tracking-[0.02em] text-muted-foreground tabular-nums"
				>
					+{extra}
				</span>
			)}
			{href === undefined && <span className="sr-only">{spoken}</span>}
		</>
	);
	if (href === undefined) return <span className={className}>{body}</span>;
	return (
		<a
			href={href}
			aria-label={label ?? spoken}
			className={cn(
				className,
				focusRing,
				"relative rounded-xs transition-colors duration-150 hover:text-foreground",
			)}
		>
			{body}
		</a>
	);
}

/**
 * A branch a run wrote to instead of a pull request: the branch icon and its
 * name in muted mono, sized like PrChip's "inline" or "boxed".
 */
export function BranchChip({
	name,
	size = "inline",
}: BranchChipProps): React.ReactNode {
	if (size === "boxed") {
		return (
			<span className="flex h-7 max-w-36 shrink-0 items-center gap-1.5 rounded-xs border border-border bg-card px-2.5 text-muted-foreground md:max-w-none">
				<GitBranch aria-hidden className="size-4 shrink-0" />
				<span className="min-w-0 truncate font-mono text-xs tracking-[0.02em]">
					{name}
				</span>
			</span>
		);
	}
	return (
		<span className="flex min-w-0 shrink-0 items-center gap-1.5 text-muted-foreground">
			<GitBranch aria-hidden className="size-3.5 shrink-0" />
			<span className={cn(mono, "max-w-32 truncate max-sm:sr-only")}>
				{name}
			</span>
		</span>
	);
}

interface PrChipProps {
	readonly number: number;
	/** Colors the chip; leave it out for a muted reference. */
	readonly state?: "open" | "merged";
	readonly size?: "icon" | "inline" | "boxed";
	/** More pull requests from the same work, shown as +N on a boxed chip. */
	readonly extra?: number;
	readonly href?: string;
	/** The link's accessible name, when it says more than the pull request, such as the run it opens. */
	readonly label?: string;
}
interface BranchChipProps {
	readonly name: string;
	readonly size?: "inline" | "boxed";
}
