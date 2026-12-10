import { Button } from "@lithos/ui/button";
import { DocumentTitle } from "@lithos/ui/document-title";
import { Fact, FactList } from "@lithos/ui/fact-list";
import type { HashTabs } from "@lithos/ui/hash-route";
import { hashTabHref, useHashTab } from "@lithos/ui/hash-route";
import { EmptyState } from "@lithos/ui/housing";
import { ItemList } from "@lithos/ui/item-list";
import { Letterhead, MetaBand, MetaItem } from "@lithos/ui/letterhead";
import { Ledger } from "@lithos/ui/patterns";
import { RunGraph } from "@lithos/ui/run-graph";
import type { RunListSortDir, RunListSortKey } from "@lithos/ui/run-list";
import {
	compareRunListRows,
	RunListHeader,
	RunListRow,
	runListColumns,
} from "@lithos/ui/run-list";
import { gutter } from "@lithos/ui/styles";
import { TabBand, TabCount, tabPanelProps } from "@lithos/ui/tab-band";
import { cn } from "@lithos/ui/utils";
import { FileCode2, FolderGit2, Play } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import type { FabroWorkflow, Run } from "#data/live.ts";
import { useWorkflowDefinition } from "#data/queries.ts";
import { buildRow } from "#runs/runs-page.tsx";
import { WorkflowTile } from "#workflows/workflows-page.tsx";

type Tab = "Overview" | "Runs";

const crumbs = [{ label: "Workflows", href: "#/workflows" }];
// One workflow's runs: the Workflow column says nothing, and runs have no plan.
const columns = runListColumns.filter(
	(c) => c.key !== "workflow" && c.key !== "progress",
);

/**
 * A workflow's page (#/workflows/:id and #/workflows/:id/runs): its graph as
 * written, its inputs and figures, and its runs. Start opens START on it.
 * Its description, graph, and inputs are its newest run's, read on opening.
 */
export function WorkflowPage({ workflow, runs }: WorkflowPageProps): ReactNode {
	const tabs: HashTabs<Tab> = {
		base: `#/workflows/${workflow.id}`,
		tabs: ["Overview", "Runs"],
	};
	const tab = useHashTab(tabs);
	const [sortKey, setSortKey] = useState<RunListSortKey>("recency");
	const [sortDir, setSortDir] = useState<RunListSortDir>("asc");
	const definition = useWorkflowDefinition(workflow);
	const rows = useMemo(
		() =>
			runs
				.filter((run) => !run.archived && run.summary.workflow === workflow.id)
				.map(buildRow),
		[runs, workflow.id],
	);
	const sorted = [...rows].sort((a, b) =>
		compareRunListRows(a, b, sortKey, sortDir),
	);

	return (
		<div>
			<DocumentTitle parts={[workflow.title]} />
			<Letterhead
				crumbs={crumbs}
				title={workflow.title}
				lead={<WorkflowTile workflow={workflow} className="size-6" />}
				actions={
					<Button asChild variant="primary">
						<a href={`#/start/${workflow.id}`}>
							<Play aria-hidden className="size-3" />
							Start
						</a>
					</Button>
				}
			>
				<MetaBand>
					<MetaItem icon={FolderGit2}>
						{workflow.repos.join(", ") || "—"}
					</MetaItem>
					<MetaItem icon={FileCode2}>{workflow.path}</MetaItem>
				</MetaBand>
				<TabBand
					tabs={tabs.tabs}
					value={tab}
					href={(t) => hashTabHref(tabs, t)}
					idPrefix="workflow"
					label="Workflow views"
					badge={(t) =>
						t === "Runs" ? <TabCount count={rows.length} /> : null
					}
				/>
			</Letterhead>
			<div {...tabPanelProps("workflow", tab)} className={cn(gutter, "py-8")}>
				{tab === "Overview" ? (
					<div className="space-y-10">
						{!definition.data ? (
							<EmptyState
								label={definition.error ? "Could not load" : "Loading"}
							>
								{definition.error ? String(definition.error) : undefined}
							</EmptyState>
						) : (
							<>
								<p className="max-w-prose text-muted-foreground">
									{definition.data.description}
								</p>
								<div className="h-80 overflow-hidden border-y border-border bg-card">
									<RunGraph
										detail={definition.data.blueprint}
										navigator="hover"
										onOpenStep={() => undefined}
									/>
								</div>
							</>
						)}
						<div className="grid gap-10 md:grid-cols-2">
							<Ledger title="Inputs">
								{!definition.data ? null : definition.data.inputs.length ===
									0 ? (
									<p className="text-2sm text-muted-foreground">
										This workflow takes no inputs.
									</p>
								) : (
									<FactList>
										{definition.data.inputs.map((input) => (
											<Fact
												key={input.name}
												term={input.name}
												className="font-mono"
											>
												{input.value}
											</Fact>
										))}
									</FactList>
								)}
							</Ledger>
							<Ledger title="Figures">
								<FactList layout="leader">
									<Fact term="Runs in the last 7 days">{workflow.runs7d}</Fact>
									<Fact term="Pass rate">{workflow.passRate}</Fact>
									<Fact term="Median duration">{workflow.medianDuration}</Fact>
									<Fact term="Last run">{workflow.lastRun}</Fact>
								</FactList>
							</Ledger>
						</div>
					</div>
				) : rows.length === 0 ? (
					<EmptyState label="No runs">
						This workflow has no runs that are not archived.
					</EmptyState>
				) : (
					<>
						<RunListHeader
							columns={columns}
							sortKey={sortKey}
							sortDir={sortDir}
							onSort={(key) => {
								if (key === sortKey)
									setSortDir((d) => (d === "asc" ? "desc" : "asc"));
								else {
									setSortKey(key);
									setSortDir("asc");
								}
							}}
						/>
						<ItemList className="mt-1">
							{sorted.map((row) => (
								<RunListRow
									key={row.run.id}
									row={row}
									showWorkflow={false}
									showProgress={false}
								/>
							))}
						</ItemList>
					</>
				)}
			</div>
		</div>
	);
}

interface WorkflowPageProps {
	readonly workflow: FabroWorkflow;
	readonly runs: readonly Run[];
}
