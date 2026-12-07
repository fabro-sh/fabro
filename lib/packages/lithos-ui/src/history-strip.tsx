"use client";

import { CircleCheck, CircleX } from "lucide-react";
import type * as React from "react";
import { useRef, useState } from "react";
import { monoSm } from "./styles.ts";
import { cn } from "./utils.ts";

/** One outcome in a HistoryStrip, oldest first in the list. */
export interface HistoryStripItem {
	/** A stable identity, such as a run id. */
	readonly id: string;
	readonly ok: boolean;
	/** Bar height, scaled to the largest value in the strip, such as a duration. */
	readonly value: number;
	/** The bar's accessible name, with the outcome and any figures it carries. */
	readonly label: string;
	/** The hover card's title, such as the run's name. */
	readonly title: string;
	/** When it happened, such as "2h ago". The newest bar shows "latest". */
	readonly when: string;
	/** A mono line under the title, such as duration and cost. */
	readonly detail?: string;
	/** Where the bar leads, such as the run it stands for. */
	readonly href: string;
}

/** Strip geometry: bar width and pitch in px, right-aligned so recency lines up. */
export interface StripGeometry {
	readonly bars: number;
	readonly barWidth: number;
	readonly pitch: number;
	readonly height: number;
	/** keep the hover card inside the strip's own width (for narrow columns) */
	readonly cardWithin?: boolean;
	/** where the hover card opens; below when the strip sits near a scroller's top */
	readonly cardSide?: "top" | "bottom";
}

/** An index row's strip: 7px bars on a 10px pitch, 12 outcomes. */
export const indexStrip: StripGeometry = {
	bars: 12,
	barWidth: 7,
	pitch: 10,
	height: 28,
};

/** A sidebar's strip: 14px bars on a 22px pitch, 10 outcomes, card clamped to the column. */
export const asideStrip: StripGeometry = {
	bars: 10,
	barWidth: 14,
	pitch: 22,
	height: 56,
	cardWithin: true,
	cardSide: "bottom",
};

export function stripWidth(g: StripGeometry): number {
	return g.bars * g.pitch - (g.pitch - g.barWidth);
}

const CARD_W = 224;

/** The words for a passed and a failed item in the hover card. */
export interface HistoryOutcomes {
	readonly ok: string;
	readonly failed: string;
}

const defaultOutcomes: HistoryOutcomes = { ok: "Passed", failed: "Failed" };

/** The hovered bar as a popover card: a floating Sheet per the system's
    popover grammar, carrying the outcome, recency, title, and detail. */
function HistoryCard({
	left,
	width,
	centered,
	side,
	item,
	latest,
	outcomes,
}: HistoryCardProps): React.ReactNode {
	const StatusIcon = item.ok ? CircleCheck : CircleX;
	return (
		<div
			className={cn(
				"pointer-events-none absolute z-10 rounded-lg border border-border bg-popover p-3 shadow-md ring-1 ring-foreground/10 duration-100 ease-out animate-in fade-in",
				side === "top"
					? "-top-1.5 -translate-y-full"
					: "-bottom-1.5 translate-y-full",
				centered && "-translate-x-1/2",
			)}
			style={{ left, width }}
		>
			<div className="flex items-center justify-between gap-2">
				<span
					className={cn(
						cn(monoSm, "flex items-center gap-1.5 uppercase"),
						item.ok ? "text-muted-foreground" : "text-destructive",
					)}
				>
					<StatusIcon aria-hidden className="size-3.5" />
					{item.ok ? outcomes.ok : outcomes.failed}
				</span>
				<span className="font-mono text-[11px] text-muted-foreground tabular-nums">
					{latest ? "latest" : item.when}
				</span>
			</div>
			<p className="mt-1.5 line-clamp-2 text-2sm font-medium text-foreground">
				{item.title}
			</p>
			{item.detail && (
				<p className="mt-1 font-mono text-[11px] text-muted-foreground tabular-nums">
					{item.detail}
				</p>
			)}
		</div>
	);
}

/**
 * Recent pass/fail outcomes, newest at the right: bar height is the item's
 * value (scaled to the strip's own largest), graphite for passed and
 * destructive red for failed — a pair that stays distinct under color-vision
 * deficiency, where green and red do not. Each bar carries a hover popover card.
 * One tab stop per strip; arrow keys walk the bars.
 */
