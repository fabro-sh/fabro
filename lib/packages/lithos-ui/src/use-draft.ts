import type { Dispatch, SetStateAction } from "react";
import { useState } from "react";

/** An uncommitted edit belongs to the source value or entity it started from. */
export function useDraft<T>(
	source: T,
	scope: unknown = source,
): [T, Dispatch<SetStateAction<T>>] {
	const [draft, setDraft] = useState({ scope, value: source });
	const value = Object.is(draft.scope, scope) ? draft.value : source;
	function update(next: SetStateAction<T>): void {
		setDraft((current) => {
			const previous = Object.is(current.scope, scope) ? current.value : source;
			return { scope, value: next instanceof Function ? next(previous) : next };
		});
	}
	return [value, update];
}
