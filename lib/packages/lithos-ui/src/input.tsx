// Based on the shadcn/ui input component, restyled for Lithos.
// Source: https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/bases/radix/ui/input.tsx
// Copyright (c) 2023 shadcn
// SPDX-License-Identifier: MIT (https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/LICENSE.md)

"use client";

import type * as React from "react";
import { field, fieldStates, searchField } from "./styles.ts";
import { cn } from "./utils.ts";

/** field is the Lithos form treatment; search reserves room for a leading icon.
 * inline leaves sizing and typography to an editable heading. */
function Input({
	className,
	type,
	variant = "default",
	...props
}: InputProps): React.ReactNode {
	return (
		<input
			type={type}
			data-slot="input"
			className={cn(
				variant === "field"
					? field
					: variant === "search"
						? searchField
						: variant === "inline"
							? "bg-transparent caret-brand"
							: "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
				variant !== "default" && fieldStates,
				className,
			)}
			{...props}
		/>
	);
}

export { Input };

type InputPropsBase = React.ComponentProps<"input"> & {
	readonly variant?: "default" | "field" | "search" | "inline";
};
interface InputProps extends Readonly<InputPropsBase> {}
