import type { ElkNode } from "elkjs/lib/elk.bundled.js";
import ElkModule from "elkjs/lib/elk.bundled.js";
import { ResultAsync } from "neverthrow";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useLayoutEffect } from "react";
import { required } from "./required.ts";
import type { RunGraphEdge, RunStep } from "./run-model.ts";
export const NODE_W = 96;
/** 1px border + 48px face + 6px gap + a caption box locked to two lines. */
const NODE_FACE = 48;
const FACE_H = NODE_FACE + 2;
const CAPTION_H = 28;
const NODE_H = FACE_H + 6 + CAPTION_H;
/** Gap between the block edge and the face; side leads close it so lines meet the face. */
const NODE_INSET = (NODE_W - NODE_FACE) / 2;
/** Usable run of a face edge, inside the 6px chamfer cuts. */
const PORT_SPAN = 28;
const PORT_PITCH = 10;
const EDGE_CHAMFER = 6;
/** Below this the cut reads as a wobble, not a chisel: draw the corner square. */
const EDGE_CHAMFER_MIN = 4;
/** How far off the forward lane the return path leaves and re-enters the face. */
const LOOP_PORT_OFFSET = 14;
/** Stepper floor; Fit may go below it rather than fail to fit a wide drawing. */
export const ZOOM_MIN = 0.5;
export const ZOOM_FLOOR = 0.25;
export const ZOOM_MAX = 1.5;
export const ZOOM_STEP = 0.15;
/** A drawing opens no smaller than this, so 11px captions stay legible; Fit may
 *  still go below it on the reader's say-so. */
const OPEN_MIN = 0.85;
/** Above this a drawing opens exactly as Fit draws it — whole, and unmoved when
 *  the reader then presses Fit. Only a drawing that would have to shrink well
 *  past the legible floor opens cropped instead. */
const OPEN_FIT_FLOOR = 0.7;
const LAYER_PITCH_RIGHT = NODE_W + 48;
const LAYER_PITCH_DOWN = NODE_H + 48;
export const FIT_PADDING = 16;
/** Cross-axis clearance that tells two bands of the fold apart. */
const BAND_GAP = 44;
/** How far past the drawing a fold return turns, and the pitch of parallel ones. */
const RETURN_LEAD = 20;
const RETURN_PITCH = 10;
/** A line never starts on the caption's last baseline; it starts clear of it. */
const CAPTION_CLEARANCE = 6;
/** Margin around the finished drawing, measured from the ink rather than ELK's box. */
const GRAPH_PAD = 20;
/** Reserved strip the floating navigator sits in, so it never covers a node. */
export const NAV_SAFE = 46;

export type GraphDirection = "RIGHT" | "DOWN";
/** Reading direction is remembered for the session, like the inspector width. */

// elkjs is CommonJS: under Node the default import is the module, and its
// constructor is also exported as `default`, so reading it there works in
// Node and in bundlers alike.
const ElkConstructor = ElkModule.default;

/** One layout engine for the app; the bundled build lays out on the main thread. */
let elkEngine: InstanceType<typeof ElkConstructor> | null = null;
function getElk() {
	if (!elkEngine) elkEngine = new ElkConstructor();
	return elkEngine;
}

export type EdgeTone = "rule" | "muted" | "brand" | "attention" | "destructive";
export const edgeStroke: Record<EdgeTone, string> = {
	rule: "var(--rule)",
	// Near Ink Muted: "how far has the run got" has to read at a glance, and a
	// 1px line still cannot out-weigh the 48px outline it joins.
	muted: "color-mix(in srgb, var(--muted-foreground) 68%, var(--rule))",
	brand: "var(--brand)",
	attention: "var(--attention)",
	destructive: "var(--destructive)",
};
export const edgeTones = [
	"rule",
	"muted",
	"brand",
	"attention",
	"destructive",
] as const;

