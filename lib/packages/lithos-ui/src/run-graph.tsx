"use client";

import { ArrowDown, ArrowRight, Minus, Plus, Scan } from "lucide-react";
import type * as React from "react";
import { useMemo, useRef, useState } from "react";

import { Action } from "./action.tsx";
import { Button } from "./button.tsx";
import { required } from "./required.ts";
import type {
	EdgeTone,
	GraphDirection,
	GraphEdgePath,
	GraphLayout,
} from "./run-graph-layout.ts";
import {
	chainDepth,
	clamp,
	edgeStroke,
	edgeTones,
	FIT_PADDING,
	NAV_SAFE,
	NODE_W,
	round2,
	useGraphLayout,
	useGraphLiveStepScroll,
	useGraphZoomScroll,
	ZOOM_FLOOR,
	ZOOM_MAX,
	ZOOM_MIN,
	ZOOM_STEP,
} from "./run-graph-layout.ts";
import { stepKindIcon, stepStatusStamp } from "./run-meta.tsx";
import type { RunDetail, RunGraphEdge } from "./run-model.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { useMountEffect } from "./use-mount-effect.ts";
import { cn } from "./utils.ts";

/**
 * A run's workflow as a graph: step nodes laid out by ELK, edges routed
 * between them, retry loops dashed, the live step in its phase's hue. A
 * navigator sets the reading direction, fits, and zooms. Clicking a node
 * hands its step id to onOpenStep. The run page's Graph tab, and a workflow
 * page's blueprint, both draw one.
 */
/*
 * Graph geometry. The ELK box is the whole node block — 48px chamfered face at
 * the top, two-line name below — so routed edges never cross a caption.
 */
let graphDirectionMemory: GraphDirection = "RIGHT";

