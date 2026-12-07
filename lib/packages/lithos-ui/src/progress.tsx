"use client";
import type * as React from "react";

import { cn } from "./utils.ts";

export interface ProgressProps {
	readonly value: number;
	readonly max?: number;
	readonly className?: string;
	/** Omit for decorative progress paired with a visible status label. */
	readonly label?: string;
	readonly valueText?: string;
	readonly animated?: boolean;
}

interface BoundedProgressOptions {
	readonly value: number;
	readonly max: number;
}

function bounded({ value, max }: BoundedProgressOptions) {
	const validMax = Number.isFinite(max) && max > 0;
	const limit = validMax ? max : 1;
	const current =
		validMax && Number.isFinite(value)
			? Math.min(Math.max(value, 0), limit)
			: 0;
	return { limit, current, fraction: current / limit };
}

export function ProgressRing({
	value,
	max = 1,
	className,
	label,
	valueText,
	animated = true,
}: ProgressRingProps): React.ReactNode {
	const { limit, current, fraction } = bounded({ value, max });
	const circumference = 34.56;
	return (
		<svg
			viewBox="0 0 14 14"
			className={cn("-rotate-90", className)}
			aria-hidden={label ? undefined : true}
			role="progressbar"
			aria-label={label}
			aria-valuemin={label ? 0 : undefined}
			aria-valuemax={label ? limit : undefined}
			aria-valuenow={label ? current : undefined}
			aria-valuetext={label ? valueText : undefined}
		>
			<circle
				cx="7"
				cy="7"
				r="5.5"
				fill="none"
				strokeWidth="2.5"
				className="stroke-brand-subtle/50"
			/>
			<circle
				cx="7"
				cy="7"
				r="5.5"
				fill="none"
				strokeWidth="2.5"
				strokeDasharray={`${fraction * circumference} ${circumference}`}
				className={cn(
					"stroke-brand",
					animated &&
						"transition-[stroke-dasharray] duration-200 ease-out motion-reduce:transition-none",
				)}
			/>
		</svg>
	);
}

export interface ProgressBarProps extends Readonly<ProgressProps> {
	/** Preserve visibility of small nonzero proportions; always bounded to 0–100. */
	readonly minFillPercent?: number;
	readonly indicatorClassName?: string;
}

export function ProgressBar({
	value,
	max = 1,
	className,
	indicatorClassName,
	label,
	valueText,
	animated = false,
	minFillPercent = 0,
}: ProgressBarProps): React.ReactNode {
	const { limit, current, fraction } = bounded({ value, max });
	const minimum = Number.isFinite(minFillPercent)
		? Math.min(Math.max(minFillPercent, 0), 100)
		: 0;
	const percent = fraction > 0 ? Math.max(fraction * 100, minimum) : 0;
	return (
		<span
			className={cn(
				"block h-2 w-full overflow-hidden rounded-xs bg-secondary",
				className,
			)}
			aria-hidden={label ? undefined : true}
			role="progressbar"
			aria-label={label}
			aria-valuemin={label ? 0 : undefined}
			aria-valuemax={label ? limit : undefined}
			aria-valuenow={label ? current : undefined}
			aria-valuetext={label ? valueText : undefined}
		>
			<span
				className={cn(
					"block h-full rounded-xs bg-brand",
					animated &&
						"transition-[width] duration-200 ease-out motion-reduce:transition-none",
					indicatorClassName,
				)}
				style={{ width: `${percent}%` }}
			/>
		</span>
	);
}

/** The graph's traversed-node ink: progress reads as ink density on the sheet, never as blue. */
const inkFill =
	"bg-[color-mix(in_srgb,var(--muted-foreground)_68%,var(--rule))]";

export interface MeterSegment {
	readonly id: string;
	readonly done: number;
	readonly total: number;
}

export interface SegmentedMeterProps {
	readonly segments: readonly MeterSegment[];
	readonly className?: string;
	/** Omit for decorative progress paired with visible text. */
	readonly label?: string;
	readonly valueText?: string;
	/** Classes for every segment's fill, e.g. a group-hover tone shift. */
	readonly indicatorClassName?: string;
	readonly animated?: boolean;
}

/**
 * Whole-run progress as a segmented bar: one segment per milestone, sized by
 * its task count, filling from the left as tasks finish. Gaps show the ground
 * beneath, so the milestone structure reads without a label. No segments
 * draws the bare track.
 */
export function SegmentedMeter({
	segments,
	className,
	label,
	valueText,
	indicatorClassName,
	animated = true,
}: SegmentedMeterProps): React.ReactNode {
	const drawn = segments.filter((segment) => segment.total > 0);
	const total = drawn.reduce((sum, segment) => sum + segment.total, 0);
	const done = drawn.reduce(
		(sum, segment) => sum + Math.min(segment.done, segment.total),
		0,
	);
	return (
		<span
			className={cn("flex h-1.5 w-full items-stretch gap-px", className)}
			aria-hidden={label ? undefined : true}
			role="progressbar"
			aria-label={label}
			aria-valuemin={label ? 0 : undefined}
			aria-valuemax={label ? total : undefined}
			aria-valuenow={label ? done : undefined}
			aria-valuetext={label ? valueText : undefined}
		>
			{drawn.length === 0 ? (
				<span className="block h-full flex-1 bg-border" />
			) : (
				drawn.map((segment) => (
					<span
						key={segment.id}
						className="block h-full min-w-1 overflow-hidden bg-border"
						style={{ flexGrow: segment.total, flexBasis: 0 }}
					>
						<span
							className={cn(
								"block h-full",
								inkFill,
								animated &&
									"transition-[width] duration-200 ease-out motion-reduce:transition-none",
								indicatorClassName,
							)}
							style={{
								width: `${(Math.min(segment.done, segment.total) / segment.total) * 100}%`,
							}}
						/>
					</span>
				))
			)}
		</span>
	);
}

type ProgressRingPropsBase = ProgressProps;
interface ProgressRingProps extends Readonly<ProgressRingPropsBase> {}
