import { Button } from "@lithos/ui/button";
import { CheckToggle } from "@lithos/ui/check-toggle";
import { Textarea } from "@lithos/ui/textarea";
import { cn } from "@lithos/ui/utils";
import type { SubmitAnswerRequest } from "@qltysh/fabro-api-client";
import { Check, Send, X } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { answerQuestion } from "#data/actions.ts";
import type { OpenQuestion, Run } from "#data/live.ts";

/**
 * The controls that answer a run's open question, in the answer shapes its
 * type accepts: Yes and No, one button per option, checkboxes for several
 * options, and a text field where the question takes free text. Answering
 * posts to the server and reloads the page.
 */
export function QuestionForm({
	run,
	question,
	compact = false,
}: QuestionFormProps): ReactNode {
	const [busy, setBusy] = useState(false);
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
	const [text, setText] = useState("");
	const size = compact ? "sm" : "default";

	const answer = (value: SubmitAnswerRequest) => {
		setBusy(true);
		void answerQuestion(run, question, value).finally(() => setBusy(false));
	};
	const submitText = (event: FormEvent) => {
		event.preventDefault();
		if (text.trim()) answer({ kind: "text", text: text.trim() });
	};

	const yesNo = question.type === "yes_no" || question.type === "confirmation";
	const multi = question.type === "multi_select";
	const single = !yesNo && !multi && question.options.length > 0;

	return (
		<div className={cn("flex flex-col gap-3", compact && "gap-2")}>
			{yesNo && (
				<div className="flex flex-wrap items-center gap-2">
					<Button
						variant="primary"
						size={size}
						disabled={busy}
						onClick={() => answer({ kind: "yes" })}
					>
						<Check aria-hidden className="size-3" />
						{question.type === "confirmation" ? "Confirm" : "Yes"}
					</Button>
					<Button
						variant="outline"
						size={size}
						disabled={busy}
						onClick={() => answer({ kind: "no" })}
					>
						<X aria-hidden />
						No
					</Button>
				</div>
			)}
			{single && (
				<div className="flex flex-wrap items-center gap-2">
					{question.options.map((option, index) => (
						<Button
							key={option.key}
							variant={index === 0 ? "primary" : "outline"}
							size={size}
							disabled={busy}
							onClick={() =>
								answer({ kind: "selected", option_key: option.key })
							}
						>
							{option.label}
						</Button>
					))}
				</div>
			)}
			{multi && (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					{question.options.map((option) => (
						<CheckToggle
							key={option.key}
							checked={picked.has(option.key)}
							onChange={(checked) => {
								const next = new Set(picked);
								if (checked) next.add(option.key);
								else next.delete(option.key);
								setPicked(next);
							}}
						>
							{option.label}
						</CheckToggle>
					))}
					<Button
						variant="primary"
						size={size}
						disabled={busy || picked.size === 0}
						onClick={() =>
							answer({ kind: "multi_selected", option_keys: [...picked] })
						}
					>
						<Check aria-hidden className="size-3" />
						Submit
					</Button>
				</div>
			)}
			{question.allowFreeform && (
				<form onSubmit={submitText} className="flex items-start gap-2">
					<Textarea
						variant="field"
						rows={compact ? 1 : 2}
						value={text}
						onChange={(event) => setText(event.target.value)}
						aria-label="Your answer"
						placeholder="Answer in your own words"
						className="min-w-0 flex-1"
					/>
					<Button
						type="submit"
						variant={single || yesNo || multi ? "outline" : "primary"}
						size={size}
						disabled={busy || text.trim() === ""}
					>
						<Send aria-hidden />
						Send
					</Button>
				</form>
			)}
		</div>
	);
}

interface QuestionFormProps {
	readonly run: Run;
	readonly question: OpenQuestion;
	/** the docket row's smaller controls */
	readonly compact?: boolean;
}
