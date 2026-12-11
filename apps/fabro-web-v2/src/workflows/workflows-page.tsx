import { AccentTile } from "@lithos/ui/accent-tile";
import { DocumentTitle } from "@lithos/ui/document-title";
import { HistoryStrip } from "@lithos/ui/history-strip";
import { EmptyState } from "@lithos/ui/housing";
import { ItemList, ItemRow, ItemText } from "@lithos/ui/item-list";
import { PageTitle } from "@lithos/ui/page-title";
import { gutter, mono, stretchedLink } from "@lithos/ui/styles";
import { cn } from "@lithos/ui/utils";
import { workflowIcon, workflowTint } from "@lithos/ui/workflow-meta";
import type { ReactNode } from "react";
import type { FabroWorkflow } from "#data/live.ts";

/**
 * The Workflows index (#/workflows): every workflow this server has run,
 * most-run first, each with its recent outcomes and pass rate.
 */
export function WorkflowsPage({ workflows }: WorkflowsPageProps): ReactNode {
	return (
		<div className={cn(gutter, "py-8")}>
			<DocumentTitle parts={["Workflows"]} />
			<PageTitle
				title="Workflows"
				description="The workflows this server has run, read from their runs."
			/>
			{workflows.length === 0 ? (
				<EmptyState label="No workflows" className="mt-8">
					Run a workflow with fabro run, and it appears here.
				</EmptyState>
			) : (
				<ItemList className="mt-8">
					{workflows.map((workflow) => (
						<WorkflowRow key={workflow.id} workflow={workflow} />
					))}
				</ItemList>
			)}
		</div>
	);
}

/** A workflow's tile: its glyph on its own tint. */
export function WorkflowTile({
	workflow,
	className,
}: {
	readonly workflow: FabroWorkflow;
	readonly className?: string;
}): ReactNode {
	return (
		<AccentTile
			tint={workflowTint[workflow.icon]}
			icon={workflowIcon[workflow.icon]}
			className={className ?? "size-8"}
		/>
	);
}

function WorkflowRow({
	workflow,
}: {
	readonly workflow: FabroWorkflow;
}): ReactNode {
	const passed = workflow.history.filter((item) => item.ok).length;
	return (
		<ItemRow className="relative">
			<WorkflowTile workflow={workflow} />
			<ItemText
				title={
					<a href={`#/workflows/${workflow.id}`} className={stretchedLink}>
						{workflow.title}
					</a>
				}
				description={workflow.goal}
			/>
			<HistoryStrip
				items={workflow.history.slice(-12)}
				label={`Last ${workflow.history.length} finished runs: ${passed} passed, ${workflow.history.length - passed} failed`}
				className="relative z-10 max-md:hidden"
			/>
			<span
				className={cn(mono, "w-20 shrink-0 text-right text-muted-foreground")}
				title="Pass rate"
			>
				{workflow.passRate}
			</span>
			<span
				className={cn(
					mono,
					"w-20 shrink-0 text-right text-muted-foreground max-lg:hidden",
				)}
				title="Last run"
			>
				{workflow.lastRun}
			</span>
		</ItemRow>
	);
}

interface WorkflowsPageProps {
	readonly workflows: readonly FabroWorkflow[];
}
