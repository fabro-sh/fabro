import {
	AppShell,
	MobileHeader,
	MobileRailBackdrop,
	useMobileRail,
} from "@lithos/ui/app-shell";
import {
	CommandGroup,
	CommandItem,
	CommandPages,
	CommandSeparator,
	SearchDialog,
	useCommandShortcut,
} from "@lithos/ui/command";
import { EmptyPage, NotAvailablePage } from "@lithos/ui/empty-page";
import { routeFromHash, useHash } from "@lithos/ui/hash-route";
import { ProductMark } from "@lithos/ui/product-marks";
import { runKindIcon } from "@lithos/ui/run-meta";
import { workflowIcon } from "@lithos/ui/workflow-meta";
import { Play, Radar, Workflow as WorkflowIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { SWRConfig } from "swr";
import type { Viewer } from "#data/live.ts";
import { toWorkflows, Unauthorized } from "#data/live.ts";
import { useRuns, useServerName } from "#data/queries.ts";
import { HomePage } from "#home/home-page.tsx";
import { RunPage } from "#runs/run-page.tsx";
import { RunsPage } from "#runs/runs-page.tsx";
import { AppSidebar } from "#shell/app-sidebar.tsx";
import { allPages, routes, startPage } from "#shell/pages.ts";
import { StartPage } from "#start/start-page.tsx";
import { WorkflowPage } from "#workflows/workflow-page.tsx";
import { WorkflowsPage } from "#workflows/workflows-page.tsx";

// A session that ends while the app is open reloads it onto the sign-in page.
const swrConfig = {
	onError: (error: unknown) => {
		if (error instanceof Unauthorized) window.location.reload();
	},
};

export function App({ viewer }: AppProps): ReactNode {
	return (
		<SWRConfig value={swrConfig}>
			<Shell viewer={viewer} />
		</SWRConfig>
	);
}

/** The rail and ⌘K paint at once; the page waits on the runs it lists. */
function Shell({ viewer }: AppProps): ReactNode {
	const { data: runs, error } = useRuns(viewer);
	const workflows = useMemo(() => toWorkflows(runs ?? []), [runs]);
	const serverName = useServerName();
	// Home is the first page: #/ and anything unknown land there.
	const hash = useHash();
	const route = routeFromHash(hash, routes, "home");
	// #/runs/:id names one run; its tabs and Pair nest beneath it.
	const runId = hash.match(/^#\/runs\/([^/?]+)/)?.[1];
	const run = runs?.find((r) => r.id === runId);
	const pairing = /^#\/runs\/[^/]+\/pair$/.test(hash);
	// #/workflows/:id names one workflow; its tabs nest beneath it.
	const workflowId = hash.match(/^#\/workflows\/([^/?]+)/)?.[1];
	const workflow = workflows.find((w) => w.id === workflowId);
	// #/start/:workflowId selects a workflow on START.
	const startSegment = hash.match(/^#\/start\/([^/?]+)/)?.[1] ?? null;
	const [collapsed, setCollapsed] = useState(false);
	const rail = useMobileRail();
	const [searchOpen, setSearchOpen] = useState(false);
	const title = allPages.find((page) => page.route === route)?.label ?? "";

	useCommandShortcut(() => setSearchOpen((open) => !open));
	const go = (href: string) => {
		window.location.hash = href;
		setSearchOpen(false);
	};
	return (
		<AppShell
			sidebar={
				<>
					<MobileRailBackdrop
						open={rail.open}
						onClose={() => rail.setOpen(false)}
					/>
					<AppSidebar
						viewer={viewer}
						runs={runs ?? []}
						serverName={serverName}
						route={route}
						activeRunId={run?.id ?? null}
						collapsed={collapsed && rail.isDesktop}
						className={rail.railClassName}
						onToggleCollapsed={() => setCollapsed((value) => !value)}
						onOpenSearch={() => setSearchOpen(true)}
					/>
				</>
			}
			header={
				<MobileHeader
					menuOpen={rail.open}
					onToggleMenu={() => rail.setOpen((open) => !open)}
					mark={<ProductMark product="fabro" className="size-5" />}
					scope={serverName}
					onSearch={() => setSearchOpen(true)}
					onStart={() => go(startPage.href)}
				/>
			}
			overlay={
				<SearchDialog
					open={searchOpen}
					onOpenChange={setSearchOpen}
					description="Search runs, workflows, and pages"
					placeholder="Search runs, workflows, and pages…"
				>
					<CommandGroup heading="Actions">
						<CommandItem onSelect={() => go(startPage.href)}>
							<Play aria-hidden />
							Start
						</CommandItem>
					</CommandGroup>
					<CommandSeparator />
					<CommandPages
						pages={allPages.filter((page) => page !== startPage)}
						onSelect={go}
					/>
					<CommandSeparator />
					<CommandGroup heading="Workflows">
						{workflows.map((w) => {
							const Icon = workflowIcon[w.icon];
							return (
								<CommandItem
									key={w.id}
									value={`workflow ${w.title} ${w.id}`}
									onSelect={() => go(`#/workflows/${w.id}`)}
								>
									<Icon aria-hidden />
									{w.title}
								</CommandItem>
							);
						})}
					</CommandGroup>
					<CommandSeparator />
					<CommandGroup heading="Runs">
						{(runs ?? [])
							.filter((r) => !r.archived)
							.map((r) => {
								const Icon = runKindIcon[r.kind];
								return (
									<CommandItem
										key={r.id}
										value={`run ${r.name} ${r.id}`}
										onSelect={() => go(`#/runs/${r.id}`)}
									>
										<Icon aria-hidden />
										{r.name}
									</CommandItem>
								);
							})}
					</CommandGroup>
				</SearchDialog>
			}
			// The run page and START scroll their own panes.
			mainClassName={
				(run && !pairing) || route === "start"
					? "overflow-hidden"
					: "overflow-y-auto"
			}
		>
			{route === "insights" || route === "settings" ? (
				<NotAvailablePage key={route} title={title} />
			) : error ? (
				<EmptyPage title={title} label="Could not load runs">
					{String(error)}
				</EmptyPage>
			) : !runs ? (
				<EmptyPage title={title} label="Loading" />
			) : route === "home" ? (
				<HomePage runs={runs} viewer={viewer} />
			) : route === "start" ? (
				<StartPage segment={startSegment} workflows={workflows} />
			) : route === "workflows" ? (
				workflowId === undefined ? (
					<WorkflowsPage workflows={workflows} />
				) : workflow ? (
					<WorkflowPage key={workflow.id} workflow={workflow} runs={runs} />
				) : (
					<EmptyPage
						title="Workflow"
						label="Not found"
						link={{
							href: "#/workflows",
							label: "All workflows",
							icon: WorkflowIcon,
						}}
					>
						This server has no runs of a workflow named {workflowId}.
					</EmptyPage>
				)
			) : runId === undefined ? (
				<RunsPage runs={runs} />
			) : run && pairing ? (
				<NotAvailablePage key="pair" title="Pair" />
			) : run ? (
				<RunPage key={run.id} run={run} />
			) : (
				<EmptyPage
					title="Run"
					label="Not found"
					link={{ href: "#/runs", label: "All runs", icon: Radar }}
				>
					No run has the id {runId}.
				</EmptyPage>
			)}
		</AppShell>
	);
}

interface AppProps {
	readonly viewer: Viewer;
}
