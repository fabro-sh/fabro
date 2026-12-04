import { ResultAsync } from "neverthrow";

interface ClipboardError {
	readonly type: "clipboard-unavailable";
	readonly message: string;
}

export function copyText(text: string): ResultAsync<void, ClipboardError> {
	return ResultAsync.fromThrowable(
		async () => navigator.clipboard.writeText(text),
		(error: unknown): ClipboardError => ({
			type: "clipboard-unavailable",
			message: String(error),
		}),
	)();
}
