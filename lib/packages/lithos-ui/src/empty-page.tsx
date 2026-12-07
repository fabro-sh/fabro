"use client";

import type * as React from "react";

import { Button } from "./button.tsx";
import { DocumentTitle } from "./document-title.tsx";
import { EmptyState } from "./housing.tsx";
import { PageTitle } from "./page-title.tsx";
import { gutter as sharedGutter } from "./styles.ts";
import { cn } from "./utils.ts";

/**
 * A whole page with nothing to show: its title, then an EmptyState that
 * fills the column below. Use it for a page that is turned off, not built
 * yet, or names something that does not exist. The empty state carries the
 * app's product mark from ProductProvider. `link` adds the usual way out, an
 * outline button such as "All rules"; `action` takes anything else.
 */
export function EmptyPage({
	title,
	description,
	label,
	heading,
	link,
	action,
	gutter = sharedGutter,
	children,
}: EmptyPageProps): React.ReactNode {
	const LinkIcon = link?.icon;
	return (
		<div className={cn(gutter, "flex h-full flex-col py-8")}>
			<PageTitle title={title} description={description} />
			<EmptyState
				className="mt-8 min-h-0 flex-1"
				label={label}
				heading={heading}
				action={
					link ? (
						<Button variant="outline" size="sm" asChild className="mt-4">
							<a href={link.href}>
								{LinkIcon && <LinkIcon aria-hidden className="size-3.5" />}
								{link.label}
							</a>
						</Button>
					) : (
						action
					)
				}
			>
				{children}
			</EmptyState>
		</div>
	);
}

/**
 * Holds a page's place in the navigation until it is designed: its title,
 * the browser tab title, and a "Not available yet" empty state.
 */
export function NotAvailablePage({
	title,
}: NotAvailablePageProps): React.ReactNode {
	return (
		<>
			<DocumentTitle parts={[title]} />
			<EmptyPage title={title} label="Not available yet">
				{title} is on the map but not built yet.
			</EmptyPage>
		</>
	);
}

interface EmptyPageLink {
	readonly href: string;
	readonly label: string;
	readonly icon?: React.ComponentType<{
		readonly className?: string;
		readonly "aria-hidden"?: boolean;
	}>;
}
interface EmptyPageProps {
	readonly title: React.ReactNode;
	/** A lead line under the title. */
	readonly description?: React.ReactNode;
	/** The state's folio name, such as "Turned off" or "Not found". */
	readonly label?: React.ReactNode;
	/** A title-type heading, for an empty page that invites a first action. */
	readonly heading?: React.ReactNode;
	/** The way out, as an outline button below the text, such as "All rules". */
	readonly link?: EmptyPageLink;
	/** A button or link below the text, when `link` does not fit; give it its own top margin, such as mt-4. */
	readonly action?: React.ReactNode;
	/** The column the page sits in; defaults to the shared gutter. */
	readonly gutter?: string;
	/** One or two short sentences. */
	readonly children?: React.ReactNode;
}
interface NotAvailablePageProps {
	readonly title: string;
}
