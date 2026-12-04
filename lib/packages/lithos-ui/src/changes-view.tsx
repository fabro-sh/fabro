"use client";

import type { FileDiffMetadata } from "@pierre/diffs";
import type { GitStatusEntry } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import type { CSSProperties, ReactNode } from "react";
import { useMemo, useRef } from "react";
import type { DiffViewerFile, DiffViewerHandle } from "./diff-viewer.tsx";
import { DiffViewer } from "./diff-viewer.tsx";
import { folioLabel } from "./styles.ts";
import { cn } from "./utils.ts";

const treeStatusOf: Record<FileDiffMetadata["type"], GitStatusEntry["status"]> =
	{
		change: "modified",
		new: "added",
		deleted: "deleted",
		"rename-pure": "renamed",
		"rename-changed": "renamed",
	};

interface TreeStyle extends CSSProperties {
	readonly "--trees-theme-list-active-selection-bg": string;
	readonly "--trees-theme-list-hover-bg": string;
	readonly "--trees-theme-focus-ring": string;
}

/** Tree panel colors keyed to the statute: selection wash, neutral hover. */
const treeStyle: TreeStyle = {
	"--trees-theme-list-active-selection-bg":
		"color-mix(in srgb, var(--brand-subtle) 25%, transparent)",
	"--trees-theme-list-hover-bg": "var(--accent)",
	"--trees-theme-focus-ring": "var(--brand)",
};

/**
 * A set of file changes as a review surface: a Trees file tree of the changed
 * files on the left (git-status badges; a click scrolls the viewer), the
 * diff stats at its foot, and one virtualized diff of every file on the
 * right, full bleed. The tree shows from lg up. Key it by the change set, so
 * a new set mounts a fresh tree. Needs @pierre/diffs and @pierre/trees.
 */
export function ChangesView({
	files,
	additions,
	deletions,
	stats = true,
	onContentScroll,
	className,
}: ChangesViewProps): ReactNode {
	const viewerRef = useRef<DiffViewerHandle>(null);
	const filePaths = useMemo(() => files.map((file) => file.name), [files]);
	const fileSet = useMemo(() => new Set(filePaths), [filePaths]);
	const gitStatus = useMemo<GitStatusEntry[]>(
		() =>
			files.map((file) => ({
				path: file.name,
				status: treeStatusOf[file.fileDiff.type],
			})),
		[files],
	);
	const { model } = useFileTree({
		paths: filePaths,
		gitStatus,
		initialExpansion: "open",
		flattenEmptyDirectories: true,
		density: "compact",
		onSelectionChange: (selected) => {
			const path = selected[0];
			if (path == null || !fileSet.has(path)) return;
			viewerRef.current?.scrollToFile(path);
		},
	});

	return (
		<div className={cn("flex h-full min-h-0", className)}>
			{/* The changed-file index: folio strip, tree, and the diff's vitals */}
			<aside
				aria-label="Changed files"
				className="hidden w-64 shrink-0 flex-col border-r border-border lg:flex"
			>
				<div className="flex h-9 shrink-0 items-center justify-between border-b border-border px-4">
					<span className={folioLabel}>Files</span>
					<span className="font-mono text-[11px] text-muted-foreground tabular-nums">
						{files.length}
					</span>
				</div>
				<FileTree
					model={model}
					className="min-h-0 flex-1 py-2 text-2sm"
					style={treeStyle}
				/>
				{stats && (
					<div className="shrink-0 border-t border-border px-4 py-3">
						<p className={folioLabel}>Diff stats</p>
						<dl className="mt-2 space-y-1 font-mono text-[11px] tabular-nums">
							<div className="flex items-baseline justify-between">
								<dt className="text-muted-foreground">Files</dt>
								<dd>{files.length}</dd>
							</div>
							<div className="flex items-baseline justify-between">
								<dt className="text-muted-foreground">Additions</dt>
								<dd className="text-pr-open">+{additions}</dd>
							</div>
							<div className="flex items-baseline justify-between">
								<dt className="text-muted-foreground">Deletions</dt>
								<dd className="text-destructive">−{deletions}</dd>
							</div>
						</dl>
					</div>
				)}
			</aside>
			{/* The viewer runs full bleed against the tree, edge to edge. */}
			<DiffViewer
				ref={viewerRef}
				files={files}
				{...(onContentScroll ? { onContentScroll } : {})}
			/>
		</div>
	);
}

interface ChangesViewProps {
	readonly files: readonly DiffViewerFile[];
	readonly additions: number;
	readonly deletions: number;
	/** false drops the Diff stats block at the tree's foot. */
	readonly stats?: boolean;
	readonly onContentScroll?: (top: number) => void;
	readonly className?: string;
}
