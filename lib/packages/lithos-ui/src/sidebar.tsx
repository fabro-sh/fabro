"use client";

import {
	ChevronRight,
	ChevronsUpDown,
	PanelLeftClose,
	PanelLeftOpen,
	Play,
	Plus,
	Search,
} from "lucide-react";
import type * as React from "react";
import { createContext, use, useState } from "react";
import { Action } from "./action.tsx";
import { Avatar, AvatarFallback, AvatarImage } from "./avatar.tsx";
import { Button } from "./button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { folioLabel, mono } from "./styles.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { cn } from "./utils.ts";

type SidebarIcon = React.ComponentType<{
	readonly className?: string;
	readonly "aria-hidden"?: boolean;
}>;

const SidebarCollapsed = createContext(false);

/** Whether the enclosing Sidebar shows its 64px icon rail. */
export function useSidebarCollapsed(): boolean {
	return use(SidebarCollapsed);
}

/**
 * The app rail: 280px, or a 64px icon index when collapsed. Parts inside read
 * the collapsed state, so one tree serves both widths. The caller owns the
 * collapsed state, routing, and small-screen placement through className.
 */
export function Sidebar({
	collapsed = false,
	label = "Primary",
	className,
	children,
}: SidebarProps): React.ReactNode {
	return (
		<aside
			aria-label={label}
			className={cn(
				"flex h-full flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-[cubic-bezier(0.2,0,0,1)]",
				collapsed ? "w-16" : "w-70",
				className,
			)}
		>
			<SidebarCollapsed value={collapsed}>
				{/* Keyed by width so the rail and the panel fade in as distinct layouts. */}
				<div
					key={collapsed ? "rail" : "panel"}
					className="flex min-h-0 flex-1 flex-col duration-200 ease-out animate-in fade-in"
				>
					{children}
				</div>
			</SidebarCollapsed>
		</aside>
	);
}

/** The 48px top band: the brand, then actions that show only at full width. */
export function SidebarHeader({
	children,
	actions,
}: SidebarHeaderProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	return (
		<div
			className={cn(
				"flex h-12 shrink-0 items-center border-b border-sidebar-border",
				collapsed ? "justify-center" : "px-4",
			)}
		>
			{children}
			{!collapsed && actions && (
				<span className="ml-auto flex items-center gap-1">{actions}</span>
			)}
		</div>
	);
}

/** The home link: mark always, wordmark at full width. Pass decorative artwork. */
export function SidebarBrand({
	href,
	label,
	mark,
	wordmark,
}: SidebarBrandProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	return (
		<a
			href={href}
			aria-label={label}
			className="flex min-w-0 items-center gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
		>
			{mark}
			{!collapsed && wordmark}
		</a>
	);
}

/** A ghost icon button with its name in a tooltip, the rail's basic control. */
export function SidebarIconButton({
	label,
	icon: Icon,
	side = "right",
	variant = "ghost",
	current,
	onClick,
	className,
}: SidebarIconButtonProps): React.ReactNode {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant={variant}
					size="icon-sm"
					aria-label={label}
					aria-current={current ? "page" : undefined}
					{...(onClick === undefined ? {} : { onClick })}
					className={cn(
						current &&
							"bg-brand-subtle/25 text-brand hover:bg-brand-subtle/25 hover:text-brand",
						className,
					)}
				>
					<Icon aria-hidden />
				</Button>
			</TooltipTrigger>
			<TooltipContent side={side}>{label}</TooltipContent>
		</Tooltip>
	);
}

/** Collapse or expand the rail. Sits in the header at full width and in a rail band when collapsed. */
export function SidebarCollapseButton({
	onToggle,
	className,
}: SidebarCollapseButtonProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	return (
		<SidebarIconButton
			label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
			icon={collapsed ? PanelLeftOpen : PanelLeftClose}
			side={collapsed ? "right" : "bottom"}
			onClick={onToggle}
			{...(className === undefined ? {} : { className })}
		/>
	);
}

/** A ruled band. Collapsed, its children stack as centered icons. */
export function SidebarSection({
	children,
	className,
}: SidebarSectionProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	return (
		<div
			className={cn(
				"shrink-0 border-b border-sidebar-border",
				collapsed ? "flex flex-col items-center gap-1 py-2" : "px-2 py-2",
				className,
			)}
		>
			{children}
		</div>
	);
}

/**
 * The rail's search band: a field that opens the app's search at full width,
 * a search icon on the collapsed rail. `leading` comes first in both, such as
 * a Start action; it reads useSidebarCollapsed to pick its own form.
 */
