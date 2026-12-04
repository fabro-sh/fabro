"use client";

import type * as React from "react";
import { createContext, use } from "react";

import { mono } from "./styles.ts";
import { cn } from "./utils.ts";

type FactLayout = "grid" | "justified" | "leader";

const Layout = createContext<FactLayout>("grid");

/**
 * Terms and their values, as a description list. `layout` sets the reading:
 * "grid" puts terms in a column as wide as the widest so the values start on
 * one edge; "justified" sets each term at the left and its value at the
 * right, for a narrow aside; "leader" joins them with a dotted rule, for
 * figures read across. Each Fact is one term and its value.
 */
export function FactList({
	layout = "grid",
	className,
	children,
}: FactListProps): React.ReactNode {
	return (
		<Layout value={layout}>
			<dl
				className={cn(
					layout === "grid" &&
						"grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1",
					className,
				)}
			>
				{children}
			</dl>
		</Layout>
	);
}

/** One term, muted by default, and its value, in ink by default. */
export function Fact({
	term,
	termClassName,
	className,
	children,
}: FactProps): React.ReactNode {
	const layout = use(Layout);
	if (layout === "justified") {
		return (
			<div className="flex items-baseline justify-between gap-3 py-1.5">
				<dt
					className={cn(mono, "shrink-0 text-muted-foreground", termClassName)}
				>
					{term}
				</dt>
				<dd className={cn("min-w-0 truncate text-right text-2sm", className)}>
					{children}
				</dd>
			</div>
		);
	}
	if (layout === "leader") {
		return (
			<div className="flex items-baseline gap-1.5">
				<dt className={cn("text-muted-foreground", termClassName)}>{term}</dt>
				<span
					aria-hidden
					className="min-w-3 flex-1 self-center border-t border-dotted border-rule"
				/>
				<dd className={cn("text-foreground tabular-nums", className)}>
					{children}
				</dd>
			</div>
		);
	}
	return (
		<div className="contents">
			<dt className={cn("text-2sm text-muted-foreground", termClassName)}>
				{term}
			</dt>
			<dd
				className={cn(
					"min-w-0 break-words text-2sm text-foreground",
					className,
				)}
			>
				{children}
			</dd>
		</div>
	);
}

interface FactListProps {
	readonly layout?: FactLayout;
	readonly className?: string;
	readonly children: React.ReactNode;
}
interface FactProps {
	readonly term: React.ReactNode;
	readonly termClassName?: string;
	/** Styles the value, such as mono for an identifier. */
	readonly className?: string;
	readonly children: React.ReactNode;
}
