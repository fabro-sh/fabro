"use client";

import type { CodeViewItem, FileDiffMetadata } from "@pierre/diffs";
import { parseDiffFromFile } from "@pierre/diffs";
import type { CodeViewHandle, CodeViewReactOptions } from "@pierre/diffs/react";
import { CodeView } from "@pierre/diffs/react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { useImperativeHandle, useMemo, useRef } from "react";
import { cn } from "./utils.ts";

export interface DiffViewerFile {
	readonly name: string;
	readonly fileDiff: FileDiffMetadata;
}
export interface DiffSourceFile {
	readonly name: string;
	readonly oldContents: string | null;
	readonly newContents: string | null;
}
export interface DiffViewerHandle {
	readonly scrollToFile: (name: string) => void;
}
interface DiffViewerProps {
	readonly files: readonly DiffViewerFile[];
	readonly ref?: Ref<DiffViewerHandle>;
	readonly onContentScroll?: (top: number) => void;
	readonly className?: string;
}
interface DiffStyle extends CSSProperties {
	readonly "--diffs-font-family": string;
	readonly "--diffs-header-font-family": string;
	readonly "--diffs-selection-color-override": string;
}
const viewStyle: DiffStyle = {
	height: "100%",
	overflow: "auto",
	"--diffs-font-family": "var(--font-mono)",
	"--diffs-header-font-family": "var(--font-sans)",
	"--diffs-selection-color-override": "var(--brand)",
};
const options: CodeViewReactOptions<undefined> = {
	theme: "pierre-light",
	diffStyle: "unified",
	stickyHeaders: true,
	layout: { paddingTop: 0, paddingBottom: 0, gap: 1 },
};

/** Shared rendering and file navigation; app-specific navigation lists remain outside. */
export function DiffViewer({
	files,
	ref,
	onContentScroll,
	className,
}: DiffViewerProps): ReactNode {
	const viewerRef = useRef<CodeViewHandle<undefined>>(null);
	const items = useMemo<CodeViewItem[]>(
		() =>
			files.map((file) => ({
				id: `diff:${file.name}`,
				type: "diff",
				fileDiff: file.fileDiff,
			})),
		[files],
	);
	useImperativeHandle(
		ref,
		() => ({
			scrollToFile(name: string): void {
				if (!files.some((file) => file.name === name)) return;
				viewerRef.current?.scrollTo({
					type: "item",
					id: `diff:${name}`,
					align: "start",
					behavior: "smooth-auto",
				});
			},
		}),
		[files],
	);
	return (
		<div
			className={cn("h-full min-h-0 min-w-0 flex-1", className)}
			onScrollCapture={(event) => {
				const target = event.target;
				if (
					target instanceof HTMLElement &&
					target.classList.contains("lithos-diff-viewer")
				)
					onContentScroll?.(target.scrollTop);
			}}
		>
			<CodeView
				ref={viewerRef}
				className="lithos-diff-viewer"
				items={items}
				style={viewStyle}
				options={options}
			/>
		</div>
	);
}

/** Native diff parsing accepts null for a file added or deleted at the transport boundary. */
export function parseDiffFiles(
	files: readonly DiffSourceFile[],
): readonly DiffViewerFile[] {
	return files.map((file) => ({
		name: file.name,
		fileDiff: parseDiffFromFile(
			file.oldContents === null
				? null
				: { name: file.name, contents: file.oldContents },
			file.newContents === null
				? null
				: { name: file.name, contents: file.newContents },
		),
	}));
}

export function diffStats(
	files: readonly DiffViewerFile[],
): Readonly<{ additions: number; deletions: number }> {
	let additions = 0;
	let deletions = 0;
	for (const file of files)
		for (const hunk of file.fileDiff.hunks) {
			additions += hunk.additionCount;
			deletions += hunk.deletionCount;
		}
	return { additions, deletions };
}