export function SidebarSearch({
	onOpen,
	label = "Search",
	shortcut = "⌘K",
	leading,
}: SidebarSearchProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	if (collapsed) {
		return (
			<SidebarSection>
				{leading}
				<SidebarIconButton
					label={shortcut ? `${label} ${shortcut}` : label}
					icon={Search}
					onClick={onOpen}
				/>
			</SidebarSection>
		);
	}
	return (
		<div className="flex h-12 shrink-0 items-center gap-2 border-b border-sidebar-border px-4">
			{leading}
			<Action
				type="button"
				onClick={onOpen}
				className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-brand-subtle/70 bg-card px-2 text-brand-ink transition-colors duration-150 hover:border-brand-subtle hover:bg-accent"
			>
				<Search aria-hidden className="size-3.5 shrink-0" />
				<span className={cn(mono, "min-w-0 flex-1 truncate text-left")}>
					{label}
				</span>
				{shortcut && (
					<kbd className="rounded-xs border border-border bg-background px-1 font-mono text-[10px] text-muted-foreground">
						{shortcut}
					</kbd>
				)}
			</Action>
		</div>
	);
}

/** A labelled group of SidebarNavItems in a ruled band. */
export function SidebarNav({
	label,
	children,
	className,
}: SidebarNavProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	return (
		<nav
			aria-label={label}
			className={cn(
				"shrink-0 border-b border-sidebar-border py-2",
				collapsed ? "px-0" : "px-2",
				className,
			)}
		>
			<ul className={cn(collapsed && "flex flex-col items-center gap-1")}>
				{children}
			</ul>
		</nav>
	);
}

const rowClass =
	"flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-2sm font-medium transition-colors duration-150";

/**
 * A destination in a SidebarNav. Pass href for a link or onSelect for a
 * button. Collapsed, it becomes an icon with its label in a tooltip, and
 * trailing content is dropped.
 */
export function SidebarNavItem({
	label,
	icon: Icon,
	current = false,
	href,
	onSelect,
	trailing,
}: SidebarNavItemProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	if (collapsed) {
		return (
			<li>
				{href === undefined ? (
					<SidebarIconButton
						label={label}
						icon={Icon}
						current={current}
						{...(onSelect === undefined ? {} : { onClick: onSelect })}
					/>
				) : (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								asChild
								variant="ghost"
								size="icon-sm"
								className={cn(
									current &&
										"bg-brand-subtle/25 text-brand hover:bg-brand-subtle/25 hover:text-brand",
								)}
							>
								<a
									href={href}
									aria-label={label}
									aria-current={current ? "page" : undefined}
								>
									<Icon aria-hidden />
								</a>
							</Button>
						</TooltipTrigger>
						<TooltipContent side="right">{label}</TooltipContent>
					</Tooltip>
				)}
			</li>
		);
	}
	const className = cn(
		rowClass,
		current
			? "bg-brand-subtle/25 text-brand-ink"
			: "text-sidebar-foreground hover:bg-sidebar-accent",
	);
	const body = (
		<>
			<Icon
				aria-hidden
				className={cn(
					"size-4 shrink-0",
					current ? "text-brand" : "text-muted-foreground",
				)}
			/>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{trailing}
		</>
	);
	return (
		<li>
			{href === undefined ? (
				<Action
					type="button"
					aria-current={current ? "page" : undefined}
					{...(onSelect === undefined ? {} : { onClick: onSelect })}
					className={className}
				>
					{body}
				</Action>
			) : (
				<a
					href={href}
					aria-current={current ? "page" : undefined}
					className={cn(
						className,
						"focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
					)}
				>
					{body}
				</a>
			)}
		</li>
	);
}

/**
 * A collapsible group of items in SidebarContent, such as runs in flight or
 * recent activity: a folio heading with a chevron, then SidebarItems. A
 * closed group shows its count unless showCount is false. more renders a
 * "More · N" row under the items, or "More" when its showCount is false.
 */
export function SidebarGroup({
	label,
	name,
	count,
	showCount = true,
	defaultOpen = true,
	more,
	children,
	className,
}: SidebarGroupProps): React.ReactNode {
	const [open, setOpen] = useState(defaultOpen);
	return (
		<section
			aria-label={name ?? label}
			className={cn("px-2 pt-4 first:pt-3", className)}
		>
			<Action
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((value) => !value)}
				className="flex h-6 w-full items-center justify-between rounded-sm px-2 transition-colors duration-150 hover:bg-sidebar-accent"
			>
				<span className="flex items-center gap-1">
					<ChevronRight
						aria-hidden
						className={cn(
							"-ml-1 size-3 text-muted-foreground transition-transform duration-200 ease-out",
							open && "rotate-90",
						)}
					/>
					<h2 className={folioLabel}>{label}</h2>
				</span>
				{!open && showCount && count !== undefined && (
					<span className="font-mono text-[11px] text-muted-foreground tabular-nums">
						{count}
					</span>
				)}
			</Action>
			{open && (
				<>
					<ul className="duration-200 ease-out animate-in fade-in">
						{children}
					</ul>
					{more && more.count > 0 && (
						<Action
							type="button"
							{...(more.onSelect === undefined
								? {}
								: { onClick: more.onSelect })}
							className={cn(
								folioLabel,
								"flex h-7 w-full items-center rounded-sm px-2 pl-4 transition-colors duration-150 hover:bg-sidebar-accent hover:text-foreground",
							)}
						>
							{more.showCount === false ? "More" : `More · ${more.count}`}
						</Action>
					)}
				</>
			)}
		</section>
	);
}

