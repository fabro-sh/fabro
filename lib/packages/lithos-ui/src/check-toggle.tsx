"use client";

import { Check } from "lucide-react";
import type * as React from "react";

import { folioLabel } from "./styles.ts";
import { cn } from "./utils.ts";

/**
 * A filter checkbox in folio type, such as "Show archived": a native
 * checkbox, visually hidden inside its label, drawn as a 14px box. It keeps
 * native checkbox and form semantics.
 */
export function CheckToggle({
	checked,
	onChange,
	children,
	className,
}: CheckToggleProps): React.ReactNode {
	return (
		<label
			className={cn(
				folioLabel,
				"flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap select-none",
				className,
			)}
		>
			<span
				className={cn(
					"flex size-3.5 items-center justify-center rounded-xs border transition-colors",
					checked
						? "border-brand bg-brand text-primary-foreground"
						: "border-input bg-card",
				)}
			>
				{checked && <Check aria-hidden className="size-2.5" />}
			</span>
			<input
				type="checkbox"
				checked={checked}
				onChange={(event) => onChange(event.target.checked)}
				className="sr-only"
			/>
			{children}
		</label>
	);
}

export interface CheckToggleProps {
	readonly checked: boolean;
	readonly onChange: (checked: boolean) => void;
	/** the label */
	readonly children: React.ReactNode;
	readonly className?: string;
}
