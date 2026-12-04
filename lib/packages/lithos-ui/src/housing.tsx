"use client";

import type * as React from "react";
import { createContext, useContext } from "react";

import { folioLabel } from "./styles.ts";
import { cn } from "./utils.ts";

/**
 * The chamfered panel: a Sheet inside a 1px Subtle Blue frame, both cut at
 * 12px. Use it for notices, summaries, and empty states. className sizes and
 * places the frame; innerClassName lays out the Sheet.
 */
export function Housing({
	children,
	className,
	innerClassName,
}: HousingProps): React.ReactNode {
	return (
		<div className={cn("clip-chamfer-lg bg-brand-subtle/50 p-px", className)}>
			<div className={cn("clip-chamfer-lg bg-card", innerClassName)}>
				{children}
			</div>
		</div>
	);
}

/**
 * One line the reader needs before the page's content, in a Housing: a 16px
 * icon, then the text. `tone="attention"` frames it in amber for something
 * the reader must act on elsewhere; the default frame is Subtle Blue.
 */
export function Notice({
	icon: Icon,
	tone = "default",
	className,
	children,
}: NoticeProps): React.ReactNode {
	const attention = tone === "attention";
	return (
		<Housing
			className={cn(attention && "bg-attention/50", className)}
			innerClassName="flex items-start gap-3 px-4 py-3"
		>
			<Icon
				aria-hidden
				className={cn(
					"mt-0.5 size-4 shrink-0",
					attention ? "text-attention" : "text-foreground",
				)}
			/>
			<p className="text-2sm text-foreground">{children}</p>
		</Housing>
	);
}

interface ProductIdentity {
	readonly name: string | undefined;
	readonly mark: React.ReactNode;
}

const ProductContext = createContext<ProductIdentity>({
	name: undefined,
	mark: null,
});

/**
 * States the app's identity once for everything below: its name, which
 * DocumentTitle ends every browser tab title with, and its mark, which every
 * EmptyState shows by default. Pass the mark sized and centered, such as
 * <ProductMark product="fabro" className="mx-auto size-10 opacity-80" />.
 */
export function ProductProvider({
	name,
	mark,
	children,
}: ProductProviderProps): React.ReactNode {
	return <ProductContext value={{ name, mark }}>{children}</ProductContext>;
}

/**
 * Sets only the product mark that every EmptyState below shows. Kept for
 * apps that predate ProductProvider; new apps pass a name there too.
 */
export function ProductMarkProvider({
	mark,
	children,
}: ProductMarkProviderProps): React.ReactNode {
	return (
		<ProductContext value={{ name: undefined, mark }}>
			{children}
		</ProductContext>
	);
}

/** The product name from ProductProvider, or undefined outside one. */
export function useProductName(): string | undefined {
	return useContext(ProductContext).name;
}

/** The product mark from ProductProvider, or null outside one. */
export function useProductMark(): React.ReactNode {
	return useContext(ProductContext).mark;
}

/**
 * A Housing that fills its space with one centered message: the product
 * mark from ProductMarkProvider (or a `mark` of its own), a folio label or a heading, a line of text, and an optional action.
 * Use it for pages that are empty, turned off, or not built yet. Give the
 * page column flex-col and pass className "min-h-0 flex-1" to fill it.
 */
export function EmptyState({
	mark,
	label,
	heading,
	children,
	action,
	className,
}: EmptyStateProps): React.ReactNode {
	const productMark = useContext(ProductContext).mark;
	return (
		<Housing
			innerClassName="flex h-full items-center justify-center"
			{...(className === undefined ? {} : { className })}
		>
			<div className="px-6 py-16 text-center">
				{mark ?? productMark}
				{label && <p className={cn(folioLabel, "mt-4")}>{label}</p>}
				{heading && (
					<h2 className="mt-5 font-heading text-lg font-semibold">{heading}</h2>
				)}
				{children && (
					<p className="mx-auto mt-1 max-w-sm text-2sm text-muted-foreground">
						{children}
					</p>
				)}
				{action}
			</div>
		</Housing>
	);
}

interface HousingProps {
	readonly children: React.ReactNode;
	readonly className?: string;
	readonly innerClassName?: string;
}
interface NoticeProps {
	readonly icon: React.ComponentType<{
		readonly className?: string;
		readonly "aria-hidden"?: boolean;
	}>;
	readonly tone?: "default" | "attention";
	readonly className?: string;
	readonly children: React.ReactNode;
}
interface ProductProviderProps {
	/** The product's name, such as "Fabro". */
	readonly name: string;
	readonly mark: React.ReactNode;
	readonly children: React.ReactNode;
}
interface ProductMarkProviderProps {
	readonly mark: React.ReactNode;
	readonly children: React.ReactNode;
}
interface EmptyStateProps {
	/** Replaces the product mark, such as with an icon that names the state. */
	readonly mark?: React.ReactNode;
	/** A small uppercase state name, such as "Turned off". */
	readonly label?: React.ReactNode;
	/** A title-type heading, for an empty state that invites the first action. */
	readonly heading?: React.ReactNode;
	/** One or two short sentences. */
	readonly children?: React.ReactNode;
	/** A button or link below the text; give it its own top margin, such as mt-4. */
	readonly action?: React.ReactNode;
	readonly className?: string;
}
