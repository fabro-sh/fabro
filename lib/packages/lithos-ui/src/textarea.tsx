// Based on the shadcn/ui textarea component, restyled for Lithos.
// Source: https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/bases/radix/ui/textarea.tsx
// Copyright (c) 2023 shadcn
// SPDX-License-Identifier: MIT (https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/LICENSE.md)

"use client";

import type * as React from "react";
import { composerField, field, fieldStates } from "./styles.ts";
import { cn } from "./utils.ts";

/** field preserves native rows sizing; composer grows inside a labelled message form. */
function Textarea({
	className,
	variant = "default",
	...props
}: TextareaProps): React.ReactNode {
	return (
		<textarea
			data-slot="textarea"
			className={cn(
				variant === "field"
					? cn(field, "h-auto w-full resize-y py-2 leading-5")
					: variant === "composer"
						? cn(composerField, "min-h-9")
						: "flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
				variant !== "default" && fieldStates,
				className,
			)}
			{...props}
		/>
	);
}

export { Textarea };

type TextareaPropsBase = React.ComponentProps<"textarea"> & {
	readonly variant?: "default" | "field" | "composer";
};
interface TextareaProps extends Readonly<TextareaPropsBase> {}
