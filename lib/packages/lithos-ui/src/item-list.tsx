import type * as React from "react";

import { cn } from "./utils.ts";

/**
 * A list on the Sheet between hairlines, one rule between each item. Pass
 * ordered when the sequence carries meaning, such as rules that run in order.
 */
export function ItemList({
	ordered = false,
	children,
	className,
	...props
}: ItemListProps): React.ReactNode {
	const sheet = cn(
		"divide-y divide-border border-y border-border bg-card",
		className,
	);
	if (ordered) {
		const { ref: _ref, ...listProps } = props;
		return (
			<ol className={sheet} {...listProps}>
				{children}
			</ol>
		);
	}
	return (
		<ul className={sheet} {...props}>
			{children}
		</ul>
	);
}

/** One item: a row of leading art, ItemText, and trailing facts or controls. */
export function ItemRow({
	children,
	className,
}: ItemRowProps): React.ReactNode {
	return (
		<li className={cn("flex items-center gap-4 px-4 py-3", className)}>
			{children}
		</li>
	);
}

/** The item's name over a one-line description, both truncated. It takes the row's free width. */
export function ItemText({
	title,
	description,
	className,
}: ItemTextProps): React.ReactNode {
	return (
		<span className={cn("min-w-0 flex-1 space-y-0.5", className)}>
			<span className="block truncate text-2sm font-medium text-foreground">
				{title}
			</span>
			{description && (
				<span className="block truncate text-2sm text-muted-foreground">
					{description}
				</span>
			)}
		</span>
	);
}

type ItemListPropsBase = React.ComponentProps<"ul">;
interface ItemListProps extends Readonly<ItemListPropsBase> {
	/** Render an ol, so assistive technology announces each item's position. An ordered list does not forward ref. */
	readonly ordered?: boolean;
}
interface ItemRowProps {
	readonly children: React.ReactNode;
	readonly className?: string;
}
interface ItemTextProps {
	readonly title: React.ReactNode;
	readonly description?: React.ReactNode;
	readonly className?: string;
}
