// Based on the shadcn/ui dialog component, restyled for Lithos.
// Source: https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/bases/radix/ui/dialog.tsx
// Copyright (c) 2023 shadcn
// SPDX-License-Identifier: MIT (https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/LICENSE.md)

"use client";

import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type * as React from "react";
import { Button } from "./button.tsx";
import { cn } from "./utils.ts";

function Dialog({ ...props }: DialogProps): React.ReactNode {
	return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: DialogTriggerProps): React.ReactNode {
	return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: DialogPortalProps): React.ReactNode {
	return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: DialogCloseProps): React.ReactNode {
	return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
	className,
	...props
}: DialogOverlayProps): React.ReactNode {
	return (
		<DialogPrimitive.Overlay
			data-slot="dialog-overlay"
			className={cn(
				"fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
				className,
			)}
			{...props}
		/>
	);
}

function DialogContent({
	className,
	children,
	showCloseButton = true,
	...props
}: DialogContentProps): React.ReactNode {
	return (
		<DialogPortal>
			<DialogOverlay />
			<DialogPrimitive.Content
				data-slot="dialog-content"
				className={cn(
					"fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
					className,
				)}
				{...props}
			>
				{children}
				{showCloseButton && (
					<DialogPrimitive.Close data-slot="dialog-close" asChild>
						<Button
							variant="ghost"
							className="absolute top-2 right-2"
							size="icon-sm"
						>
							<XIcon />
							<span className="sr-only">Close</span>
						</Button>
					</DialogPrimitive.Close>
				)}
			</DialogPrimitive.Content>
		</DialogPortal>
	);
}

function DialogHeader({
	className,
	...props
}: DialogHeaderProps): React.ReactNode {
	return (
		<div
			data-slot="dialog-header"
			className={cn("flex flex-col gap-2", className)}
			{...props}
		/>
	);
}

function DialogFooter({
	className,
	showCloseButton = false,
	children,
	...props
}: DialogFooterProps): React.ReactNode {
	return (
		<div
			data-slot="dialog-footer"
			className={cn(
				"-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
				className,
			)}
			{...props}
		>
			{children}
			{showCloseButton && (
				<DialogPrimitive.Close asChild>
					<Button variant="outline">Close</Button>
				</DialogPrimitive.Close>
			)}
		</div>
	);
}

function DialogTitle({
	className,
	...props
}: DialogTitleProps): React.ReactNode {
	return (
		<DialogPrimitive.Title
			data-slot="dialog-title"
			className={cn(
				"font-heading text-base leading-none font-medium",
				className,
			)}
			{...props}
		/>
	);
}

function DialogDescription({
	className,
	...props
}: DialogDescriptionProps): React.ReactNode {
	return (
		<DialogPrimitive.Description
			data-slot="dialog-description"
			className={cn(
				"text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
				className,
			)}
			{...props}
		/>
	);
}

export {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogOverlay,
	DialogPortal,
	DialogTitle,
	DialogTrigger,
};

type DialogPropsBase = React.ComponentProps<typeof DialogPrimitive.Root>;
interface DialogProps extends Readonly<DialogPropsBase> {}
type DialogTriggerPropsBase = React.ComponentProps<
	typeof DialogPrimitive.Trigger
>;
interface DialogTriggerProps extends Readonly<DialogTriggerPropsBase> {}
type DialogPortalPropsBase = React.ComponentProps<
	typeof DialogPrimitive.Portal
>;
interface DialogPortalProps extends Readonly<DialogPortalPropsBase> {}
type DialogClosePropsBase = React.ComponentProps<typeof DialogPrimitive.Close>;
interface DialogCloseProps extends Readonly<DialogClosePropsBase> {}
type DialogOverlayPropsBase = React.ComponentProps<
	typeof DialogPrimitive.Overlay
>;
interface DialogOverlayProps extends Readonly<DialogOverlayPropsBase> {}
type DialogContentPropsBase = React.ComponentProps<
	typeof DialogPrimitive.Content
> & {
	readonly showCloseButton?: boolean;
};
interface DialogContentProps extends Readonly<DialogContentPropsBase> {}
type DialogHeaderPropsBase = React.ComponentProps<"div">;
interface DialogHeaderProps extends Readonly<DialogHeaderPropsBase> {}
type DialogFooterPropsBase = React.ComponentProps<"div"> & {
	readonly showCloseButton?: boolean;
};
interface DialogFooterProps extends Readonly<DialogFooterPropsBase> {}
type DialogTitlePropsBase = React.ComponentProps<typeof DialogPrimitive.Title>;
interface DialogTitleProps extends Readonly<DialogTitlePropsBase> {}
type DialogDescriptionPropsBase = React.ComponentProps<
	typeof DialogPrimitive.Description
>;
interface DialogDescriptionProps extends Readonly<DialogDescriptionPropsBase> {}
