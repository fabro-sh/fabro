import type * as React from "react";

import { pageTitleType } from "./styles.ts";

/**
 * An index page's title inside the content column: the pageTitleType heading, actions at
 * the far end on its baseline, and an optional lead line beneath. Actions
 * use Button size="page"; the page's one primary adds variant="primary".
 */
export function PageTitle({
	title,
	description,
	actions,
	className,
}: PageTitleProps): React.ReactNode {
	return (
		<div className={className}>
			<div className="flex flex-wrap items-end justify-between gap-3">
				<h1 className={pageTitleType}>{title}</h1>
				{actions && (
					<div className="flex flex-wrap items-center gap-2">{actions}</div>
				)}
			</div>
			{description && (
				<p className="mt-1 max-w-prose text-2sm text-muted-foreground">
					{description}
				</p>
			)}
		</div>
	);
}

interface PageTitleProps {
	readonly title: React.ReactNode;
	readonly description?: React.ReactNode;
	readonly actions?: React.ReactNode;
	readonly className?: string;
}
