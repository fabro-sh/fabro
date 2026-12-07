"use client";
import type * as React from "react";

import { cn } from "./utils.ts";

/**
 * A mark on a chamfered tile, grounded in its own accent at a wash — the
 * brand's chiseled product-icon geometry carried into listings.
 * The tint is artwork color, never UI chrome.
 */
export function AccentTile({
	tint,
	icon: Icon,
	className,
}: AccentTileProps): React.ReactNode {
	return (
		<span
			style={{
				backgroundColor: `color-mix(in srgb, ${tint} 10%, #ffffff)`,
				color: tint,
			}}
			className={cn(
				"clip-chamfer flex shrink-0 items-center justify-center",
				className,
			)}
		>
			<Icon aria-hidden className="size-1/2" />
		</span>
	);
}

interface AccentTileProps {
	readonly tint: string;
	readonly icon: React.ComponentType<{ readonly className?: string }>;
	readonly className?: string;
}
