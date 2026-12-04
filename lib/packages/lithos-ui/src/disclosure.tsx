"use client";

import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { Action } from "./action.tsx";
import { cn } from "./utils.ts";

/**
 * The state behind any show-and-hide control. Spread `triggerProps` on the
 * button that toggles and pass the whole result to DisclosurePanel. Use it
 * directly when the trigger is a whole row; Disclosure is the labelled
 * toggle built on it.
 */
export function useDisclosure(defaultOpen = false): DisclosureState {
	const [open, setOpen] = useState(defaultOpen);
	const panelId = useId();
	return {
		open,
		setOpen,
		panelId,
		triggerProps: {
			"aria-expanded": open,
			"aria-controls": panelId,
			onClick: () => setOpen((current) => !current),
		},
	};
}

/** The chevron that turns a quarter as its disclosure opens. Size it with className. */
export function DisclosureChevron({
	open,
	className,
}: DisclosureChevronProps): ReactNode {
	return (
		<ChevronRight
			aria-hidden
			className={cn(
				"size-3 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none",
				open && "rotate-90",
				className,
			)}
		/>
	);
}

/** The disclosed content, faded in while open and unmounted while closed. */
export function DisclosurePanel({
	disclosure,
	className,
	children,
}: DisclosurePanelProps): ReactNode {
	if (!disclosure.open) return null;
	return (
		<div
			id={disclosure.panelId}
			className={cn(
				"duration-200 ease-out animate-in fade-in motion-reduce:animate-none",
				className,
			)}
		>
			{children}
		</div>
	);
}

/** A labelled toggle for optional detail; collapsed children are unmounted. */
export function Disclosure({
	label,
	children,
	defaultOpen = false,
	className,
}: DisclosureProps): ReactNode {
	const disclosure = useDisclosure(defaultOpen);
	return (
		<div className={className}>
			<Action
				type="button"
				{...disclosure.triggerProps}
				className="-ml-1 flex h-6 items-center gap-1.5 rounded-sm px-1 hover:text-foreground"
			>
				<DisclosureChevron open={disclosure.open} />
				{label}
			</Action>
			<DisclosurePanel disclosure={disclosure} className="mt-3 space-y-4">
				{children}
			</DisclosurePanel>
		</div>
	);
}

export interface DisclosureState {
	readonly open: boolean;
	readonly setOpen: (open: boolean) => void;
	readonly panelId: string;
	readonly triggerProps: {
		readonly "aria-expanded": boolean;
		readonly "aria-controls": string;
		readonly onClick: () => void;
	};
}
interface DisclosureChevronProps {
	readonly open: boolean;
	readonly className?: string;
}
interface DisclosurePanelProps {
	readonly disclosure: DisclosureState;
	readonly className?: string;
	readonly children: ReactNode;
}
interface DisclosureProps {
	readonly label: ReactNode;
	readonly children: ReactNode;
	readonly defaultOpen?: boolean;
	readonly className?: string;
}