/**
 * One item in a SidebarGroup: an icon, the name truncated to one line, and
 * an optional trailing mark such as a PR state. Regular weight, so items
 * read as content under the medium-weight nav. Pass href for a link or
 * onSelect for a button; title gives the full text on hover.
 */
export function SidebarItem({
	label,
	icon: Icon,
	current = false,
	href,
	onSelect,
	trailing,
	title,
}: SidebarItemProps): React.ReactNode {
	const className = cn(
		"flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-2sm transition-colors duration-150",
		current
			? "bg-brand-subtle/25 text-brand-ink"
			: "text-sidebar-foreground hover:bg-sidebar-accent",
	);
	const body = (
		<>
			<Icon
				aria-hidden
				className={cn(
					"size-4 shrink-0",
					current ? "text-brand" : "text-muted-foreground",
				)}
			/>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{trailing}
		</>
	);
	return (
		<li>
			{href === undefined ? (
				<Action
					type="button"
					aria-current={current ? "page" : undefined}
					{...(onSelect === undefined ? {} : { onClick: onSelect })}
					{...(title === undefined ? {} : { title })}
					className={className}
				>
					{body}
				</Action>
			) : (
				<a
					href={href}
					aria-current={current ? "page" : undefined}
					{...(title === undefined ? {} : { title })}
					className={cn(
						className,
						"focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
					)}
				>
					{body}
				</a>
			)}
		</li>
	);
}

/** The remaining height, scrolling on its own. Collapsed, it is an empty spacer. */
export function SidebarContent({
	children,
	className,
}: SidebarContentProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	return (
		<div className={cn("min-h-0 flex-1 overflow-y-auto", className)}>
			{collapsed ? null : children}
		</div>
	);
}

/** A band ruled from above, for the toolbar and user rows at the rail's foot. */
export function SidebarFooter({
	children,
	className,
}: SidebarFooterProps): React.ReactNode {
	return (
		<div className={cn("shrink-0 border-t border-sidebar-border", className)}>
			{children}
		</div>
	);
}

/**
 * The 48px switcher band under the header, for a workspace or similar scope.
 * The caller supplies the menu items. It shows only at full width.
 */
