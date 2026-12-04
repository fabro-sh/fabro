// Based on the shadcn/ui tooltip component, restyled for Lithos.
// Source: https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/bases/radix/ui/tooltip.tsx
// Copyright (c) 2023 shadcn
// SPDX-License-Identifier: MIT (https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/LICENSE.md)

"use client";

import { Tooltip as TooltipPrimitive } from "radix-ui";
import type * as React from "react";

import { cn } from "./utils.ts";

function TooltipProvider({
	delayDuration = 0,
	...props
}: TooltipProviderProps): React.ReactNode {
	return (
		<TooltipPrimitive.Provider
			data-slot="tooltip-provider"
			delayDuration={delayDuration}
			{...props}
		/>
	);
}

function Tooltip({ ...props }: TooltipProps): React.ReactNode {
	return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger({ ...props }: TooltipTriggerProps): React.ReactNode {
	return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
	className,
	sideOffset = 0,
	children,
	...props
}: TooltipContentProps): React.ReactNode {
	return (
		<TooltipPrimitive.Portal>
			<TooltipPrimitive.Content
				data-slot="tooltip-content"
				sideOffset={sideOffset}
				className={cn(
					"z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
					className,
				)}
				{...props}
			>
				{children}
				<TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
			</TooltipPrimitive.Content>
		</TooltipPrimitive.Portal>
	);
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };

type TooltipProviderPropsBase = React.ComponentProps<
	typeof TooltipPrimitive.Provider
>;
interface TooltipProviderProps extends Readonly<TooltipProviderPropsBase> {}
type TooltipPropsBase = React.ComponentProps<typeof TooltipPrimitive.Root>;
interface TooltipProps extends Readonly<TooltipPropsBase> {}
type TooltipTriggerPropsBase = React.ComponentProps<
	typeof TooltipPrimitive.Trigger
>;
interface TooltipTriggerProps extends Readonly<TooltipTriggerPropsBase> {}
type TooltipContentPropsBase = React.ComponentProps<
	typeof TooltipPrimitive.Content
>;
interface TooltipContentProps extends Readonly<TooltipContentPropsBase> {}
