import { Action } from "@lithos/ui/action";
import { Button } from "@lithos/ui/button";
import { DocumentTitle } from "@lithos/ui/document-title";
import { EmptyState, Notice } from "@lithos/ui/housing";
import { Input } from "@lithos/ui/input";
import { Letterhead, MetaBand, MetaItem } from "@lithos/ui/letterhead";
import { band, folioLabel, mono } from "@lithos/ui/styles";
import { cn } from "@lithos/ui/utils";
import { FolderGit2, Info, Play } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { startWorkflow } from "#data/actions.ts";
import type { FabroWorkflow, WorkflowDefinition } from "#data/live.ts";
import { useWorkflowDefinition } from "#data/queries.ts";
import { WorkflowTile } from "#workflows/workflows-page.tsx";

/**
 * START (#/start and #/start/:workflowId): the workflows this server can run
 * beside the selected one's form. Its inputs start at the values its newest
 * run used; Start runs it and opens the new run.
 */
export function StartPage({ segment, workflows }: StartPageProps): ReactNode {
	const workflow =
		workflows.find((w) => w.id === segment) ?? workflows[0] ?? null;
	return (
		<div className="flex h-full min-h-0">
			<DocumentTitle parts={workflow ? [workflow.title, "Start"] : ["Start"]} />
			<nav
				aria-label="Workflows"
				className="w-72 shrink-0 overflow-y-auto border-r border-border bg-card max-md:hidden"
			>
				<h2 className={cn(folioLabel, band, "flex items-center px-4")}>
					Start a workflow
				</h2>
				<ul>
					{workflows.map((w) => (
						<li key={w.id}>
							<Action
								type="button"
								aria-current={w.id === workflow?.id ? "page" : undefined}
								onClick={() => {
									window.location.hash = `#/start/${w.id}`;
								}}
								className={cn(
									"flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-accent/60",
									w.id === workflow?.id && "bg-accent",
								)}
							>
								<WorkflowTile workflow={w} className="size-6" />
								<span className="min-w-0 truncate text-2sm font-medium">
									{w.title}
								</span>
							</Action>
						</li>
					))}
				</ul>
			</nav>
			<div className="min-w-0 flex-1 overflow-y-auto">
				{workflow ? (
					<StartForm key={workflow.id} workflow={workflow} />
				) : (
					<div className="p-10">
						<EmptyState label="Nothing to start">
							This server has no runs yet, so it knows no workflows. Run one
							with fabro run first.
						</EmptyState>
					</div>
				)}
			</div>
		</div>
	);
}

/** The selected workflow's form, once its newest run's inputs load. */
function StartForm({ workflow }: StartFormProps): ReactNode {
	const definition = useWorkflowDefinition(workflow);
	return definition.data ? (
		<StartFields workflow={workflow} definition={definition.data} />
	) : (
		<div className="p-10">
			<EmptyState label={definition.error ? "Could not load" : "Loading"}>
				{definition.error ? String(definition.error) : undefined}
			</EmptyState>
		</div>
	);
}

function StartFields({ workflow, definition }: StartFieldsProps): ReactNode {
	const [values, setValues] = useState<Readonly<Record<string, string>>>(() =>
		Object.fromEntries(
			definition.inputs.map((input) => [input.name, input.value]),
		),
	);
	const [busy, setBusy] = useState(false);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		void startWorkflow(workflow, values).finally(() => setBusy(false));
	};
	return (
		<form onSubmit={submit}>
			<Letterhead
				crumbs={[{ label: "Start", href: "#/start" }]}
				title={workflow.title}
				lead={<WorkflowTile workflow={workflow} className="size-6" />}
				actions={
					<Button type="submit" variant="primary" disabled={busy}>
						<Play aria-hidden className="size-3" />
						Start
					</Button>
				}
			>
				<MetaBand>
					<MetaItem icon={FolderGit2}>
						{workflow.repos.join(", ") || "—"}
					</MetaItem>
					<MetaItem>{workflow.path}</MetaItem>
				</MetaBand>
			</Letterhead>
			<div className="mx-auto max-w-3xl space-y-8 px-6 py-8 md:px-10">
				<p className="text-muted-foreground">{definition.description}</p>
				<Notice icon={Info}>
					The run uses the workflow definition and repository of this workflow's
					newest run.
				</Notice>
				<fieldset className="space-y-4">
					<legend className={cn(folioLabel, "mb-3")}>Inputs</legend>
					{definition.inputs.length === 0 && (
						<p className="text-2sm text-muted-foreground">
							This workflow takes no inputs.
						</p>
					)}
					{definition.inputs.map((input) => (
						<div key={input.name} className="flex items-center gap-4">
							<label
								htmlFor={`input-${input.name}`}
								className={cn(mono, "w-40 shrink-0 text-foreground")}
							>
								{input.name}
							</label>
							<Input
								id={`input-${input.name}`}
								variant="field"
								className="min-w-0 flex-1 font-mono"
								value={values[input.name] ?? ""}
								onChange={(event) =>
									setValues({ ...values, [input.name]: event.target.value })
								}
							/>
						</div>
					))}
				</fieldset>
			</div>
		</form>
	);
}

interface StartPageProps {
	/** the path after #/start */
	readonly segment: string | null;
	readonly workflows: readonly FabroWorkflow[];
}
interface StartFormProps {
	readonly workflow: FabroWorkflow;
}
interface StartFieldsProps {
	readonly workflow: FabroWorkflow;
	readonly definition: WorkflowDefinition;
}
