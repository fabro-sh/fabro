"use client";

import type { ComponentType, KeyboardEvent, ReactNode } from "react";
import { Action } from "./action.tsx";
import { band, focusRing, gutter as sharedGutter } from "./styles.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { cn } from "./utils.ts";

type TabIcon = ComponentType<{
	readonly className?: string;
	readonly "aria-hidden"?: boolean;
}>;

interface TabBandOptions<T extends string> {
	readonly tabs: readonly T[];
	readonly value: T;
	/** Names the tab and panel ids; pass the same prefix to tabPanelProps. */
	readonly idPrefix: string;
	/** The tablist's accessible name, such as "Run views". */
	readonly label: string;
	readonly icons?: Readonly<Record<T, TabIcon>>;
	/** Content after a tab's name, such as a TabCount. */
	readonly badge?: (tab: T) => ReactNode;
	/** Tabs that sit at the far end of the band, after a gap; still one tablist. */
	readonly endTabs?: readonly T[];
	/** Tabs drawn as their icon alone, the name in a tooltip and for screen readers. */
	readonly iconOnlyTabs?: readonly T[];
	/** Content at the far end of the band, after the tabs. */
	readonly trailing?: ReactNode;
	/** The column the tabs sit in; defaults to the shared page gutter. */
	readonly gutter?: string;
	readonly className?: string;
}

/**
 * A tab either links to its own URL, so the route is the source of truth and
 * a tab can open in a new window, or reports the choice to onChange.
 */
type TabBandRouting<T extends string> =
	| {
			/** Each tab's URL; the tabs render as links. */
			readonly href: (tab: T) => string;
			readonly onChange?: undefined;
	  }
	| {
			readonly onChange: (tab: T) => void;
			readonly href?: undefined;
	  };
type TabBandProps<T extends string> = TabBandOptions<T> & TabBandRouting<T>;

export function tabId(idPrefix: string, tab: string): string {
	return `${idPrefix}-tab-${tab}`;
}

export function tabPanelId(idPrefix: string, tab: string): string {
	return `${idPrefix}-tabpanel-${tab}`;
}

interface TabPanelProps {
	readonly role: "tabpanel";
	readonly id: string;
	readonly "aria-labelledby": string;
}

/** Props for the panel that a TabBand tab controls. */
export function tabPanelProps(idPrefix: string, tab: string): TabPanelProps {
	return {
		role: "tabpanel",
		id: tabPanelId(idPrefix, tab),
		"aria-labelledby": tabId(idPrefix, tab),
	};
}

/** The page tab band: a 48px rule-bottom band carrying a tablist in the page
 * gutter. Tabs are typed names. The caller owns the selected tab, its route,
 * and the panels; Left and Right arrows move selection and focus together. */
export function TabBand<T extends string>({
	tabs,
	value,
	href,
	onChange,
	idPrefix,
	label,
	icons,
	badge,
	endTabs,
	iconOnlyTabs,
	trailing,
	gutter = sharedGutter,
	className,
}: TabBandProps<T>): ReactNode {
	const firstEndTab = tabs.find((name) => endTabs?.includes(name));
	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const delta =
			event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
		if (!delta) return;
		event.preventDefault();
		const next =
			tabs[(tabs.indexOf(value) + delta + tabs.length) % tabs.length];
		if (next === undefined) return;
		// Clicking follows a link tab's href or calls onChange for a button tab.
		const tab = document.getElementById(tabId(idPrefix, next));
		tab?.click();
		tab?.focus();
	}
	return (
		<div className={cn(band, className)}>
			<div
				role="tablist"
				aria-label={label}
				onKeyDown={onKeyDown}
				className={cn(
					gutter,
					"flex h-full items-stretch gap-8 overflow-x-auto",
				)}
			>
				{tabs.map((name) => {
					const Icon: TabIcon | undefined = icons?.[name];
					const selected = name === value;
					const iconOnly = Boolean(Icon && iconOnlyTabs?.includes(name));
					const tabProps = {
						id: tabId(idPrefix, name),
						role: "tab",
						"aria-selected": selected,
						"aria-controls": tabPanelId(idPrefix, name),
						tabIndex: selected ? 0 : -1,
						className: cn(
							"flex shrink-0 items-center gap-1.5 border-b-2 text-sm font-medium whitespace-nowrap transition-colors duration-150",
							name === firstEndTab && "ml-auto",
							selected
								? "border-brand text-brand-ink"
								: "border-transparent text-muted-foreground hover:text-foreground",
						),
					} as const;
					const content = (
						<>
							{Icon ? (
								<Icon
									aria-hidden
									className={cn(
										"size-4",
										!iconOnly && "max-md:hidden",
										selected ? "text-brand" : "text-muted-foreground",
									)}
								/>
							) : null}
							{iconOnly ? <span className="sr-only">{name}</span> : name}
							{badge?.(name)}
						</>
					);
					const tab =
						href === undefined ? (
							<Action
								key={name}
								type="button"
								onClick={() => onChange?.(name)}
								{...tabProps}
							>
								{content}
							</Action>
						) : (
							<a
								key={name}
								href={href(name)}
								{...tabProps}
								className={cn(focusRing, tabProps.className)}
							>
								{content}
							</a>
						);
					return iconOnly ? (
						<Tooltip key={name}>
							<TooltipTrigger asChild>{tab}</TooltipTrigger>
							<TooltipContent side="bottom">{name}</TooltipContent>
						</Tooltip>
					) : (
						tab
					);
				})}
				{trailing}
			</div>
		</div>
	);
}

interface TabCountProps {
	readonly count: number;
	/** Renders the extent as "count/of", such as 9/14; shown even at zero. */
	readonly of?: number;
}

/** The count chip beside a tab name; absent at zero unless it carries an extent. */
export function TabCount({ count, of }: TabCountProps): ReactNode {
	if (of === undefined && count <= 0) return null;
	return (
		<span className="min-w-4 rounded-xs border border-border bg-card px-1 py-px text-center font-mono text-[10px] leading-[14px] text-muted-foreground tabular-nums">
			{of === undefined ? count : `${count}/${of}`}
		</span>
	);
}