interface GraphPoint {
	readonly x: number;
	readonly y: number;
}
/** A declared attachment point on a node block, in node-local coordinates. */
interface GraphPort {
	readonly id: string;
	readonly x: number;
	readonly y: number;
}
interface GraphEdgeRoute {
	readonly id: string;
	readonly points: readonly GraphPoint[];
	readonly from: string;
	readonly to: string;
	readonly loop: boolean;
}
export type GraphEdgePath = Omit<GraphEdgeRoute, "points"> & {
	readonly d: string;
};
export interface GraphLayout {
	readonly nodes: readonly {
		readonly id: string;
		readonly x: number;
		readonly y: number;
	}[];
	readonly edges: readonly GraphEdgePath[];
	readonly width: number;
	readonly height: number;
}

export function round2(n: number): number {
	return Math.round(n * 100) / 100;
}
export function clamp({ n, lo, hi }: ClampOptions): number {
	return Math.min(hi, Math.max(lo, n));
}

/**
 * Draft the run: every 90° bend takes a 6px 45° cut, the brand's chisel carried
 * into the linework. The cut shortens when a segment is too short to spend 6px.
 */
function chamferedPath(points: readonly GraphPoint[]): string {
	const pts = points.filter(
		(p, i) =>
			i === 0 ||
			Math.abs(p.x - required(points[i - 1], "points[i - 1]").x) > 0.5 ||
			Math.abs(p.y - required(points[i - 1], "points[i - 1]").y) > 0.5,
	);
	if (pts.length < 2) return "";
	const span = ({ a, b }: SpanOptions) => Math.hypot(b.x - a.x, b.y - a.y);
	const towards = ({ from, to, d }: TowardsOptions): GraphPoint => {
		const length = span({ a: from, b: to }) || 1;
		return {
			x: from.x + ((to.x - from.x) / length) * d,
			y: from.y + ((to.y - from.y) / length) * d,
		};
	};
	const out = [
		`M ${round2(required(pts[0], "pts[0]").x)} ${round2(required(pts[0], "pts[0]").y)}`,
	];
	for (let i = 1; i < pts.length - 1; i++) {
		const prev = required(pts[i - 1], "previous graph point");
		const cur = required(pts[i], "current graph point");
		const next = required(pts[i + 1], "next graph point");
		const cut = Math.min(
			EDGE_CHAMFER,
			span({ a: prev, b: cur }) / 2,
			span({ a: cur, b: next }) / 2,
		);
		if (cut < EDGE_CHAMFER_MIN) {
			out.push(`L ${round2(cur.x)} ${round2(cur.y)}`);
			continue;
		}
		const a = towards({ from: cur, to: prev, d: cut });
		const b = towards({ from: cur, to: next, d: cut });
		out.push(
			`L ${round2(a.x)} ${round2(a.y)}`,
			`L ${round2(b.x)} ${round2(b.y)}`,
		);
	}
	const end = required(pts[pts.length - 1], "pts[pts.length - 1]");
	out.push(`L ${round2(end.x)} ${round2(end.y)}`);
	return out.join(" ");
}

/** Layers the forward flow needs — the extent ELK must fold to fill the panel. */
export function chainDepth(
	ids: readonly string[],
	edges: readonly RunGraphEdge[],
): number {
	const depth = new Map(ids.map((id) => [id, 1]));
	const forward = edges.filter((e) => e.kind !== "loop");
	for (let pass = 0; pass < ids.length; pass++) {
		let changed = false;
		for (const e of forward) {
			const next = (depth.get(e.from) ?? 1) + 1;
			if (next > (depth.get(e.to) ?? 1)) {
				depth.set(e.to, next);
				changed = true;
			}
		}
		if (!changed) break;
	}
	return Math.max(1, ...depth.values());
}

