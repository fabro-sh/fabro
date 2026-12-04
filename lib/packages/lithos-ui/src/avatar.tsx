// Based on the shadcn/ui avatar component, restyled for Lithos.
// Source: https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/bases/radix/ui/avatar.tsx
// Copyright (c) 2023 shadcn
// SPDX-License-Identifier: MIT (https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/LICENSE.md)

"use client";

import { Avatar as AvatarPrimitive } from "radix-ui";
import type * as React from "react";

import { cn } from "./utils.ts";

function Avatar({
	className,
	size = "default",
	...props
}: AvatarProps): React.ReactNode {
	return (
		<AvatarPrimitive.Root
			data-slot="avatar"
			data-size={size}
			className={cn(
				"group/avatar relative flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-full after:border after:border-border after:mix-blend-darken data-[size=lg]:size-10 data-[size=sm]:size-6 dark:after:mix-blend-lighten",
				className,
			)}
			{...props}
		/>
	);
}

function AvatarImage({
	className,
	...props
}: AvatarImageProps): React.ReactNode {
	return (
		<AvatarPrimitive.Image
			data-slot="avatar-image"
			className={cn(
				"aspect-square size-full rounded-full object-cover",
				className,
			)}
			{...props}
		/>
	);
}

function AvatarFallback({
	className,
	...props
}: AvatarFallbackProps): React.ReactNode {
	return (
		<AvatarPrimitive.Fallback
			data-slot="avatar-fallback"
			className={cn(
				"flex size-full items-center justify-center rounded-full bg-muted text-sm text-muted-foreground group-data-[size=sm]/avatar:text-xs",
				className,
			)}
			{...props}
		/>
	);
}

function AvatarBadge({
	className,
	...props
}: AvatarBadgeProps): React.ReactNode {
	return (
		<span
			data-slot="avatar-badge"
			className={cn(
				"absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground bg-blend-color ring-2 ring-background select-none",
				"group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
				"group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
				"group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
				className,
			)}
			{...props}
		/>
	);
}

function AvatarGroup({
	className,
	...props
}: AvatarGroupProps): React.ReactNode {
	return (
		<div
			data-slot="avatar-group"
			className={cn(
				"group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
				className,
			)}
			{...props}
		/>
	);
}

function AvatarGroupCount({
	className,
	...props
}: AvatarGroupCountProps): React.ReactNode {
	return (
		<div
			data-slot="avatar-group-count"
			className={cn(
				"relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm text-muted-foreground ring-2 ring-background group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3",
				className,
			)}
			{...props}
		/>
	);
}

export {
	Avatar,
	AvatarBadge,
	AvatarFallback,
	AvatarGroup,
	AvatarGroupCount,
	AvatarImage,
};

type AvatarPropsBase = React.ComponentProps<typeof AvatarPrimitive.Root> & {
	readonly size?: "default" | "sm" | "lg";
};
interface AvatarProps extends Readonly<AvatarPropsBase> {}
type AvatarImagePropsBase = React.ComponentProps<typeof AvatarPrimitive.Image>;
interface AvatarImageProps extends Readonly<AvatarImagePropsBase> {}
type AvatarFallbackPropsBase = React.ComponentProps<
	typeof AvatarPrimitive.Fallback
>;
interface AvatarFallbackProps extends Readonly<AvatarFallbackPropsBase> {}
type AvatarBadgePropsBase = React.ComponentProps<"span">;
interface AvatarBadgeProps extends Readonly<AvatarBadgePropsBase> {}
type AvatarGroupPropsBase = React.ComponentProps<"div">;
interface AvatarGroupProps extends Readonly<AvatarGroupPropsBase> {}
type AvatarGroupCountPropsBase = React.ComponentProps<"div">;
interface AvatarGroupCountProps extends Readonly<AvatarGroupCountPropsBase> {}
