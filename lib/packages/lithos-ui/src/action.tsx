"use client";
import type * as React from "react";

import type { ComponentProps } from "react";
import { focusRing } from "./styles.ts";
import { cn } from "./utils.ts";

/** A native button for composed rows, tabs, and icon triggers. It supplies keyboard
 * focus and disabled behavior without imposing the boxed Button's layout.
 * Keep type, ARIA state, content, and handlers on the caller, including submit type.
 */
export function Action({ className, ...props }: ActionProps): React.ReactNode {
	return (
		<button
			data-slot="action"
			className={cn(
				focusRing,
				"disabled:pointer-events-none disabled:opacity-50",
				className,
			)}
			{...props}
		/>
	);
}

type ActionPropsBase = ComponentProps<"button">;
interface ActionProps extends Readonly<ActionPropsBase> {}
