import { Action } from "@lithos/ui/action";
import { Button } from "@lithos/ui/button";
import { ChangesView } from "@lithos/ui/changes-view";
import { copyText } from "@lithos/ui/clipboard";
import { diffStats, parseDiffFiles } from "@lithos/ui/diff-viewer";
import {
	DisclosureChevron,
	DisclosurePanel,
	useDisclosure,
} from "@lithos/ui/disclosure";
import { DocumentTitle } from "@lithos/ui/document-title";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@lithos/ui/dropdown-menu";
import type { HashTabs } from "@lithos/ui/hash-route";
import { hashTabHref, useHash, useHashTab } from "@lithos/ui/hash-route";
import { EmptyState, Notice } from "@lithos/ui/housing";
import { Input } from "@lithos/ui/input";
import { ItemList } from "@lithos/ui/item-list";
import { Letterhead, MetaBand, MetaItem } from "@lithos/ui/letterhead";
import { Stamp } from "@lithos/ui/patterns";
import { RunGraph } from "@lithos/ui/run-graph";
import {
	Initiator,
	RunOutputChip,
	stepKindIcon,
	stepStatusStamp,
} from "@lithos/ui/run-meta";
import type { RunStep } from "@lithos/ui/run-model";
import { mono, narrowGutter, titleType } from "@lithos/ui/styles";
import { TabBand, TabCount, tabPanelProps } from "@lithos/ui/tab-band";
import { cn } from "@lithos/ui/utils";
import {
	Clock,
	Ellipsis,
	ExternalLink,
	FolderGit2,
	Link as LinkIcon,
	MessageCircleQuestion,
	Pencil,
	Radio,
	Workflow,
} from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { renameRun } from "#data/actions.ts";
import type { Run } from "#data/live.ts";
import { useRunDetail, useRunFiles, useRunOutput } from "#data/queries.ts";
import { QuestionForm } from "#runs/question-form.tsx";
import { RunControls, runStamp } from "#runs/run-controls.tsx";

const crumbs = [{ label: "Runs", href: "#/runs" }];

type Tab = "Steps" | "Graph" | "Changes" | "Timeline";

/**
 * A run's page (#/runs/:id and its tabs): the letterhead with the run's
 * renamable title, its phase and facts, and Retry or Cancel; the open
 * question, when the run waits on one; then Steps, Graph, Changes, and
 * Timeline, each at its own URL. #/runs/:id/steps/:stepId opens one step.
 * The letterhead draws from the run's summary; the tabs wait on its stages
 * and graph, which load when the page opens, and Changes on its files, which
 * load when that tab opens.
 */
