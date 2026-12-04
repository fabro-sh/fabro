import {
	Bug,
	Camera,
	Database,
	Glasses,
	Rocket,
	Wrench,
} from "lucide-react";

import type { WorkflowIcon } from "./workflow-model.ts";

/** The glyph each workflow declares for itself, resolved to its drawn icon. */
export const workflowIcon: Record<WorkflowIcon, typeof Rocket> = {
	rocket: Rocket,
	bug: Bug,
	glasses: Glasses,
	database: Database,
	wrench: Wrench,
	camera: Camera,
};

/** Each glyph's accent: artwork color for the tile, not UI chrome. */
export const workflowTint: Record<WorkflowIcon, string> = {
	rocket: "#2974e7",
	bug: "#e11d48",
	glasses: "#7c3aed",
	database: "#0f766e",
	wrench: "#475569",
	camera: "#0891b2",
};
