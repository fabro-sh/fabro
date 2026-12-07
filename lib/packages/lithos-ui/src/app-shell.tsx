"use client";

import { Menu, Plus, Search, X } from "lucide-react";
import type * as React from "react";
import { useSyncExternalStore } from "react";

import { Action } from "./action.tsx";
import { Button } from "./button.tsx";
import { useHash } from "./hash-route.ts";
import { folioSm } from "./styles.ts";
import { TooltipProvider } from "./tooltip.tsx";
import { useDraft } from "./use-draft.ts";
import { cn } from "./utils.ts";

/**
 * The app's frame, one screen tall: an optional banner across the top, such
 * as a status banner; then the sidebar beside a column with an optional
 * header over the main region, which scrolls on its own. `overlay` holds
 * dialogs that sit outside the layout, such as the ⌘K SearchDialog. It also
 * provides tooltips to everything inside. The app owns routing, the
 * sidebar's collapsed state, and what each region holds.
 */
export function AppShell({
	banner,
	sidebar,
	header,
	overlay,
	mainClassName,
	children,
}: AppShellProps): React.ReactNode {
	return (
		<TooltipProvider delayDuration={300}>
			<div className="flex h-dvh flex-col overflow-hidden bg-background">
				{banner}
				<div className="flex min-h-0 flex-1">
					{sidebar}
					<div className="flex min-w-0 flex-1 flex-col">
						{header}
						<main
							className={cn(
								"relative flex min-h-0 flex-1 flex-col overflow-y-auto",
								mainClassName,
							)}
						>
							{children}
						</main>
					</div>
				</div>
				{overlay}
			</div>
		</TooltipProvider>
	);
}

const desktopQuery = "(min-width: 768px)";

function subscribeDesktop(notify: () => void): () => void {
	const list = window.matchMedia(desktopQuery);
	list.addEventListener("change", notify);
	return () => list.removeEventListener("change", notify);
}

/**
 * The rail on small screens: under 768px it slides in over the page from a
 * MobileHeader's menu button, and closes again on any navigation. Pass
 * `railClassName` to the Sidebar and render a MobileRailBackdrop beside it.
 * `isDesktop` is false below the breakpoint, where the rail never collapses.
 */
export function useMobileRail(): MobileRail {
	const hash = useHash();
	const [open, setOpen] = useDraft(false, hash);
	const isDesktop = useSyncExternalStore(
		subscribeDesktop,
		() => window.matchMedia(desktopQuery).matches,
		() => true,
	);
	return {
		open,
		setOpen,
		isDesktop,
		railClassName: cn(
			"fixed inset-y-0 left-0 z-40 transition-transform md:static md:translate-x-0",
			open ? "translate-x-0" : "-translate-x-full md:translate-x-0",
		),
	};
}

/** The scrim behind the open rail on small screens; a click closes the rail. */
export function MobileRailBackdrop({
	open,
	onClose,
}: MobileRailBackdropProps): React.ReactNode {
	if (!open) return null;
	return (
		<Action
			type="button"
			aria-label="Close menu"
			onClick={onClose}
			className="fixed inset-0 z-30 bg-foreground/25 md:hidden"
		/>
	);
}

/**
 * The app's header on small screens, for AppShell's `header`: the menu
 * button that opens the rail, the product mark, the current scope, and
 * Search and Start at the far end. It hides at 768px and up.
 */
export function MobileHeader({
	menuOpen,
	onToggleMenu,
	mark,
	scope,
	onSearch,
	onStart,
}: MobileHeaderProps): React.ReactNode {
	return (
		<header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3 md:hidden">
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={menuOpen ? "Close menu" : "Open menu"}
				aria-expanded={menuOpen}
				onClick={onToggleMenu}
			>
				{menuOpen ? <X aria-hidden /> : <Menu aria-hidden />}
			</Button>
			{mark}
			<span className={cn(folioSm, "min-w-0 truncate")}>{scope}</span>
			<span className="ml-auto flex items-center gap-1.5">
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Search"
					onClick={onSearch}
				>
					<Search aria-hidden />
				</Button>
				{onStart && (
					<Button onClick={onStart} variant="primary" size="sm">
						<Plus aria-hidden className="size-3" />
						Start
					</Button>
				)}
			</span>
		</header>
	);
}

interface AppShellProps {
	/** A full-width band above everything, such as a status banner. */
	readonly banner?: React.ReactNode;
	/** The rail, and anything that sits beside it such as a small-screen backdrop. */
	readonly sidebar: React.ReactNode;
	/** Content above main in the page column, such as a small-screen header. */
	readonly header?: React.ReactNode;
	/** Dialogs outside the layout, such as the search dialog. */
	readonly overlay?: React.ReactNode;
	/** Overrides main's scrolling, such as overflow-hidden for a page that scrolls its own panes. */
	readonly mainClassName?: string;
	/** The current page. */
	readonly children: React.ReactNode;
}
export interface MobileRail {
	readonly open: boolean;
	readonly setOpen: (open: boolean | ((open: boolean) => boolean)) => void;
	/** false below 768px, where the rail never collapses */
	readonly isDesktop: boolean;
	/** positions the Sidebar as a drawer below 768px */
	readonly railClassName: string;
}
interface MobileRailBackdropProps {
	readonly open: boolean;
	readonly onClose: () => void;
}
interface MobileHeaderProps {
	readonly menuOpen: boolean;
	readonly onToggleMenu: () => void;
	/** the product mark at 20px */
	readonly mark: React.ReactNode;
	/** where the reader is, such as "Acme / Payments" */
	readonly scope: React.ReactNode;
	readonly onSearch: () => void;
	/** adds the Start button */
	readonly onStart?: () => void;
}
