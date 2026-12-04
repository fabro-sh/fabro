"use client";

import { useSyncExternalStore } from "react";

// Hash routing for apps whose pages live after #/, such as #/runs/abc/graph.
// Each hook reads the hash as a string and derives its answer during render,
// so a snapshot never needs caching.

function subscribe(onChange: () => void): () => void {
	window.addEventListener("hashchange", onChange);
	return () => window.removeEventListener("hashchange", onChange);
}

const readHash = (): string => window.location.hash;

/** The URL hash, such as "#/runs/abc", kept current. It is "" on the server. */
export function useHash(): string {
	return useSyncExternalStore(subscribe, readHash, () => "");
}

/** The first path segment after #/, such as "runs" in #/runs/abc; "" for #/ or no hash. */
export function hashSection(hash: string): string {
	return hash.match(/^#\/([^/?]*)/)?.[1] ?? "";
}

/**
 * The route named by the hash's first segment, or `fallback` for #/ and
 * anything unknown. Routes are the app's top-level pages, such as "rules".
 */
export function routeFromHash<R extends string>(
	hash: string,
	routes: readonly R[],
	fallback: R,
): R {
	const section = hashSection(hash);
	return routes.find((route) => route === section) ?? fallback;
}

/** The current top-level route, as routeFromHash reads it. */
export function useHashRoute<R extends string>(
	routes: readonly R[],
	fallback: R,
): R {
	return routeFromHash(useHash(), routes, fallback);
}

/**
 * Tabs with a URL each under one base, such as a run's views: the first tab
 * is the base itself (#/runs/abc) and every other tab adds its segment
 * (#/runs/abc/graph). `segment` names a tab's segment; it defaults to the tab
 * in lower case.
 */
export interface HashTabs<T extends string> {
	/** The page's own hash, such as "#/runs/abc". */
	readonly base: string;
	/** Every tab in order; the first is the base's own tab. */
	readonly tabs: readonly [T, ...T[]];
	readonly segment?: (tab: T) => string;
}

function segmentOf<T extends string>(tabs: HashTabs<T>, tab: T): string {
	return tabs.segment ? tabs.segment(tab) : tab.toLowerCase();
}

/** The hash that opens a tab. */
export function hashTabHref<T extends string>(
	tabs: HashTabs<T>,
	tab: T,
): string {
	return tab === tabs.tabs[0]
		? tabs.base
		: `${tabs.base}/${segmentOf(tabs, tab)}`;
}

/**
 * The tab a hash names. Anything else under the base, such as a deeper path
 * the first tab owns, reads as the first tab.
 */
export function hashTabFrom<T extends string>(
	hash: string,
	tabs: HashTabs<T>,
): T {
	const [first, ...rest] = tabs.tabs;
	if (!hash.startsWith(`${tabs.base}/`)) return first;
	const segment = hash.slice(tabs.base.length + 1).split(/[/?]/)[0];
	return rest.find((tab) => segmentOf(tabs, tab) === segment) ?? first;
}

/** The current tab under a base, as hashTabFrom reads it. */
export function useHashTab<T extends string>(tabs: HashTabs<T>): T {
	return hashTabFrom(useHash(), tabs);
}