export function HistoryStrip({
	items: allItems,
	label,
	geometry = indexStrip,
	outcomes = defaultOutcomes,
	className,
}: HistoryStripProps): React.ReactNode {
	const { barWidth, pitch, height } = geometry;
	const width = stripWidth(geometry);
	const [hover, setHover] = useState<number>();
	const items = allItems.slice(-geometry.bars);
	const max = Math.max(1, ...items.map((item) => item.value));
	const xOf = (index: number) =>
		width - (items.length - index) * pitch + (pitch - barWidth);

	// One tab stop per strip: the newest bar carries the stop, arrow keys walk
	// the rest. Without this, each row costs a dozen stops on the way to the next.
	// The stop follows the bar's id, so it stays on that run as items change and
	// returns to the newest bar when that run leaves the strip.
	const [stopId, setStopId] = useState<string>();
	const stopIndex = items.findIndex((item) => item.id === stopId);
	const stop = stopIndex === -1 ? items.length - 1 : stopIndex;
	const barRefs = useRef<(HTMLAnchorElement | null)[]>([]);
	const walk = (event: React.KeyboardEvent, index: number) => {
		const delta =
			event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
		if (!delta) return;
		event.preventDefault();
		const next = Math.min(items.length - 1, Math.max(0, index + delta));
		setStopId(items[next]?.id);
		barRefs.current[next]?.focus();
	};

	// The card centers over the bar; in a narrow column it is clamped to the
	// strip's own width instead, so it never spills into a scrolling ancestor.
	const cardW = geometry.cardWithin ? width : CARD_W;
	const cardLeft = (index: number) => {
		const centre = xOf(index) + barWidth / 2;
		if (!geometry.cardWithin) return centre;
		return Math.min(Math.max(centre - cardW / 2, 0), width - cardW);
	};
	const hovered = hover === undefined ? undefined : items[hover];

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Pointer-only convenience; the contained controls and visible chart data provide the keyboard path.
		<span
			className={cn("relative block w-fit shrink-0", className)}
			onMouseLeave={() => setHover(undefined)}
		>
			{hover !== undefined && hovered && (
				<HistoryCard
					left={cardLeft(hover)}
					width={cardW}
					centered={!geometry.cardWithin}
					side={geometry.cardSide ?? "top"}
					item={hovered}
					latest={hover === items.length - 1}
					outcomes={outcomes}
				/>
			)}
			<svg
				width={width}
				height={height}
				viewBox={`0 0 ${width} ${height}`}
				className="block"
				role="img"
				aria-label={label}
			>
				{items.map((item, index) => {
					/* A failure never shrinks below legibility: failure is the thing
             the strip exists to surface, and must not hide behind a small
             value. */
					const floor = item.ok ? height / 7 : (height * 10) / 28;
					const h = Math.max(floor, Math.round((item.value / max) * height));
					const x = xOf(index);
					const bar = (
						<>
							<rect
								x={x - (pitch - barWidth) / 2}
								y={0}
								width={pitch}
								height={height}
								className={hover === index ? "fill-accent" : "fill-transparent"}
							/>
							<rect
								x={x}
								y={height - h}
								width={barWidth}
								height={h}
								rx={1}
								className={
									item.ok ? "fill-muted-foreground" : "fill-destructive"
								}
							/>
						</>
					);
					return (
						<a
							key={item.id}
							href={item.href}
							ref={(node) => {
								barRefs.current[index] = node;
							}}
							tabIndex={index === stop ? 0 : -1}
							aria-label={item.label}
							onKeyDown={(event) => walk(event, index)}
							onMouseEnter={() => setHover(index)}
							onFocus={() => setHover(index)}
							onBlur={() => setHover(undefined)}
							className="outline-none"
						>
							{bar}
						</a>
					);
				})}
			</svg>
		</span>
	);
}

interface HistoryCardProps {
	readonly left: number;
	readonly width: number;
	readonly centered: boolean;
	readonly side: "top" | "bottom";
	readonly item: HistoryStripItem;
	readonly latest: boolean;
	readonly outcomes: HistoryOutcomes;
}
interface HistoryStripProps {
	readonly items: readonly HistoryStripItem[];
	/** The chart's accessible summary, such as "Last 12 runs: 10 passed, 2 failed". */
	readonly label: string;
	readonly geometry?: StripGeometry;
	/** The hover card's outcome words; defaults to Passed and Failed. */
	readonly outcomes?: HistoryOutcomes;
	readonly className?: string;
}