export function RunPage({ run }: RunPageProps): ReactNode {
	const tabs: HashTabs<Tab> = {
		base: `#/runs/${run.id}`,
		tabs: ["Steps", "Graph", "Changes", "Timeline"],
	};
	const tab = useHashTab(tabs);
	const hash = useHash();
	const openStepId = hash.match(/^#\/runs\/[^/]+\/steps\/([^/?]+)/)?.[1];
	const { summary } = run;
	const output = useRunOutput(run);
	const detail = useRunDetail(run);
	// Once Changes has opened, the files stay loaded for the badge.
	const [changesOpened, setChangesOpened] = useState(tab === "Changes");
	if (tab === "Changes" && !changesOpened) setChangesOpened(true);
	const files = useRunFiles(run.id, changesOpened);
	const parsed = useMemo(() => parseDiffFiles(files.data ?? []), [files.data]);
	const { additions, deletions } = diffStats(parsed);

	return (
		<div className="flex h-full min-h-0 flex-col">
			<DocumentTitle parts={[run.name]} />
			<Letterhead
				crumbs={crumbs}
				heading={<RunTitle run={run} />}
				gutter={narrowGutter}
				className="shrink-0"
				actions={
					<span className="flex items-center gap-3">
						<RunOutputChip run={{ ...run, output }} size="boxed" />
						<RunControls run={run} />
						<RunMenu run={run} />
					</span>
				}
			>
				<MetaBand
					gutter={narrowGutter}
					trailing={
						<>
							<MetaItem icon={Radio} title="Last event">
								{summary.lastEvent}
							</MetaItem>
							<MetaItem icon={Clock} title="Duration">
								{summary.duration}
							</MetaItem>
							<Initiator person={summary.startedBy} className="size-6" />
						</>
					}
				>
					<Stamp {...runStamp(run)} />
					<MetaItem icon={FolderGit2} className="text-foreground">
						{summary.project}
					</MetaItem>
					<MetaItem icon={Workflow} className="text-foreground">
						{run.workflowTitle}
					</MetaItem>
				</MetaBand>
				<TabBand
					tabs={tabs.tabs}
					value={tab}
					href={(t) => hashTabHref(tabs, t)}
					idPrefix="run"
					label="Run views"
					gutter={narrowGutter}
					badge={(t) =>
						t === "Changes" ? (
							<TabCount count={files.data?.length ?? run.changedFiles} />
						) : null
					}
				/>
			</Letterhead>

			<div
				{...tabPanelProps("run", tab)}
				className={cn(
					"min-h-0 flex-1",
					tab === "Changes" || tab === "Graph"
						? "flex flex-col"
						: "overflow-y-auto",
				)}
			>
				{tab === "Steps" && (
					<div className={cn(narrowGutter, "space-y-6 py-8")}>
						{run.question && (
							<Notice icon={MessageCircleQuestion} tone="attention">
								<div className="space-y-3">
									<p className="font-medium text-foreground">
										{run.question.text}
									</p>
									<QuestionForm run={run} question={run.question} />
								</div>
							</Notice>
						)}
						<p className="text-2sm text-muted-foreground">{run.goal}</p>
						{!detail.data ? (
							<Pending error={detail.error} />
						) : (
							<ItemList ordered>
								{detail.data.steps.map((step) => (
									<StepRow
										key={step.id}
										step={step}
										open={
											step.id === openStepId ||
											step.status === "blocked" ||
											step.status === "failed" ||
											step.status === "running"
										}
									/>
								))}
							</ItemList>
						)}
					</div>
				)}
				{tab === "Graph" &&
					(detail.data ? (
						<RunGraph
							detail={detail.data}
							onOpenStep={(stepId) => {
								window.location.hash = `#/runs/${run.id}/steps/${stepId}`;
							}}
						/>
					) : (
						<div className={cn(narrowGutter, "py-8")}>
							<Pending error={detail.error} />
						</div>
					))}
				{tab === "Changes" &&
					(!files.data ? (
						<div className={cn(narrowGutter, "py-8")}>
							<Pending error={files.error} />
						</div>
					) : parsed.length > 0 ? (
						<ChangesView
							key={run.id}
							files={parsed}
							additions={additions}
							deletions={deletions}
							className="min-h-0 flex-1"
						/>
					) : (
						<div className={cn(narrowGutter, "py-8")}>
							<EmptyState label="No changes">
								This run has not changed any files.
							</EmptyState>
						</div>
					))}
				{tab === "Timeline" && (
					<div className={cn(narrowGutter, "py-8")}>
						{!detail.data ? (
							<Pending error={detail.error} />
						) : (
							<ItemList ordered>
								{(detail.data.timeline ?? []).map((event) => (
									<li
										key={event.id}
										className="flex items-baseline gap-4 px-4 py-3"
									>
										<span
											className={cn(
												mono,
												"w-16 shrink-0 text-muted-foreground tabular-nums",
											)}
										>
											{event.at}
										</span>
										<span className="min-w-0">
											<span
												className={cn(
													"block font-medium",
													event.kind === "major" && "text-destructive",
													event.kind === "minor" && "text-attention",
												)}
											>
												{event.title}
											</span>
											<span className="block text-2sm text-muted-foreground">
												{event.description}
											</span>
										</span>
									</li>
								))}
							</ItemList>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

/** A tab's place while what it shows loads, or why it could not. */
function Pending({ error }: { readonly error: unknown }): ReactNode {
	return error ? (
		<EmptyState label="Could not load">{String(error)}</EmptyState>
	) : (
		<EmptyState label="Loading" />
	);
}

/** The run's name, renamed in place: Enter or leaving the field saves, Escape restores. */
function RunTitle({ run }: RunPageProps): ReactNode {
	const [editing, setEditing] = useState(false);
	const [value, setValue] = useState(run.name);
	const commit = () => {
		const title = value.trim();
		setEditing(false);
		if (title && title !== run.name) void renameRun(run, title);
		else setValue(run.name);
	};
	return (
		<h1 className="min-w-0 flex-1">
			{editing ? (
				<Input
					variant="inline"
					autoFocus
					value={value}
					onChange={(event) => setValue(event.target.value)}
					onFocus={(event) => event.target.select()}
					onBlur={commit}
					onKeyDown={(event) => {
						if (event.key === "Enter") commit();
						if (event.key === "Escape") {
							setValue(run.name);
							setEditing(false);
						}
					}}
					aria-label="Run name"
					className={cn(titleType, "-mx-1.5 w-full min-w-0 px-1.5 py-0.5")}
				/>
			) : (
				<Action
					type="button"
					onClick={() => setEditing(true)}
					aria-label={`Rename run: ${run.name}`}
					title="Rename"
					className="group -mx-1.5 flex max-w-full min-w-0 cursor-text items-center gap-2 rounded-sm px-1.5 py-0.5 text-left hover:bg-accent/60"
				>
					<span className={cn(titleType, "min-w-0 truncate")}>{run.name}</span>
					<Pencil
						aria-hidden
						className="size-4 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 max-md:hidden"
					/>
				</Action>
			)}
		</h1>
	);
}

/** The run's ⋯ menu: its link, and the run in the current web UI. */
function RunMenu({ run }: RunPageProps): ReactNode {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Run actions"
					className="text-muted-foreground"
				>
					<Ellipsis aria-hidden />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" collisionPadding={8} className="w-56">
				<DropdownMenuItem onSelect={() => void copyText(window.location.href)}>
					<LinkIcon aria-hidden />
					Copy link
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<a href={`/runs/${run.id}`}>
						<ExternalLink aria-hidden />
						Open in the current web UI
					</a>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** One step: its kind, name, phase, and time; its last output lines open beneath. */
function StepRow({ step, open }: StepRowProps): ReactNode {
	const disclosure = useDisclosure(open && step.detail !== undefined);
	const KindIcon = stepKindIcon[step.kind];
	const status = stepStatusStamp[step.status];
	const row = (
		<>
			<KindIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
			<span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
			<Stamp icon={status.icon} label={status.label} tone={status.className} />
			<span
				className={cn(mono, "w-14 shrink-0 text-right text-muted-foreground")}
			>
				{step.duration ?? "—"}
			</span>
		</>
	);
	return (
		<li id={`step-${step.id}`}>
			{step.detail ? (
				<Action
					type="button"
					{...disclosure.triggerProps}
					className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent/60"
				>
					{row}
					<DisclosureChevron open={disclosure.open} className="size-3.5" />
				</Action>
			) : (
				<div className="flex items-center gap-3 px-4 py-3 pr-10.5">{row}</div>
			)}
			<DisclosurePanel disclosure={disclosure} className="px-4 pb-3 pl-11">
				<pre
					className={cn(
						mono,
						"overflow-x-auto whitespace-pre-wrap rounded-sm bg-muted/50 p-3 text-foreground",
					)}
				>
					{step.detail?.join("\n")}
				</pre>
			</DisclosurePanel>
		</li>
	);
}

interface RunPageProps {
	readonly run: Run;
}
interface StepRowProps {
	readonly step: RunStep;
	readonly open: boolean;
}
