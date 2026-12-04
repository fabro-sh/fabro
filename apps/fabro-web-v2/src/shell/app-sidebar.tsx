import { AccentTile } from "@lithos/ui/accent-tile";
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
} from "@lithos/ui/dropdown-menu";
import type { NotificationItem } from "@lithos/ui/notifications-menu";
import { NotificationsMenu } from "@lithos/ui/notifications-menu";
import {
	ProductLockup,
	ProductMark,
	productTints,
} from "@lithos/ui/product-marks";
import {
	Sidebar,
	SidebarBrand,
	SidebarCollapseButton,
	SidebarContent,
	SidebarFooter,
	SidebarHeader,
	SidebarNav,
	SidebarNavItem,
	SidebarSearch,
	SidebarSection,
	SidebarStartButton,
	SidebarSwitcher,
	SidebarUser,
} from "@lithos/ui/sidebar";
import type { SidebarRun } from "@lithos/ui/sidebar-runs";
import { SidebarRunGroups } from "@lithos/ui/sidebar-runs";
import { folioSm } from "@lithos/ui/styles";
import { cn } from "@lithos/ui/utils";
import type { LucideIcon } from "lucide-react";
import {
	CircleX,
	Factory as FactoryIcon,
	LayoutDashboard,
	LogOut,
	MessageCircleQuestion,
	Settings,
} from "lucide-react";
import type { ReactNode } from "react";
import { signOut } from "#data/actions.ts";
import type { Notification } from "#data/live.ts";
import { live } from "#data/live.ts";
import type { Route } from "#shell/pages.ts";
import { mainPages, settingsPage, startPage } from "#shell/pages.ts";

const openSettings = () => {
	window.location.hash = settingsPage.href;
};

const kindMarks: Readonly<
	Record<
		Notification["kind"],
		{ readonly icon: LucideIcon; readonly tone: string }
	>
> = {
	question: { icon: MessageCircleQuestion, tone: "text-attention" },
	failed: { icon: CircleX, tone: "text-destructive" },
};

/** The runs the rail lists: every unarchived run, by its rail status. */
function railRuns(): readonly SidebarRun[] {
	return live().runs.flatMap((run) =>
		run.status === undefined ? [] : [{ ...run, status: run.status }],
	);
}

function Notifications({ side }: NotificationsProps): ReactNode {
	const items: readonly NotificationItem[] = live().notifications.map(
		(item) => ({ ...item, ...kindMarks[item.kind] }),
	);
	return (
		<NotificationsMenu
			items={items}
			side={side}
			empty="Nothing yet. Runs waiting on an answer and failed runs land here."
		/>
	);
}

export function AppSidebar({
	route,
	activeRunId,
	collapsed,
	onToggleCollapsed,
	onOpenSearch,
	className,
}: AppSidebarProps): ReactNode {
	const { server, viewer } = live();
	return (
		<Sidebar
			collapsed={collapsed}
			{...(className === undefined ? {} : { className })}
		>
			<SidebarHeader
				actions={
					<>
						<Notifications side="bottom" />
						<SidebarCollapseButton onToggle={onToggleCollapsed} />
					</>
				}
			>
				<SidebarBrand
					href="#/"
					label="Fabro home"
					mark={
						collapsed ? (
							<ProductMark product="fabro" className="size-5" />
						) : (
							<ProductLockup product="fabro" />
						)
					}
				/>
			</SidebarHeader>

			{collapsed ? (
				<SidebarSection>
					<SidebarCollapseButton onToggle={onToggleCollapsed} />
					<Notifications side="right" />
				</SidebarSection>
			) : (
				<SidebarSwitcher
					icon={
						<AccentTile
							tint={productTints.fabro}
							icon={FactoryIcon}
							className="size-5"
						/>
					}
					label={server.name}
					menuLabel={<span className={cn(folioSm, "block")}>Server</span>}
				>
					<DropdownMenuItem asChild>
						<a href="/">
							<LayoutDashboard aria-hidden />
							Open the current web UI
						</a>
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={openSettings}>
						<Settings aria-hidden />
						Settings
					</DropdownMenuItem>
				</SidebarSwitcher>
			)}

			<SidebarSearch
				onOpen={onOpenSearch}
				leading={
					<SidebarStartButton
						onStart={() => {
							window.location.hash = startPage.href;
						}}
					/>
				}
			/>

			<SidebarNav label="Main">
				{mainPages.map((page) => (
					<SidebarNavItem
						key={page.route}
						label={page.label}
						icon={page.icon}
						href={page.href}
						current={route === page.route}
					/>
				))}
			</SidebarNav>

			{/* Runs by status. More opens the Runs index. */}
			<SidebarContent className="pb-3">
				<SidebarRunGroups
					runs={railRuns()}
					activeRunId={activeRunId}
					onMore={() => {
						window.location.hash = "#/runs";
					}}
				/>
			</SidebarContent>

			<SidebarFooter>
				<SidebarUser
					name={viewer.name}
					initials={viewer.initials}
					{...(viewer.avatar === undefined ? {} : { avatar: viewer.avatar })}
					detail={viewer.email}
				>
					<DropdownMenuItem onSelect={openSettings}>
						<Settings aria-hidden />
						Settings
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={() => void signOut()}>
						<LogOut aria-hidden />
						Sign out
					</DropdownMenuItem>
				</SidebarUser>
			</SidebarFooter>
		</Sidebar>
	);
}

interface NotificationsProps {
	readonly side: "bottom" | "right";
}
interface AppSidebarProps {
	readonly route: Route;
	/** the run open in the page, marked in the rail */
	readonly activeRunId: string | null;
	readonly collapsed: boolean;
	readonly onToggleCollapsed: () => void;
	readonly onOpenSearch: () => void;
	/** places the rail, such as a drawer on small screens */
	readonly className?: string;
}