export function SidebarSwitcher({
	icon,
	label,
	menuLabel,
	children,
}: SidebarSwitcherProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	if (collapsed) return null;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Action
					type="button"
					className="flex h-12 w-full shrink-0 items-center gap-2.5 border-b border-sidebar-border px-4 text-left transition-colors duration-150 hover:bg-sidebar-accent"
				>
					{icon}
					<span className="min-w-0 flex-1 truncate text-sm font-medium">
						{label}
					</span>
					<ChevronsUpDown
						aria-hidden
						className="size-3.5 shrink-0 text-muted-foreground"
					/>
				</Action>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				alignOffset={8}
				sideOffset={2}
				collisionPadding={8}
				className="w-60"
			>
				{menuLabel && (
					<>
						<DropdownMenuLabel>{menuLabel}</DropdownMenuLabel>
						<DropdownMenuSeparator />
					</>
				)}
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * The signed-in person at the rail's foot, opening a menu upward. The menu
 * heads with the name and detail line; the caller supplies the items.
 */
export function SidebarUser({
	name,
	initials,
	avatar,
	detail,
	children,
}: SidebarUserProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Action
					type="button"
					aria-label={collapsed ? name : undefined}
					className={cn(
						"flex w-full items-center gap-2.5 px-4 py-2 text-left transition-colors duration-150 hover:bg-sidebar-accent",
						collapsed && "justify-center px-0",
					)}
				>
					<Avatar className="size-6">
						{avatar && <AvatarImage src={avatar} alt="" />}
						<AvatarFallback className="bg-secondary font-mono text-[10px] text-foreground">
							{initials}
						</AvatarFallback>
					</Avatar>
					{!collapsed && (
						<>
							<span className="min-w-0 flex-1 truncate text-2sm font-medium">
								{name}
							</span>
							<ChevronsUpDown
								aria-hidden
								className="size-3.5 shrink-0 text-muted-foreground"
							/>
						</>
					)}
				</Action>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				alignOffset={8}
				sideOffset={2}
				collisionPadding={8}
				side="top"
				className="w-56"
			>
				<DropdownMenuLabel>
					<span className="block text-2sm font-medium">{name}</span>
					{detail && (
						<span className="block font-mono text-[10px] text-muted-foreground">
							{detail}
						</span>
					)}
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * The rail's START action, for SidebarSearch's `leading` slot: the chamfered
 * primary at full width, a Play icon button on the collapsed rail.
 */
export function SidebarStartButton({
	onStart,
}: SidebarStartButtonProps): React.ReactNode {
	const collapsed = useSidebarCollapsed();
	if (collapsed) {
		return (
			<SidebarIconButton
				label="Start a run"
				icon={Play}
				variant="default"
				onClick={onStart}
				className="clip-chamfer rounded-none focus-visible:ring-0 focus-visible:inset-ring-2 focus-visible:inset-ring-white/70"
			/>
		);
	}
	return (
		<Button
			onClick={onStart}
			variant="primary"
			className="min-w-0 flex-[1.2] text-[11px]"
		>
			<Plus aria-hidden className="size-3.5" />
			Start
		</Button>
	);
}

interface SidebarProps {
	readonly collapsed?: boolean;
	/** The landmark's accessible name. */
	readonly label?: string;
	readonly className?: string;
	readonly children: React.ReactNode;
}
interface SidebarHeaderProps {
	readonly children: React.ReactNode;
	readonly actions?: React.ReactNode;
}
interface SidebarBrandProps {
	readonly href: string;
	/** The link's accessible name, such as "Assay home". */
	readonly label: string;
	readonly mark: React.ReactNode;
	readonly wordmark?: React.ReactNode;
}
interface SidebarIconButtonProps {
	readonly label: string;
	readonly icon: SidebarIcon;
	readonly side?: "top" | "right" | "bottom";
	readonly variant?: "ghost" | "default";
	readonly current?: boolean;
	readonly onClick?: () => void;
	readonly className?: string;
}
interface SidebarCollapseButtonProps {
	readonly onToggle: () => void;
	readonly className?: string;
}
interface SidebarSectionProps {
	readonly children: React.ReactNode;
	readonly className?: string;
}
interface SidebarSearchProps {
	readonly onOpen: () => void;
	/** The field's text and the icon's name. */
	readonly label?: string;
	/** The keyboard shortcut shown in the field; an empty string hides it. */
	readonly shortcut?: string;
	/** Content before the field, such as a Start action. */
	readonly leading?: React.ReactNode;
}
interface SidebarNavProps {
	/** The navigation landmark's accessible name, such as "Main". */
	readonly label: string;
	readonly children: React.ReactNode;
	readonly className?: string;
}
interface SidebarNavItemProps {
	readonly label: string;
	readonly icon: SidebarIcon;
	readonly current?: boolean;
	readonly href?: string;
	readonly onSelect?: () => void;
	/** Content after the label at full width, such as a count or progress ring. */
	readonly trailing?: React.ReactNode;
}
interface SidebarGroupProps {
	readonly label: string;
	/** The section's accessible name when the heading alone is vague, such as "Active runs". */
	readonly name?: string;
	/** The number of items, shown while the group is closed. */
	readonly count?: number;
	readonly showCount?: boolean;
	readonly defaultOpen?: boolean;
	/** Items not shown; renders "More · N" when count is above zero. */
	readonly more?: {
		readonly count: number;
		readonly onSelect?: () => void;
		/** false shows "More" without the number. */
		readonly showCount?: boolean;
	};
	readonly children: React.ReactNode;
	readonly className?: string;
}
interface SidebarItemProps {
	readonly label: string;
	readonly icon: SidebarIcon;
	readonly current?: boolean;
	readonly href?: string;
	readonly onSelect?: () => void;
	/** A small mark after the label, such as a PR state icon. */
	readonly trailing?: React.ReactNode;
	/** The full text on hover, when the label may truncate. */
	readonly title?: string;
}
interface SidebarContentProps {
	readonly children?: React.ReactNode;
	readonly className?: string;
}
interface SidebarFooterProps {
	readonly children: React.ReactNode;
	readonly className?: string;
}
interface SidebarSwitcherProps {
	/** The current scope's tile, about 20px. */
	readonly icon: React.ReactNode;
	readonly label: string;
	/** Optional heading inside the menu, above a separator. */
	readonly menuLabel?: React.ReactNode;
	/** DropdownMenu items, groups, and submenus. */
	readonly children: React.ReactNode;
}
interface SidebarUserProps {
	readonly name: string;
	readonly initials: string;
	readonly avatar?: string | null;
	/** A second line in the menu heading, such as an email address. */
	readonly detail?: string;
	/** DropdownMenu items for the account. */
	readonly children: React.ReactNode;
}
interface SidebarStartButtonProps {
	readonly onStart: () => void;
}
