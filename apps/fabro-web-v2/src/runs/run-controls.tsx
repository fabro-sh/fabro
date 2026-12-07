import { Button } from "@lithos/ui/button";
import type { StampSpec } from "@lithos/ui/patterns";
import { InlineConfirm } from "@lithos/ui/patterns";
import {
	Ban,
	CircleCheck,
	CircleDot,
	CircleX,
	Hand,
	RotateCcw,
} from "lucide-react";
import type { ReactNode } from "react";
import { cancelRun, retryRun } from "#data/actions.ts";
import type { Run } from "#data/live.ts";

/** What a run's stamp says: its status, with a cancelled run named as such. */
export function runStamp(run: Run): StampSpec {
	if (run.reason === "cancelled")
		return { icon: Ban, label: "Cancelled", tone: "text-muted-foreground" };
	if (run.lifecycle === "succeeded")
		return { icon: CircleCheck, label: "Succeeded", tone: "text-pr-open" };
	if (run.lifecycle === "failed" || run.lifecycle === "dead")
		return { icon: CircleX, label: "Failed", tone: "text-destructive" };
	if (run.question || run.lifecycle === "blocked")
		return { icon: Hand, label: "Blocked", tone: "text-attention" };
	return { icon: CircleDot, label: "Running", tone: "text-brand-ink" };
}

/**
 * Retry for a finished run, which opens the new run; Cancel, confirmed in
 * place, for a run in flight.
 */
export function RunControls({ run, size = "sm" }: RunControlsProps): ReactNode {
	return (
		<span className="flex shrink-0 items-center gap-1.5">
			{run.canRetry && (
				<Button variant="outline" size={size} onClick={() => retryRun(run)}>
					<RotateCcw aria-hidden />
					Retry
				</Button>
			)}
			{run.canCancel && (
				<InlineConfirm
					label="Cancel run"
					question="Cancel this run?"
					onConfirm={() => void cancelRun(run)}
					size={size === "xs" ? "xs" : "sm"}
				/>
			)}
		</span>
	);
}

interface RunControlsProps {
	readonly run: Run;
	readonly size?: "xs" | "sm";
}
