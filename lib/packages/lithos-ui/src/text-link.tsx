import type * as React from "react";

import { cn } from "./utils.ts";

/**
 * An inline link in running text or a fact: underlined in the rule color,
 * darkening on hover. `tone="muted"` sits quieter beside secondary text and
 * inks on hover. className places and sizes it.
 */
export function TextLink({
	tone = "ink",
	className,
	...props
}: TextLinkProps): React.ReactNode {
	return (
		<a
			className={cn(
				"rounded-sm underline decoration-rule underline-offset-3 transition-colors duration-150 hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
				tone === "muted"
					? "text-muted-foreground hover:text-foreground"
					: "text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

type TextLinkPropsBase = React.ComponentProps<"a">;
interface TextLinkProps extends Readonly<TextLinkPropsBase> {
	readonly tone?: "ink" | "muted";
}
