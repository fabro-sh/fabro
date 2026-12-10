import { Button } from "@lithos/ui/button";
import { DocumentTitle } from "@lithos/ui/document-title";
import { EmptyState } from "@lithos/ui/housing";
import { ItemList, ItemText } from "@lithos/ui/item-list";
import { PageTitle } from "@lithos/ui/page-title";
import { Ledger, Stamp } from "@lithos/ui/patterns";
import { runKindIcon } from "@lithos/ui/run-meta";
import { gutter, mono, stretchedLink } from "@lithos/ui/styles";
import { cn } from "@lithos/ui/utils";
import { Play } from "lucide-react";
import type { ReactNode } from "react";
import type { Run, Viewer } from "#data/live.ts";
import { useServerName } from "#data/queries.ts";
import { QuestionForm } from "#runs/question-form.tsx";
import { RunControls, runStamp } from "#runs/run-controls.tsx";

/**
 * Home (#/ and #/home): what on this server needs a person, then what is
 * running, then what finished last. A question is answered and a failed run
 * retried right in its row.
 */
export function HomePage({ runs, viewer }: HomePageProps): ReactNode {
	const serverName = useServerName();
	const current = runs.filter((run) => !run.archived);
	const waiting = current.filter((run) => run.question);
	const failed = current.filter(
		(run) => !run.question && runStamp(run).label === "Failed",
	);
	const active = current.filter(
		(run) =>
			!run.question && run.canCancel && runStamp(run).label === "Running",
	);
	const finished = current
		.filter((run) => runStamp(run).label === "Succeeded")
		.slice(0, 5);
	const needsYou = [...waiting, ...failed];

	return (
		<div className={cn(gutter, "space-y-10 py-8")}>
			<DocumentTitle parts={["Home"]} />
			<PageTitle
				title={`Welcome, ${viewer.name}`}
				description={`${serverName} · ${current.length} runs`}
				actions={
					<Button asChild size="page" variant="primary">
						<a href="#/start">
							<Play aria-hidden />
							Start
						</a>
					</Button>
				}
			/>

			<Ledger title="Needs you" aside={<Count n={needsYou.length} />}>
				{needsYou.length === 0 ? (
					<EmptyState label="All clear">
						No run is waiting on an answer, and none has failed.
					</EmptyState>
				) : (
					<ItemList>
						{needsYou.map((run) => (
							<li key={run.id} className="space-y-3 px-4 py-3">
								<RunLine run={run}>
									{!run.question && <RunControls run={run} />}
								</RunLine>
								{run.question && (
									<div className="space-y-2 pl-7">
										<p className="text-2sm">{run.question.text}</p>
										<QuestionForm run={run} question={run.question} compact />
									</div>
								)}
								{!run.question && (
									<p
										className={cn(mono, "truncate pl-7 text-muted-foreground")}
									>
										{run.lifecycle === "dead"
											? "The run stopped responding."
											: "The run failed."}
									</p>
								)}
							</li>
						))}
					</ItemList>
				)}
			</Ledger>

			<Ledger title="Running" aside={<Count n={active.length} />}>
				{active.length === 0 ? (
					<EmptyState label="Idle">
						Nothing is running on this server.
					</EmptyState>
				) : (
					<ItemList>
						{active.map((run) => (
							<li key={run.id} className="px-4 py-3">
								<RunLine run={run} />
							</li>
						))}
					</ItemList>
				)}
			</Ledger>

			{finished.length > 0 && (
				<Ledger title="Recently finished">
					<ItemList>
						{finished.map((run) => (
							<li key={run.id} className="px-4 py-3">
								<RunLine run={run} />
							</li>
						))}
					</ItemList>
				</Ledger>
			)}
		</div>
	);
}

/** A run's line in a ledger: its kind, name and project, stamp, and any controls. */
function RunLine({ run, step, children }: RunLineProps): ReactNode {
	const KindIcon = runKindIcon[run.kind];
	return (
		<div className="relative flex items-center gap-4">
			<KindIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
			<ItemText
				title={
					<a href={`#/runs/${run.id}`} className={stretchedLink}>
						{run.name}
					</a>
				}
				description={[run.summary.project, step, run.summary.lastEvent]
					.filter(Boolean)
					.join(" · ")}
			/>
			<Stamp {...runStamp(run)} />
			{children && <span className="relative z-10">{children}</span>}
		</div>
	);
}

function Count({ n }: { readonly n: number }): ReactNode {
	return <span className={cn(mono, "text-muted-foreground")}>{n}</span>;
}

interface HomePageProps {
	readonly runs: readonly Run[];
	readonly viewer: Viewer;
}
interface RunLineProps {
	readonly run: Run;
	readonly step?: string | undefined;
	readonly children?: ReactNode;
}
