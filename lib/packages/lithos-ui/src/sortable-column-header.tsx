"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import { Action } from "./action.tsx";
import { monoSm } from "./styles.ts";
import { cn } from "./utils.ts";

interface SortableColumnHeaderProps<T extends string> {
	readonly column: T;
	readonly label: string;
	readonly active: boolean;
	readonly direction: "asc" | "desc";
	readonly onSort: (column: T) => void;
	readonly align?: "start" | "center" | "end";
	readonly className?: string;
	readonly as?: "th" | "div";
}

/** Table headers own aria-sort; list sort controls announce direction on their button. */
export function SortableColumnHeader<T extends string>({
	column,
	label,
	active,
	direction,
	onSort,
	align = "start",
	className,
	as = "th",
}: SortableColumnHeaderProps<T>): ReactNode {
	const Arrow = direction === "asc" ? ArrowUp : ArrowDown;
	const sort = active
		? direction === "asc"
			? "ascending"
			: "descending"
		: "none";
	const control = (
		<Action
			type="button"
			onClick={() => onSort(column)}
			aria-label={as === "div" && active ? `${label}, sorted ${sort}` : label}
			className={cn(
				monoSm,
				"flex h-6 w-full items-center gap-1 uppercase transition-colors duration-150",
				align === "end"
					? "justify-end"
					: align === "center"
						? "justify-center"
						: "justify-start",
				active
					? "text-foreground"
					: "text-muted-foreground hover:text-foreground",
			)}
		>
			{label}
			<Arrow
				aria-hidden
				className={cn(
					"size-3 shrink-0 transition-opacity",
					active ? "opacity-100" : "opacity-0",
				)}
			/>
		</Action>
	);
	return as === "th" ? (
		<th scope="col" aria-sort={sort} className={className}>
			{control}
		</th>
	) : (
		<div className={className}>{control}</div>
	);
}
