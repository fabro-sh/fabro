import type { LucideIcon } from "lucide-react";
import {
	ChartLine,
	House,
	Play,
	Radar,
	Settings,
	Workflow,
} from "lucide-react";

export const routes = [
	"home",
	"workflows",
	"runs",
	"insights",
	"settings",
	"start",
] as const;

export type Route = (typeof routes)[number];

export interface PageEntry {
	readonly route: Route;
	readonly label: string;
	readonly href: string;
	readonly icon: LucideIcon;
}

const page = (route: Route, label: string, icon: LucideIcon): PageEntry => ({
	route,
	label,
	href: `#/${route}`,
	icon,
});

/** The rail's pages in order. The rail and ⌘K both list them. */
export const mainPages: readonly PageEntry[] = [
	page("home", "Home", House),
	page("workflows", "Workflows", Workflow),
	page("runs", "Runs", Radar),
	page("insights", "Insights", ChartLine),
];

export const settingsPage: PageEntry = page("settings", "Settings", Settings);

/** START, reached from the rail's Start button rather than the nav. */
export const startPage: PageEntry = page("start", "Start", Play);

export const allPages: readonly PageEntry[] = [
	...mainPages,
	startPage,
	settingsPage,
];
