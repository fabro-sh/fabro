// Based on the shadcn/ui command component, restyled for Lithos.
// Source: https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/bases/radix/ui/command.tsx
// Copyright (c) 2023 shadcn
// SPDX-License-Identifier: MIT (https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/LICENSE.md)

"use client";

import { Command as CommandPrimitive } from "cmdk";
import { CheckIcon, SearchIcon } from "lucide-react";
import type * as React from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "./dialog.tsx";
import { InputGroup, InputGroupAddon } from "./input-group.tsx";
import { cn } from "./utils.ts";
import { useDocumentKeydown } from "./widget-effects.ts";

function Command({ className, ...props }: CommandProps): React.ReactNode {
	return (
		<CommandPrimitive
			data-slot="command"
			className={cn(
				"flex size-full flex-col overflow-hidden rounded-xl! bg-popover p-1 text-popover-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function CommandDialog({
	title = "Command Palette",
	description = "Search for a command to run...",
	children,
	className,
	showCloseButton = false,
	...props
}: CommandDialogProps): React.ReactNode {
	return (
		<Dialog {...props}>
			<DialogHeader className="sr-only">
				<DialogTitle>{title}</DialogTitle>
				<DialogDescription>{description}</DialogDescription>
			</DialogHeader>
			<DialogContent
				className={cn(
					"top-1/3 translate-y-0 overflow-hidden rounded-xl! p-0",
					className,
				)}
				showCloseButton={showCloseButton}
			>
				{children}
			</DialogContent>
		</Dialog>
	);
}

function CommandInput({
	className,
	...props
}: CommandInputProps): React.ReactNode {
	return (
		<div data-slot="command-input-wrapper" className="p-1 pb-0">
			<InputGroup className="h-8! rounded-lg! border-input/30 bg-input/30 shadow-none! *:data-[slot=input-group-addon]:pl-2!">
				<CommandPrimitive.Input
					data-slot="command-input"
					className={cn(
						"w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
						className,
					)}
					{...props}
				/>
				<InputGroupAddon>
					<SearchIcon className="size-4 shrink-0 opacity-50" />
				</InputGroupAddon>
			</InputGroup>
		</div>
	);
}

function CommandList({
	className,
	...props
}: CommandListProps): React.ReactNode {
	return (
		<CommandPrimitive.List
			data-slot="command-list"
			className={cn(
				"no-scrollbar max-h-72 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none",
				className,
			)}
			{...props}
		/>
	);
}

function CommandEmpty({
	className,
	...props
}: CommandEmptyProps): React.ReactNode {
	return (
		<CommandPrimitive.Empty
			data-slot="command-empty"
			className={cn("py-6 text-center text-sm", className)}
			{...props}
		/>
	);
}

function CommandGroup({
	className,
	...props
}: CommandGroupProps): React.ReactNode {
	return (
		<CommandPrimitive.Group
			data-slot="command-group"
			className={cn(
				"overflow-hidden p-1 text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function CommandSeparator({
	className,
	...props
}: CommandSeparatorProps): React.ReactNode {
	return (
		<CommandPrimitive.Separator
			data-slot="command-separator"
			className={cn("-mx-1 h-px bg-border", className)}
			{...props}
		/>
	);
}

function CommandItem({
	className,
	children,
	...props
}: CommandItemProps): React.ReactNode {
	return (
		<CommandPrimitive.Item
			data-slot="command-item"
			className={cn(
				"group/command-item relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none in-data-[slot=dialog-content]:rounded-lg! data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-muted data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-foreground",
				className,
			)}
			{...props}
		>
			{children}
			<CheckIcon className="ml-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" />
		</CommandPrimitive.Item>
	);
}

function CommandShortcut({
	className,
	...props
}: CommandShortcutProps): React.ReactNode {
	return (
		<span
			data-slot="command-shortcut"
			className={cn(
				"ml-auto text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

/**
 * The app's ⌘K search: a CommandDialog holding a Command with its input,
 * list, and empty line. Children are the CommandGroups, such as CommandPages
 * and the app's own groups.
 */
export function SearchDialog({
	open,
	onOpenChange,
	title = "Search",
	description = "Search pages",
	placeholder = "Search pages…",
	empty = "No results found.",
	children,
}: SearchDialogProps): React.ReactNode {
	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			title={title}
			description={description}
		>
			<Command>
				<CommandInput placeholder={placeholder} />
				<CommandList>
					<CommandEmpty>{empty}</CommandEmpty>
					{children}
				</CommandList>
			</Command>
		</CommandDialog>
	);
}

/** A "Go to" group listing the app's pages, each with its icon. */
export function CommandPages({
	pages,
	onSelect,
	heading = "Go to",
}: CommandPagesProps): React.ReactNode {
	return (
		<CommandGroup heading={heading}>
			{pages.map(({ label, href, icon: Icon }) => (
				<CommandItem key={href} onSelect={() => onSelect(href)}>
					<Icon aria-hidden />
					{label}
				</CommandItem>
			))}
		</CommandGroup>
	);
}

/**
 * Calls onToggle when ⌘K (Ctrl+K off the Mac) is pressed anywhere in the
 * document, for opening and closing the app's search. `key` changes the letter.
 */
export function useCommandShortcut(onToggle: () => void, key = "k"): void {
	useDocumentKeydown((event) => {
		if (event.key === key && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			onToggle();
		}
	});
}

export {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
	CommandShortcut,
};

type CommandPropsBase = React.ComponentProps<typeof CommandPrimitive>;
interface CommandProps extends Readonly<CommandPropsBase> {}
type CommandDialogPropsBase = React.ComponentProps<typeof Dialog> & {
	readonly title?: string;
	readonly description?: string;
	readonly className?: string;
	readonly showCloseButton?: boolean;
};
interface CommandDialogProps extends Readonly<CommandDialogPropsBase> {}
type CommandInputPropsBase = React.ComponentProps<
	typeof CommandPrimitive.Input
>;
interface CommandInputProps extends Readonly<CommandInputPropsBase> {}
type CommandListPropsBase = React.ComponentProps<typeof CommandPrimitive.List>;
interface CommandListProps extends Readonly<CommandListPropsBase> {}
type CommandEmptyPropsBase = React.ComponentProps<
	typeof CommandPrimitive.Empty
>;
interface CommandEmptyProps extends Readonly<CommandEmptyPropsBase> {}
type CommandGroupPropsBase = React.ComponentProps<
	typeof CommandPrimitive.Group
>;
interface CommandGroupProps extends Readonly<CommandGroupPropsBase> {}
type CommandSeparatorPropsBase = React.ComponentProps<
	typeof CommandPrimitive.Separator
>;
interface CommandSeparatorProps extends Readonly<CommandSeparatorPropsBase> {}
type CommandItemPropsBase = React.ComponentProps<typeof CommandPrimitive.Item>;
interface CommandItemProps extends Readonly<CommandItemPropsBase> {}
type CommandShortcutPropsBase = React.ComponentProps<"span">;
interface CommandShortcutProps extends Readonly<CommandShortcutPropsBase> {}

/** A page in CommandPages: its label, icon, and where it lives. */
export interface CommandPage {
	readonly label: string;
	readonly href: string;
	readonly icon: React.ComponentType<{
		readonly className?: string;
		readonly "aria-hidden"?: boolean;
	}>;
}
interface SearchDialogProps {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	/** The dialog's accessible title. */
	readonly title?: string;
	/** The dialog's accessible description, such as "Search rules and pages". */
	readonly description?: string;
	readonly placeholder?: string;
	/** The line shown when nothing matches. */
	readonly empty?: React.ReactNode;
	readonly children: React.ReactNode;
}
interface CommandPagesProps {
	readonly pages: readonly CommandPage[];
	/** Goes to the page's href; the app also closes the dialog. */
	readonly onSelect: (href: string) => void;
	readonly heading?: string;
}
