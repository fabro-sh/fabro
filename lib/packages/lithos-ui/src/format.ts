// Number, money, date, and time labels in the house style: en-US digits,
// short units with no space ("12m", "1.5h"), and "ago" for the past.

/** A whole number with thousands separators: 12,480. */
export function formatInteger(value: number): string {
	return Math.round(value).toLocaleString("en-US");
}

/** A ratio from 0 to 1 as a whole percent: 0.426 → "43%". */
export function formatPercent(ratio: number): string {
	return `${Math.round(ratio * 100)}%`;
}

/**
 * Dollars. "auto" shows cents under $100 and whole dollars with thousands
 * separators from $100 up: $4.20, $1,240. "cents" and "whole" force one form.
 */
export function formatUsd(
	dollars: number,
	precision: "auto" | "cents" | "whole" = "auto",
): string {
	const cents =
		precision === "cents" || (precision === "auto" && dollars < 100);
	return cents
		? `$${dollars.toFixed(2)}`
		: `$${Math.round(dollars).toLocaleString("en-US")}`;
}

/** A calendar date, "2026-09-04", as its short month and day: "Sep 4". */
export function formatDate(isoDate: string): string {
	return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

/** Whole minutes as "12m", or "1h 12m" from an hour up. */
export function formatMinutes(minutes: number): string {
	const whole = Math.max(0, Math.floor(minutes));
	return whole >= 60
		? `${Math.floor(whole / 60)}h ${whole % 60}m`
		: `${whole}m`;
}

/** Hours as minutes under an hour, otherwise hours to one decimal: "45m", "1.5h". */
export function formatHours(hours: number): string {
	return hours < 1 ? `${Math.round(hours * 60)}m` : `${hours.toFixed(1)}h`;
}

/** A position as a fixed-width figure, such as 03 for run order or 007 for a step. */
export function formatOrdinal(position: number, digits = 2): string {
	return String(position).padStart(digits, "0");
}

/** Minutes in the past as "just now", "35m ago", "2h ago", or "3d ago". */
export function formatAgo(minutes: number): string {
	const whole = Math.max(0, Math.round(minutes));
	if (whole < 1) return "just now";
	if (whole < 60) return `${whole}m ago`;
	const hours = Math.round(whole / 60);
	return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

const unitMinutes: Readonly<Record<string, number>> = {
	s: 1 / 60,
	m: 1,
	h: 60,
	d: 1440,
	w: 10080,
};

/**
 * The minutes a relative label names, for sorting by recency: "35m ago" → 35,
 * "2h" → 120, "just now" → 0. Units are s, m, h, d, and w. Null when the
 * label names no time, so the caller decides where unknowns sort.
 */
export function parseAgo(label: string): number | null {
	if (/^\s*just now\s*$/i.test(label)) return 0;
	const match = label.match(/(\d+)\s*([smhdw])/i);
	const unit = unitMinutes[match?.[2]?.toLowerCase() ?? ""];
	return match && unit !== undefined ? Number(match[1]) * unit : null;
}
