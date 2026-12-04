"use client";

import { Bell } from "lucide-react";
import type * as React from "react";

import { Button } from "./button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { monoSm } from "./styles.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { cn } from "./utils.ts";

/**
 * The rail's notifications bell and its menu. The badge counts the items,
 * everything waiting on a person, in attention amber; at zero there is no
 * badge and the menu shows `empty`. Place one in SidebarHeader actions
 * (side "bottom") and one in the collapsed rail's band (side "right").
 */
export function NotificationsMenu({
	items,
	empty,
	heading = "Waiting on you",
	countLabel = "waiting",
	side = "bottom",
}: NotificationsMenuProps): React.ReactNode {
	const count = items.length;
	const label =
		count === 0 ? "Notifications" : `Notifications, ${count} ${countLabel}`;
	return (
		<DropdownMenu>
			<Tooltip>
				<TooltipTrigger asChild>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={label}
							className="relative"
						>
							<Bell aria-hidden />
							{count > 0 && (
								<span
									aria-hidden
									className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-attention px-1 font-mono text-[10px] leading-none text-white tabular-nums ring-2 ring-sidebar"
								>
									{count}
								</span>
							)}
						</Button>
					</DropdownMenuTrigger>
				</TooltipTrigger>
				<TooltipContent side={side}>{label}</TooltipContent>
			</Tooltip>
			<DropdownMenuContent
				align="start"
				collisionPadding={8}
				side={side}
				className="w-72"
			>
				<DropdownMenuLabel className={cn(monoSm, "uppercase")}>
					{count === 0 ? "Notifications" : `${heading} · ${count}`}
				</DropdownMenuLabel>
				{count === 0 ? (
					<p className="px-2 pt-1 pb-2 text-2sm text-muted-foreground">
						{empty}
					</p>
				) : (
					items.map((item) => <NotificationRow key={item.id} item={item} />)
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function NotificationRow({ item }: NotificationRowProps): React.ReactNode {
	const Icon = item.icon;
	const body = (
		<>
			<Icon aria-hidden className={cn("mt-0.5", item.tone)} />
			<span className="min-w-0 flex-1">
				<span className="block truncate text-foreground">{item.title}</span>
				{item.detail && (
					<span className="block truncate text-muted-foreground">
						{item.detail}
					</span>
				)}
			</span>
		</>
	);
	if (item.href !== undefined) {
		return (
			<DropdownMenuItem asChild className="items-start">
				<a href={item.href}>{body}</a>
			</DropdownMenuItem>
		);
	}
	return (
		<DropdownMenuItem
			className="items-start"
			{...(item.onSelect === undefined ? {} : { onSelect: item.onSelect })}
		>
			{body}
		</DropdownMenuItem>
	);
}

/** One thing waiting on a person. Pass href for a link or onSelect for an action. */
export interface NotificationItem {
	readonly id: string;
	readonly icon: React.ComponentType<{
		readonly className?: string;
		readonly "aria-hidden"?: boolean;
	}>;
	/** The icon's text color class, such as "text-attention" or "text-destructive". */
	readonly tone?: string;
	readonly title: React.ReactNode;
	readonly detail?: React.ReactNode;
	readonly href?: string;
	readonly onSelect?: () => void;
}
interface NotificationsMenuProps {
	readonly items: readonly NotificationItem[];
	/** What lands here, shown while nothing is waiting. */
	readonly empty: React.ReactNode;
	/** The menu heading while items wait, before the count. */
	readonly heading?: string;
	/** Follows the count in the bell's accessible name, such as "waiting for a decision". */
	readonly countLabel?: string;
	readonly side?: "bottom" | "right";
}
interface NotificationRowProps {
	readonly item: NotificationItem;
}
