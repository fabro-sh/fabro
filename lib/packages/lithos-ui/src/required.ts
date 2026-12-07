/** Check an invariant in seeded data or a bounded indexed operation. */
export function required<T>(value: T | null | undefined, context: string): T {
	if (value === undefined || value === null) {
		throw new Error(`Missing required value: ${context}`);
	}
	return value;
}