interface Frame {
	readonly width: number;
	readonly height: number;
}
interface GraphLayoutOptions {
	readonly model: {
		readonly edges: readonly RunGraphEdge[];
		readonly nodes: readonly {
			readonly step: RunStep;
			readonly index: number;
		}[];
	};
	readonly direction: GraphDirection;
	readonly depth: number;
	readonly frame: Frame;
	readonly setLayout: Dispatch<SetStateAction<GraphLayout | undefined>>;
}
interface ScrollPosition {
	readonly left: number;
	readonly top: number;
}
interface GraphZoomScrollOptions {
	readonly scale: number;
	readonly scaleRef: RefObject<number>;
	readonly viewportRef: RefObject<HTMLDivElement | null>;
	readonly pendingScroll: RefObject<ScrollPosition | undefined>;
}
interface GraphLiveStepScrollOptions {
	readonly layout: GraphLayout | undefined;
	readonly liveId: string | undefined;
	readonly viewport: Frame;
	readonly viewportRef: RefObject<HTMLDivElement | null>;
	readonly scaleRef: RefObject<number>;
	readonly pendingScroll: RefObject<ScrollPosition | undefined>;
	readonly userZoomed: RefObject<boolean>;
	readonly fitRef: RefObject<number>;
	readonly setScale: Dispatch<SetStateAction<number>>;
}
export function useGraphLayout({
	model,
	direction,
	depth,
	frame,
	setLayout,
}: GraphLayoutOptions): void {
	useEffect(() => {
		if (!frame.width || !frame.height) return;
		let cancelled = false;
		const right = direction === "RIGHT";

		// Every forward line gets its own port at both ends: a fan-out never draws
		// its first run two or three times over, and a fan-in never stacks one
		// arrowhead on another. A retry leaves and re-enters off the forward lane,
		// so the return path reads as its own path rather than a box round the flow.
		const inbound = new Map<string, number>();
		const outbound = new Map<string, number>();
		for (const edge of model.edges)
			if (edge.kind !== "loop") {
				inbound.set(edge.to, (inbound.get(edge.to) ?? 0) + 1);
				outbound.set(edge.from, (outbound.get(edge.from) ?? 0) + 1);
			}
		const loops = model.edges.filter((edge) => edge.kind === "loop");
		const loopsOut = new Set(loops.map((edge) => edge.from));
		const loopsIn = new Set(loops.map((edge) => edge.to));

		const offset = ({ count, i }: OffsetOptions) =>
			count > 1
				? (i - (count - 1) / 2) * Math.min(PORT_PITCH, PORT_SPAN / (count - 1))
				: 0;
		const inPort = (id: string, i: number): GraphPort => {
			const at = offset({ count: Math.max(1, inbound.get(id) ?? 1), i });
			return right
				? { id: `${id}.in${i}`, x: 0, y: FACE_H / 2 + at }
				: { id: `${id}.in${i}`, x: NODE_W / 2 + at, y: 0 };
		};
		const outPort = (id: string, i: number): GraphPort => {
			const at = offset({ count: Math.max(1, outbound.get(id) ?? 1), i });
			return right
				? { id: `${id}.out${i}`, x: NODE_W, y: FACE_H / 2 + at }
				: { id: `${id}.out${i}`, x: NODE_W / 2 + at, y: NODE_H };
		};
		// A retry runs against the flow, so it leaves and re-enters clear of the
		// forward lane. Top-down, the block's foot is the caption's foot, so the
		// return uses a side lane instead: both ends stay on the 48px square, and
		// no arrowhead ever comes to rest under a line of text.
		const loopOutPort = (id: string): GraphPort =>
			right
				? { id: `${id}.loopOut`, x: 0, y: FACE_H / 2 + LOOP_PORT_OFFSET }
				: { id: `${id}.loopOut`, x: NODE_W, y: FACE_H / 2 + LOOP_PORT_OFFSET };
		const loopInPort = (id: string): GraphPort =>
			right
				? { id: `${id}.loopIn`, x: NODE_W, y: FACE_H / 2 + LOOP_PORT_OFFSET }
				: { id: `${id}.loopIn`, x: NODE_W, y: FACE_H / 2 - LOOP_PORT_OFFSET };

		const takenIn = new Map<string, number>();
		const takenOut = new Map<string, number>();
		const wiring = model.edges.map((edge) => {
			if (edge.kind === "loop")
				return { source: loopOutPort(edge.from), target: loopInPort(edge.to) };
			const i = takenIn.get(edge.to) ?? 0;
			takenIn.set(edge.to, i + 1);
			const o = takenOut.get(edge.from) ?? 0;
			takenOut.set(edge.from, o + 1);
			return { source: outPort(edge.from, o), target: inPort(edge.to, i) };
		});

		// Folding is only worth its U-turns on a flow that genuinely overruns the
		// panel: a short chain reads better as one straight run, however much paper
		// it leaves. The fold must also beat the flat layout on fill (checked below).
		const budget = right ? frame.width : frame.height;
		const extent = depth * (right ? LAYER_PITCH_RIGHT : LAYER_PITCH_DOWN);
		const mayWrap =
			model.nodes.length >= 10 && depth >= 8 && extent > budget * 1.3;

		const build = (
			wrapping: "OFF" | "SINGLE_EDGE" | "MULTI_EDGE",
		): ElkNode => ({
			id: "root",
			layoutOptions: {
				"elk.algorithm": "layered",
				"elk.direction": direction,
				"elk.edgeRouting": "ORTHOGONAL",
				"elk.padding": "[top=20,left=20,bottom=20,right=20]",
				"elk.spacing.nodeNode": "24",
				"elk.layered.spacing.nodeNodeBetweenLayers": "48",
				"elk.spacing.edgeNode": "18",
				"elk.spacing.edgeEdge": "14",
				"elk.layered.spacing.edgeNodeBetweenLayers": "18",
				// Two independent lines must never share a track: 14px keeps parallel
				// runs between layers legibly apart at Fit's scale.
				"elk.layered.spacing.edgeEdgeBetweenLayers": "14",
				// Model order decides which edge of a cycle becomes the return path, so
				// the declared loop edges are the ones drawn backwards. Ordering edges
				// too would stack both return lanes on one track.
				"elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
				"elk.layered.considerModelOrder.strategy": "NODES",
				// ARD is what makes the aspect ratio bind; the default cut ignores it.
				"elk.aspectRatio": String(round2(frame.width / frame.height)),
				"elk.layered.wrapping.strategy": wrapping,
				"elk.layered.wrapping.cutting.strategy": "ARD",
				"elk.layered.wrapping.additionalEdgeSpacing": "24",
				"elk.layered.wrapping.correctionFactor": "1.2",
			},
			children: model.nodes.map(({ step }) => {
				const ports: GraphPort[] = [];
				for (let i = 0; i < Math.max(1, outbound.get(step.id) ?? 0); i++)
					ports.push(outPort(step.id, i));
				for (let i = 0; i < (inbound.get(step.id) ?? 0); i++)
					ports.push(inPort(step.id, i));
				if (loopsOut.has(step.id)) ports.push(loopOutPort(step.id));
				if (loopsIn.has(step.id)) ports.push(loopInPort(step.id));
				return {
					id: step.id,
					width: NODE_W,
					height: NODE_H,
					layoutOptions: { "elk.portConstraints": "FIXED_POS" },
					ports: ports.map((p) => ({ ...p, width: 0, height: 0 })),
				};
			}),
			edges: model.edges.map((_edge, i) => ({
				id: String(i),
				sources: [required(wiring[i], "wiring[i]").source.id],
				targets: [required(wiring[i], "wiring[i]").target.id],
			})),
		});

		// How much of the panel a drawing would fill: the scale that fits its ink.
		// ELK's own box counts the lanes it reserved for routes this view redraws,
		// so measuring the node blocks is what the reader actually sees.
		const filled = (result: ElkNode) => {
			const kids = result.children ?? [];
			if (!kids.length) return 1;
			const xs = kids.map((c) => c.x ?? 0);
			const ys = kids.map((c) => c.y ?? 0);
			const w = Math.max(...xs) + NODE_W - Math.min(...xs) + GRAPH_PAD * 2;
			const h = Math.max(...ys) + NODE_H - Math.min(...ys) + GRAPH_PAD * 2;
			return Math.min(frame.width / w, frame.height / h);
		};
		// A long flow folds more than one way. The single-edge cut routes cleanest,
		// so it wins unless cutting several edges at once fills the panel better —
		// and the flat run stays the baseline both must clearly beat.
		const chosen = async () => {
			const flat = await getElk().layout(build("OFF"));
			if (!mayWrap) return { result: flat, wrapped: false };
			const single = await getElk().layout(build("SINGLE_EDGE"));
			const multi = await getElk().layout(build("MULTI_EDGE"));
			const folded = filled(multi) > filled(single) + 0.02 ? multi : single;
			return filled(folded) > filled(flat) * 1.25
				? { result: folded, wrapped: true }
				: { result: flat, wrapped: false };
		};

		void ResultAsync.fromPromise(chosen(), (error: unknown) => ({
			type: "graph-layout-unavailable" as const,
			message: String(error),
		})).match(
			({ result, wrapped }) => {
				if (cancelled) return;
				const placed = new Map<string, GraphPoint>();
				for (const child of result.children ?? [])
					placed.set(child.id, { x: child.x ?? 0, y: child.y ?? 0 });
				const blocks = [...placed.values()];
				if (!blocks.length) return;

				// The fold reads like columns of set type: every band runs with the
				// reading direction — no band is mirrored — and a fold's return line
				// travels the way a carriage does: out through the far margin, back
				// along the corridor between the two bands, in from the near margin.
				const flowOf = (p: GraphPoint) => (right ? p.x : p.y);
				const crossOf = (p: GraphPoint) => (right ? p.y : p.x);
				const flowSize = right ? NODE_W : NODE_H;
				const crossSize = right ? NODE_H : NODE_W;
				const flowMin = Math.min(...blocks.map(flowOf));
				const flowMax = Math.max(...blocks.map(flowOf)) + flowSize;

				// A band is a run of blocks with no cross-axis gap wide enough to part
				// them; the wrap leaves a routing lane far wider than the node pitch.
				// Only a wrapped layout has bands: in a flat one, a routing lane can
				// part blocks just as widely, and no edge there is a fold.
				const bands: { lo: number; hi: number }[] = [];
				const crossings = wrapped ? blocks.map(crossOf) : [];
				for (const at of crossings.sort((a, b) => a - b)) {
					const last = bands[bands.length - 1];
					if (last && at - last.hi <= BAND_GAP)
						last.hi = Math.max(last.hi, at + crossSize);
					else bands.push({ lo: at, hi: at + crossSize });
				}
				const bandOf = (id: string) => {
					const at = placed.get(id);
					if (!at) return 0;
					const i = bands.findIndex(
						(b) => crossOf(at) >= b.lo - 1 && crossOf(at) <= b.hi + 1,
					);
					return i < 0 ? 0 : i;
				};
				const nodes = model.nodes.map(({ step }) => ({
					id: step.id,
					...(placed.get(step.id) ?? { x: 0, y: 0 }),
				}));

				// Side ports sit on the block's edge, 24px clear of the face; walk the
				// first and last runs inward so the line lands on the chamfered square.
				// The lead only ever extends the run it belongs to — it never doubles
				// back past the bend that feeds the end.
				const attach = (
					nodeId: string,
					port: GraphPort,
					neighbour: GraphPoint | undefined,
				): GraphPoint => {
					const origin = placed.get(nodeId) ?? { x: 0, y: 0 };
					const at = { x: origin.x + port.x, y: origin.y + port.y };
					const lead =
						port.x === 0 ? NODE_INSET : port.x === NODE_W ? -NODE_INSET : 0;
					if (lead) {
						at.x += lead;
						if (neighbour && lead > 0 && neighbour.x > origin.x + port.x)
							at.x = Math.min(at.x, neighbour.x);
						if (neighbour && lead < 0 && neighbour.x < origin.x + port.x)
							at.x = Math.max(at.x, neighbour.x);
					}
					// Top-down, one face of the block is the caption's foot. A line meeting
					// it stands clear, so it reads as attached to the node, not the text.
					if (!right && Math.abs(at.y - (origin.y + NODE_H)) < 0.5)
						at.y += CAPTION_CLEARANCE;
					return at;
				};
				const centre = (id: string) => {
					const o = placed.get(id) ?? { x: 0, y: 0 };
					return { x: o.x + NODE_W / 2, y: o.y + NODE_H / 2 };
				};

				// Every fold return takes its own track, and the pack of them is
				// centred in the corridor between the bands they join, so three
				// parallel returns read as one drafted cable run in the gap. Only a
				// forward edge into a later band folds: the carriage return runs out
				// from a forward port and in to one. A retry back into an earlier band
				// keeps ELK's route, which leaves and enters on the loop ports.
				const folds = (e: RunGraphEdge) =>
					e.kind !== "loop" && bandOf(e.to) > bandOf(e.from);
				const foldCount = model.edges.filter(folds).length;
				let foldTrack = 0;
				const foldRoute = ({
					start,
					end,
					toBand,
				}: FoldRouteOptions): GraphPoint[] => {
					const track = foldTrack++;
					const far = flowMax + RETURN_LEAD + track * RETURN_PITCH;
					const near = flowMin - RETURN_LEAD - track * RETURN_PITCH;
					const gapLo =
						bands[toBand - 1]?.hi ??
						required(bands[toBand], "bands[toBand]").lo - 2 * BAND_GAP;
					const corridor =
						(gapLo + required(bands[toBand], "bands[toBand]").lo) / 2 +
						(track - (foldCount - 1) / 2) * RETURN_PITCH;
					return right
						? [
								start,
								{ x: far, y: start.y },
								{ x: far, y: corridor },
								{ x: near, y: corridor },
								{ x: near, y: end.y },
								end,
							]
						: [
								start,
								{ x: start.x, y: far },
								{ x: corridor, y: far },
								{ x: corridor, y: near },
								{ x: end.x, y: near },
								end,
							];
				};

				// A retry between steps on one row reads best as a single straight
				// dashed run, face to face, riding just below the forward lane. Taken
				// whenever the two faces overlap on the cross axis and no node block
				// stands in the lane; otherwise the retry keeps ELK's routed jog.
				const straightLoop = (spec: RunGraphEdge): GraphPoint[] | null => {
					if (!right) return null;
					const source = placed.get(spec.from);
					const target = placed.get(spec.to);
					if (!source || !target || target.x + NODE_W > source.x) return null;
					const lo = Math.max(source.y, target.y) + EDGE_CHAMFER;
					const hi = Math.min(source.y, target.y) + FACE_H - EDGE_CHAMFER;
					if (hi - lo < 4) return null;
					const y = clamp({
						n: (source.y + target.y + FACE_H) / 2 + LOOP_PORT_OFFSET,
						lo,
						hi,
					});
					for (const [id, block] of placed)
						if (
							id !== spec.from &&
							id !== spec.to &&
							block.x < source.x &&
							block.x + NODE_W > target.x + NODE_W &&
							y > block.y &&
							y < block.y + NODE_H
						)
							return null;
					return [
						{ x: source.x + NODE_INSET, y },
						{ x: target.x + NODE_W - NODE_INSET, y },
					];
				};

				const paths = (result.edges ?? []).flatMap<GraphEdgeRoute>((edge) => {
					const index = Number(edge.id);
					const spec = model.edges[index];
					const ends = wiring[index];
					const section = edge.sections?.[0];
					if (!spec || !ends || !section) return [];
					const straight = spec.kind === "loop" ? straightLoop(spec) : null;
					let points: GraphPoint[];
					if (straight) {
						points = straight;
					} else if (folds(spec)) {
						// ELK routes a fold around the outside of the whole drawing; redraw
						// it as the carriage return through the corridor between the bands.
						points = foldRoute({
							start: attach(spec.from, ends.source, undefined),
							end: attach(spec.to, ends.target, undefined),
							toBand: bandOf(spec.to),
						});
					} else {
						points = [
							section.startPoint,
							...(section.bendPoints ?? []),
							section.endPoint,
						].map((p) => ({ x: p.x, y: p.y }));
						// ELK reverses a cycle's return edge to layer it; the section can come
						// back running target-to-source. Put it back so the arrowhead — which
						// rides the path's last point — lands on the step being returned to.
						const near = (p: GraphPoint, id: string) => {
							const c = centre(id);
							return Math.hypot(p.x - c.x, p.y - c.y);
						};
						if (
							near(required(points[0], "points[0]"), spec.to) <
							near(required(points[0], "points[0]"), spec.from)
						)
							points.reverse();
						const last = points.length - 1;
						const [afterStart, beforeEnd] = [points[1], points[last - 1]];
						points[0] = attach(spec.from, ends.source, afterStart);
						points[last] = attach(spec.to, ends.target, beforeEnd);
					}
					return [
						{
							id: `${spec.from}-${spec.to}-${edge.id}`,
							points,
							from: spec.from,
							to: spec.to,
							loop: spec.kind === "loop",
						},
					];
				});

				// The sheet is trimmed to the ink — blocks plus the routes actually drawn
				// — so no lane ELK reserved for a route this view replaced is paid for.
				const xs = nodes.flatMap((n) => [n.x, n.x + NODE_W]);
				const ys = nodes.flatMap((n) => [n.y, n.y + NODE_H]);
				for (const path of paths)
					for (const p of path.points) {
						xs.push(p.x);
						ys.push(p.y);
					}
				const originX = Math.min(...xs) - GRAPH_PAD;
				const originY = Math.min(...ys) - GRAPH_PAD;
				setLayout({
					nodes: nodes.map((n) => ({
						id: n.id,
						x: n.x - originX,
						y: n.y - originY,
					})),
					edges: paths.map((path) => ({
						id: path.id,
						from: path.from,
						to: path.to,
						loop: path.loop,
						d: chamferedPath(
							path.points.map((p) => ({ x: p.x - originX, y: p.y - originY })),
						),
					})),
					width: Math.ceil(Math.max(...xs) - originX + GRAPH_PAD),
					height: Math.ceil(Math.max(...ys) - originY + GRAPH_PAD),
				});
			},
			() => {
				if (!cancelled) setLayout(undefined);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [model, direction, depth, frame, setLayout]);
}

export function useGraphZoomScroll({
	scale,
	scaleRef,
	viewportRef,
	pendingScroll,
}: GraphZoomScrollOptions): void {
	useLayoutEffect(() => {
		scaleRef.current = scale;
		const node = viewportRef.current;
		if (!node || !pendingScroll.current) return;
		node.scrollLeft = pendingScroll.current.left;
		node.scrollTop = pendingScroll.current.top;
		pendingScroll.current = undefined;
	}, [scale, scaleRef, viewportRef, pendingScroll]);
}

export function useGraphLiveStepScroll({
	layout,
	liveId,
	viewport,
	viewportRef,
	scaleRef,
	pendingScroll,
	userZoomed,
	fitRef,
	setScale,
}: GraphLiveStepScrollOptions): void {
	useLayoutEffect(() => {
		const canvasOffset = (s: number) => ({
			left: Math.max(0, (viewport.width - (layout?.width ?? 0) * s) / 2),
			top:
				NAV_SAFE +
				Math.max(
					0,
					(viewport.height - NAV_SAFE - (layout?.height ?? 0) * s) / 2,
				),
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

		const node = viewportRef.current;
		if (!node || !layout) return;
		const target = layout.nodes.find((n) => n.id === liveId) ?? layout.nodes[0];
		if (!target) return;
		const s = userZoomed.current
			? scaleRef.current
			: fitRef.current >= OPEN_FIT_FLOOR
				? fitRef.current
				: OPEN_MIN;
		const off = canvasOffset(s);
		const view = scrollTo({
			node,
			s,
			left: (target.x + NODE_W / 2) * s + off.left - node.clientWidth / 2,
			top: (target.y + FACE_H / 2) * s + off.top - node.clientHeight / 2,
		});
		if (s !== scaleRef.current) {
			scaleRef.current = s;
			pendingScroll.current = view;
			setScale(s);
			return;
		}
		node.scrollLeft = view.left;
		node.scrollTop = view.top;
	}, [
		layout,
		liveId,
		viewport,
		viewportRef,
		scaleRef,
		pendingScroll,
		userZoomed,
		fitRef,
		setScale,
	]);
}

interface ClampOptions {
	readonly n: number;
	readonly lo: number;
	readonly hi: number;
}

interface SpanOptions {
	readonly a: GraphPoint;
	readonly b: GraphPoint;
}

interface TowardsOptions {
	readonly from: GraphPoint;
	readonly to: GraphPoint;
	readonly d: number;
}

interface OffsetOptions {
	readonly count: number;
	readonly i: number;
}

interface FoldRouteOptions {
	readonly start: GraphPoint;
	readonly end: GraphPoint;
	readonly toBand: number;
}

interface ScrollToOptions {
	readonly node: HTMLDivElement;
	readonly s: number;
	readonly left: number;
	readonly top: number;
}
