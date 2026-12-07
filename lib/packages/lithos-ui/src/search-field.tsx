"use client";

import { Search, X } from "lucide-react";
import type * as React from "react";

import { Action } from "./action.tsx";
import { Input } from "./input.tsx";
import { cn } from "./utils.ts";

/**
 * A search box: the search input with its leading magnifier, and a clear
 * button once there is a query. `label` is its accessible name; `className`
 * sizes the box, such as "h-8 w-64 min-w-40 shrink".
 */
export function SearchField({
	value,
	onChange,
	label,
	placeholder,
	id,
	className,
}: SearchFieldProps): React.ReactNode {
	return (
		<div className={cn("relative flex items-center", className)}>
			<Search
				aria-hidden
				className="pointer-events-none absolute left-2.5 size-3.5 text-brand-ink"
			/>
			<Input
				variant="search"
				type="search"
				value={value}
				onChange={(event) => onChange(event.target.value)}
				aria-label={label}
				{...(id === undefined ? {} : { id })}
				{...(placeholder === undefined ? {} : { placeholder })}
			/>
			{value && (
				<Action
					type="button"
					onClick={() => onChange("")}
					aria-label="Clear search"
					className="absolute right-1.5 flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<X aria-hidden className="size-3.5" />
				</Action>
			)}
		</div>
	);
}

export interface SearchFieldProps {
	readonly value: string;
	readonly onChange: (value: string) => void;
	/** the field's accessible name, such as "Search runs" */
	readonly label: string;
	readonly placeholder?: string;
	readonly id?: string;
	readonly className?: string;
}