export function RunGraph({
	detail,
	onOpenStep,
	navigator = "pinned",
}: RunGraphProps): React.ReactNode {
	const [direction, setDirection] = useState<GraphDirection>(
		() => graphDirectionMemory,
	);
	const [scale, setScale] = useState(1);
	const [layout, setLayout] = useState<GraphLayout>();
	const [viewport, setViewport] = useState({ width: 0, height: 0 });
	const viewportRef = useRef<HTMLDivElement | null>(null);
	const scaleRef = useRef(scale);
	const pendingScroll = useRef<
		| {
				readonly left: number;
				readonly top: number;
		  }
		| undefined
	>(undefined);
	/** Once the reader sets a zoom, a new layout keeps it instead of re-fitting. */
	const userZoomed = useRef(false);

	// A graph smaller than the viewport is centred in it rather than pinned to a
	// corner; the canvas still owns both scroll axes when it outgrows the panel.
	useMountEffect(() => {
		const node = viewportRef.current;
		if (!node) return;
		const observer = new ResizeObserver(
			([entry]) =>
				entry &&
				setViewport({
					width: entry.contentRect.width,
					height: entry.contentRect.height,
				}),
		);
		observer.observe(node);
		return () => observer.disconnect();
	});

	const liveStep = detail.steps.find(
		(s) =>
			s.status === "running" || s.status === "blocked" || s.status === "failed",
	);
	const liveId = liveStep?.id;

	// Nodes are the steps an edge names, kept in step order so ELK's model-order
	// passes read the workflow the way the trail does.
	const edges: readonly RunGraphEdge[] =
		detail.graph?.edges ??
		detail.steps.slice(1).map((step, i) => ({
			from: required(detail.steps[i], "detail.steps[i]").id,
			to: step.id,
		}));
	// The layout follows the graph's shape, not the detail object, so a refreshed
	// detail with the same steps and edges keeps the layout and the reader's
	// scroll. Nodes render from the current steps (stepById), not the model's.
	const shape = JSON.stringify([
		detail.steps.map((step) => step.id),
		edges.map((edge) => [edge.from, edge.to, edge.kind]),
	]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the graph's shape, which covers what the model reads.
	const model = useMemo(() => {
		const named = new Set(edges.flatMap((e) => [e.from, e.to]));
		const nodes = detail.steps
			.map((step, index) => ({ step, index }))
			.filter(({ step }) => named.size === 0 || named.has(step.id));
		return { edges, nodes };
	}, [shape]);

	const depth = useMemo(
		() =>
			chainDepth(
				model.nodes.map(({ step }) => step.id),
				model.edges,
			),
		[model],
	);

	// ELK re-runs only on a meaningful resize; the quantised frame keeps the
	// layout engine off the per-pixel resize path.
	const frame = useMemo(
		() => ({
			width: Math.round(viewport.width / 40) * 40,
			height: Math.max(0, Math.round((viewport.height - NAV_SAFE) / 40) * 40),
		}),
		[viewport.width, viewport.height],
	);

	useGraphLayout({ model, direction, depth, frame, setLayout });

	// Zoom keeps the viewport's centre; fit returns to the origin. Both hand the
	// scroll offsets to the commit that resizes the canvas.
	useGraphZoomScroll({ scale, scaleRef, viewportRef, pendingScroll });

	// Floor, not round: rounding up would leave the far edge outside the panel.
	const fitScale = useMemo(() => {
		if (!layout?.width || !layout.height || !viewport.width || !viewport.height)
			return 1;
		const room = Math.min(
			(viewport.width - FIT_PADDING * 2) / layout.width,
			(viewport.height - NAV_SAFE - FIT_PADDING) / layout.height,
		);
		return Math.min(
			ZOOM_MAX,
			Math.max(ZOOM_FLOOR, Math.floor(room * 100) / 100),
		);
	}, [layout, viewport]);
	const fitRef = useRef(fitScale);
	fitRef.current = fitScale;
	// The stepper stops at a legible zoom, but never above what Fit needs —
	// a button called Fit has to fit, however narrow the panel gets.
	const zoomFloor = Math.min(ZOOM_MIN, fitScale);

	// A drawing smaller than the panel is centred in it, so scroll offsets and
	// drawing coordinates differ by this much. Every scroll calculation goes
	// through it, or the view drifts a little further off every zoom step.
	const canvasOffset = (s: number) => ({
		left: Math.max(0, (viewport.width - (layout?.width ?? 0) * s) / 2),
		top:
			NAV_SAFE +
			Math.max(0, (viewport.height - NAV_SAFE - (layout?.height ?? 0) * s) / 2),
	});
	const canvasWidth = (s: number) =>
		Math.max((layout?.width ?? 0) * s, viewport.width);
	const canvasHeight = (s: number) =>
		Math.max((layout?.height ?? 0) * s + NAV_SAFE, viewport.height);
	const scrollTo = ({ node, s, left, top }: ScrollToOptions) => ({
		left: clamp({
			n: left,
			lo: 0,
			hi: Math.max(0, canvasWidth(s) - node.clientWidth),
		}),
		top: clamp({
			n: top,
			lo: 0,
			hi: Math.max(0, canvasHeight(s) - node.clientHeight),
		}),
	});

	// A new layout opens on the live node — the graph's "now" — not on the first
	// step. It opens at the scale Fit would use, so the whole drawing is there and
	// Fit moves nothing; only a drawing that will not fit above OPEN_FIT_FLOOR
	// opens cropped, rather than set the 11px captions under the type floor.
	useGraphLiveStepScroll({
		layout,
		liveId,
		viewport,
		viewportRef,
		scaleRef,
		pendingScroll,
		userZoomed,
		fitRef,
		setScale,
	});

	const zoomBy = (delta: number) => {
		// Read the ref, not the render's value, so a fast run of clicks accumulates.
		const from = scaleRef.current;
		const next = Math.min(ZOOM_MAX, Math.max(zoomFloor, round2(from + delta)));
		if (next === from) return;
		userZoomed.current = true;
		const node = viewportRef.current;
		if (node) {
			// A burst of clicks resolves against the scroll each step asked for, not
			// the one the DOM has yet to commit.
			const view = pendingScroll.current ?? {
				left: node.scrollLeft,
				top: node.scrollTop,
			};
			const was = canvasOffset(from);
			const now = canvasOffset(next);
			const cx = (view.left + node.clientWidth / 2 - was.left) / from;
			const cy = (view.top + node.clientHeight / 2 - was.top) / from;
			pendingScroll.current = scrollTo({
				node,
				s: next,
				left: cx * next - node.clientWidth / 2 + now.left,
				top: cy * next - node.clientHeight / 2 + now.top,
			});
		}
		scaleRef.current = next;
		setScale(next);
	};

	const fit = () => {
		const node = viewportRef.current;
		if (!node || !layout?.width || !layout.height) return;
		userZoomed.current = true;
		if (fitScale === scaleRef.current) {
			node.scrollLeft = 0;
			node.scrollTop = 0;
			return;
		}
		scaleRef.current = fitScale;
		pendingScroll.current = { left: 0, top: 0 };
		setScale(fitScale);
	};

	const setReadingDirection = (next: GraphDirection) => {
		graphDirectionMemory = next;
		// A turned drawing has different bounds, so it opens on its own terms again.
		userZoomed.current = false;
		setDirection(next);
	};

	const stepById = useMemo(
		() => new Map(detail.steps.map((s) => [s.id, s])),
		[detail.steps],
	);
	const edgeTone = (edge: GraphEdgePath): EdgeTone => {
		// Every line entering the live step carries the phase, retries included: the
		// running node's second inbound path is work in flight too. A fold return is
		// an ordinary edge and takes the tone its two ends earn.
		if (liveStep && edge.to === liveId)
			return liveStep.status === "blocked"
				? "attention"
				: liveStep.status === "failed"
					? "destructive"
					: "brand";
		// A recorded retry takes the traversed tone; one that has not fired yet stays quiet.
		if (edge.loop)
			return stepById.get(edge.from)?.status === "passed" ? "muted" : "rule";
		const from = stepById.get(edge.from);
		const to = stepById.get(edge.to);
		return from?.status === "passed" && to?.status !== "pending"
			? "muted"
			: "rule";
	};

	// Solid flow lines paint over the dashed return paths they share a stub with,
	// and the live phase's lines sit on top of everything.
	const drawOrder = (edge: GraphEdgePath, tone: EdgeTone) =>
		tone === "rule" ? (edge.loop ? 0 : 1) : tone === "muted" ? 2 : 3;
	const drawnEdges = layout
		? layout.edges
				.map((edge) => ({ edge, tone: edgeTone(edge) }))
				.sort((a, b) => drawOrder(a.edge, a.tone) - drawOrder(b.edge, b.tone))
		: [];

	const scaledWidth = (layout?.width ?? 0) * scale;
	const scaledHeight = (layout?.height ?? 0) * scale;
	const placement = new Map((layout?.nodes ?? []).map((n) => [n.id, n]));

	const navGroup = "flex items-center gap-px p-0.5";
	const navDivider = (
		<span aria-hidden className="h-6 w-px shrink-0 bg-border" />
	);

	return (
		<div className="group/graph relative h-full min-h-0">
			<div ref={viewportRef} className="absolute inset-0 overflow-auto">
				{layout && (
					<div
						style={{
							width: Math.max(scaledWidth, viewport.width),
							height: Math.max(scaledHeight + NAV_SAFE, viewport.height),
						}}
						className="relative"
					>
						{/* The drawing starts below the navigator's strip, so the cluster
                never lands on a node face when the view is at its origin. */}
						<div
							key={direction}
							style={{
								width: layout.width,
								height: layout.height,
								left: Math.max(0, (viewport.width - scaledWidth) / 2),
								top:
									NAV_SAFE +
									Math.max(0, (viewport.height - NAV_SAFE - scaledHeight) / 2),
								transform: `scale(${scale})`,
								transformOrigin: "0 0",
							}}
							className="absolute duration-200 ease-out animate-in fade-in"
						>
							<svg
								aria-hidden
								width={layout.width}
								height={layout.height}
								className="absolute top-0 left-0"
							>
								<defs>
									{edgeTones.map((tone) => (
										<marker
											key={tone}
											id={`graph-arrow-${tone}`}
											viewBox="0 0 6 6"
											refX="6"
											refY="3"
											markerWidth="6"
											markerHeight="6"
											markerUnits="userSpaceOnUse"
											orient="auto"
										>
											{/* Sized to a 1px hairline: a machined tick, not a wedge. */}
											<path d="M0 1 L6 3 L0 5 Z" fill={edgeStroke[tone]} />
										</marker>
									))}
								</defs>
								{drawnEdges.map(({ edge, tone }) => (
									<path
										key={edge.id}
										d={edge.d}
										fill="none"
										stroke={edgeStroke[tone]}
										strokeWidth={1}
										/* One dash idiom only: the conditional return path. */
										strokeDasharray={edge.loop ? "7 4" : undefined}
										markerEnd={`url(#graph-arrow-${tone})`}
										vectorEffect="non-scaling-stroke"
									/>
								))}
							</svg>
							{model.nodes.map((node) => {
								const step = stepById.get(node.step.id) ?? node.step;
								const at = placement.get(step.id);
								if (!at) return null;
								const stamp = stepStatusStamp[step.status];
								const KindIcon = stepKindIcon[step.kind];
								return (
									<Tooltip key={step.id}>
										<TooltipTrigger asChild>
											<Action
												type="button"
												onClick={() => onOpenStep(step.id)}
												/* No sequence number here either: a cycle can visit this
                           node more than once, so the folio would lie in speech
                           exactly as it would in print. */
												aria-label={`${step.name} — ${stamp.label}`}
												style={{ left: at.x, top: at.y, width: NODE_W }}
												className="group absolute flex flex-col items-center gap-1.5 rounded-none focus-visible:outline-none"
											>
												{/* A clip-path swallows an outer ring, so focus is drawn
                            as a third chamfered layer behind the border — never
                            a radius around a cut corner. */}
												<div className="relative">
													<div
														aria-hidden
														className="clip-chamfer absolute -inset-[3px] bg-ring/50 opacity-0 transition-opacity duration-150 group-focus-visible:opacity-100"
													/>
													<div
														className={cn(
															"clip-chamfer relative p-px transition-colors duration-150",
															step.status === "running" &&
																"bg-brand motion-safe:animate-graph-live",
															step.status === "blocked" &&
																"bg-attention/60 group-hover:bg-attention",
															step.status === "failed" &&
																"bg-destructive/60 group-hover:bg-destructive",
															/* A step that has run is inked in: its outline
                                 takes the traversed-edge tone, so the run's
                                 progress reads as ink density on the sheet. */
															step.status === "passed" &&
																"bg-[color-mix(in_srgb,var(--muted-foreground)_68%,var(--rule))] group-hover:bg-[color-mix(in_srgb,var(--muted-foreground)_85%,var(--rule))]",
															/* Not yet run: penciled in — hairline outline that
                                 firms to rule under the pointer. */
															step.status === "pending" &&
																"bg-border group-hover:bg-rule",
														)}
													>
														<div
															className={cn(
																"clip-chamfer flex size-12 items-center justify-center",
																/* The face carries the node's history: blue
                                   while live, verified green once passed,
                                   paper-white when nothing has happened yet. */
																step.status === "running"
																	? "bg-[color-mix(in_srgb,var(--brand-subtle)_25%,#ffffff)] motion-safe:animate-graph-live-face"
																	: step.status === "passed"
																		? "bg-[color-mix(in_srgb,var(--pr-open)_10%,#ffffff)]"
																		: "bg-card",
															)}
														>
															<KindIcon
																aria-hidden
																className={cn(
																	"size-5",
																	stamp.className,
																	step.status === "pending" && "opacity-60",
																)}
															/>
														</div>
													</div>
												</div>
												{/* The caption box is always two lines tall, so every
                            node is exactly NODE_H and every port lands on a
                            drawn edge. */}
												<span
													className={cn(
														"line-clamp-2 h-7 text-center text-[11px] leading-[14px]",
														/* Future work recedes; done and live work is ink. */
														step.status === "pending" &&
															"text-muted-foreground",
													)}
												>
													{step.name}
												</span>
											</Action>
										</TooltipTrigger>
										{/* The name in full — the caption clamps at two lines — with
                        the phase the border is already carrying. */}
										<TooltipContent side="top" sideOffset={6}>
											{step.name} · {stamp.label}
										</TooltipContent>
									</Tooltip>
								);
							})}
						</div>
					</div>
				)}
			</div>

			{/* Navigator: reading direction · fit · zoom, on Sheet white over the graph */}
			<div
				className={cn(
					"absolute top-3 right-3 flex items-center rounded-lg border border-border bg-card",
					/* Hover mode: the cluster fades in with a 2px settle when the pointer
             enters the panel or focus lands inside it. pointer-events stay off
             while hidden so the invisible strip never eats graph clicks;
             keyboard focus still reaches it and reveals it. Hover-less
             (touch) devices keep it pinned. */
					navigator === "hover" &&
						"pointer-events-none opacity-0 transition-[opacity,translate] duration-200 ease-out group-focus-within/graph:pointer-events-auto group-focus-within/graph:opacity-100 group-hover/graph:pointer-events-auto group-hover/graph:opacity-100 motion-safe:-translate-y-0.5 motion-safe:group-focus-within/graph:translate-y-0 motion-safe:group-hover/graph:translate-y-0 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100",
				)}
			>
				<div className={navGroup}>
					{(
						[
							{ dir: "RIGHT", icon: ArrowRight, label: "Left to right" },
							{ dir: "DOWN", icon: ArrowDown, label: "Top down" },
						] as const
					).map(({ dir, icon: Icon, label }) => (
						<Tooltip key={dir}>
							<TooltipTrigger asChild>
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={label}
									aria-pressed={direction === dir}
									onClick={() => setReadingDirection(dir)}
									className={cn(
										"text-muted-foreground",
										direction === dir &&
											"bg-brand-subtle/25 text-brand hover:bg-brand-subtle/25 hover:text-brand",
									)}
								>
									<Icon aria-hidden />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">{label}</TooltipContent>
						</Tooltip>
					))}
				</div>
				{navDivider}
				<div className={navGroup}>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Fit"
								onClick={fit}
								className="text-muted-foreground"
							>
								<Scan aria-hidden />
							</Button>
						</TooltipTrigger>
						<TooltipContent side="bottom">Fit</TooltipContent>
					</Tooltip>
				</div>
				{navDivider}
				<div className={navGroup}>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Zoom out"
								disabled={scale <= zoomFloor}
								onClick={() => zoomBy(-ZOOM_STEP)}
								className="text-muted-foreground"
							>
								<Minus aria-hidden />
							</Button>
						</TooltipTrigger>
						<TooltipContent side="bottom">Zoom out</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Zoom in"
								disabled={scale >= ZOOM_MAX}
								onClick={() => zoomBy(ZOOM_STEP)}
								className="text-muted-foreground"
							>
								<Plus aria-hidden />
							</Button>
						</TooltipTrigger>
						<TooltipContent side="bottom">Zoom in</TooltipContent>
					</Tooltip>
				</div>
			</div>
		</div>
	);
}

export interface RunGraphProps {
	readonly detail: RunDetail;
	readonly onOpenStep: (stepId: string) => void;
	/** "hover" reveals the navigator only while the pointer is over the graph
	 *  (or focus is inside it) — for embedded blueprints where the chrome
	 *  should stay quiet until the reader engages. */
	readonly navigator?: "pinned" | "hover";
}

interface ScrollToOptions {
	readonly node: HTMLDivElement;
	readonly s: number;
	readonly left: number;
	readonly top: number;
}
