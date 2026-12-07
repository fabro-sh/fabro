"use client";

import { ChevronDown, Ellipsis, Info, X } from "lucide-react";
import type * as React from "react";
import { useId, useRef, useState } from "react";
import { Button } from "./button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { field, focusRing, folioLabel, folioSm } from "./styles.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { useMountEffect } from "./use-mount-effect.ts";
import { cn } from "./utils.ts";
import { useConfirmationFocus } from "./widget-effects.ts";

/**
 * Icon plus uppercase mono label in the phase hue — color never travels alone.
 * Apps keep their stamps as tables of StampSpec and spread one in.
 */
export function Stamp({
	icon: Icon,
	label,
	tone,
	className,
}: StampProps): React.ReactNode {
	return (
		<span className={cn("flex shrink-0 items-center gap-1.5", tone, className)}>
			{Icon && <Icon aria-hidden className="size-3.5" />}
			<span className="font-mono text-[10px] tracking-[0.02em] uppercase">
				{label}
			</span>
		</span>
	);
}

/**
 * A ledger: folio heading, an optional control at the head, then rows on
 * Sheet white between hairlines. No lead sentence: the heading and the rows
 * explain themselves (user direction, 2026-09-03). A `hint` carries the one
 * line a reader may need in an info bubble beside the heading; `aside` sits
 * there too, such as a count.
 */
export function Ledger({
	title,
	hint,
	aside,
	action,
	children,
	className,
}: LedgerProps): React.ReactNode {
	const headingId = useId();
	return (
		<section className={className} aria-labelledby={headingId}>
			{/* 40px with the 12px gap below, so the folio label and the ledger's top
          hairline land on the same lines whether the head carries a 28px
          button, a hint, or nothing. Sections used to sit 11px lower when a
          button was present (user report, 2026-09-04). */}
			<div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 pb-3">
				<div className="flex min-w-0 flex-1 items-center gap-1.5">
					<h2 id={headingId} className={folioLabel}>
						{title}
					</h2>
					{hint && <Hint text={hint} />}
					{aside}
				</div>
				{action && (
					<div className="flex shrink-0 items-center gap-2">{action}</div>
				)}
			</div>
			{children}
		</section>
	);
}

/** Rows on Sheet white between hairlines. */
export function Rows({ children, className }: RowsProps): React.ReactNode {
	return (
		<div
			className={cn(
				"divide-y divide-border border-y border-border bg-card",
				className,
			)}
		>
			{children}
		</div>
	);
}

/** A small info glyph whose tooltip carries the one line a row may need. */
export function Hint({ text }: HintProps): React.ReactNode {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<button
					type="button"
					aria-label={text}
					className="inline-flex rounded-xs text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
				>
					<Info aria-hidden className="size-3.5" />
				</button>
			</TooltipTrigger>
			<TooltipContent>{text}</TooltipContent>
		</Tooltip>
	);
}

/** One settings row: label · fact · control. Every row is at least 56px tall. */
export function Row({
	label,
	hint,
	htmlFor,
	fact,
	note,
	control,
}: RowProps): React.ReactNode {
	const Label = htmlFor ? "label" : "span";
	return (
		<div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:flex-nowrap">
			<span className="flex w-full shrink-0 items-center gap-1.5 sm:w-36">
				<Label
					{...(htmlFor === undefined ? {} : { htmlFor: htmlFor })}
					className="text-2sm font-medium text-foreground"
				>
					{label}
				</Label>
				{hint && <Hint text={hint} />}
			</span>
			<div className="min-w-0 flex-1">
				{fact && (
					<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
						{fact}
					</div>
				)}
				{note && (
					<p className="mt-0.5 text-2sm text-muted-foreground">{note}</p>
				)}
			</div>
			{control && (
				<div className="flex shrink-0 items-center gap-2">{control}</div>
			)}
		</div>
	);
}

/** Ask in the row itself; a dialog would interrupt for nothing. */
export function InlineConfirm({
	label,
	question,
	onConfirm,
	tone = "text-destructive",
	size = "sm",
}: InlineConfirmProps): React.ReactNode {
	const [asking, setAsking] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const yesRef = useRef<HTMLButtonElement>(null);
	useConfirmationFocus({ asking, confirmationRef: yesRef });
	if (!asking) {
		return (
			<Button
				ref={triggerRef}
				variant="ghost"
				size={size}
				onClick={() => setAsking(true)}
				className="text-muted-foreground hover:text-foreground"
			>
				{label}
			</Button>
		);
	}
	return (
		// biome-ignore lint/a11y/useSemanticElements: This inline confirmation group uses a span to preserve its placement within a settings row.
		<span
			role="group"
			aria-label={question}
			className="flex items-center gap-1 animate-in fade-in duration-150"
		>
			<span className={cn(folioSm, "text-foreground")}>{question}</span>
			<Button
				ref={yesRef}
				variant="ghost"
				size={size}
				onClick={onConfirm}
				className={cn(tone, "hover:bg-destructive/10", tone)}
			>
				Yes
			</Button>
			<Button
				variant="ghost"
				size={size}
				onClick={() => {
					setAsking(false);
					requestAnimationFrame(() => triggerRef.current?.focus());
				}}
				className="text-muted-foreground"
			>
				No
			</Button>
		</span>
	);
}

/** A row's actions, behind one ⋯ trigger at the row's end. */
export function RowMenu({ label, items }: RowMenuProps): React.ReactNode {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={label}
					className="text-muted-foreground"
				>
					<Ellipsis aria-hidden />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" collisionPadding={8} className="w-48">
				{items.map((item) => (
					<DropdownMenuItem
						key={item.label}
						onSelect={item.onSelect}
						disabled={item.disabled ?? false}
						className={cn(
							item.destructive && "text-destructive focus:text-destructive",
						)}
					>
						{item.label}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A segmented control in the request form's grammar. */
export function Segmented<T extends string>({
	labelId,
	value,
	onChange,
	options,
}: SegmentedProps<T>): React.ReactNode {
	return (
		<fieldset
			aria-labelledby={labelId}
			className="flex divide-x divide-border rounded-md border border-border bg-card"
		>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					aria-pressed={value === option.value}
					onClick={() => onChange(option.value)}
					className={cn(
						"flex h-8 items-center gap-1.5 px-2.5 font-mono text-[10px] tracking-[0.02em] uppercase transition-colors duration-150 first:rounded-l-[3px] last:rounded-r-[3px]",
						focusRing,
						value === option.value
							? "bg-brand-subtle/25 text-brand-ink"
							: "text-muted-foreground hover:bg-accent hover:text-foreground",
					)}
				>
					{option.label}
					{option.hint && (
						<span className="text-muted-foreground normal-case tracking-normal">
							{option.hint}
						</span>
					)}
				</button>
			))}
		</fieldset>
	);
}

/** A native select wearing the statutory field. */
export function Select({
	id,
	value,
	onChange,
	children,
	className,
	appearance = "field",
	...rest
}: SelectProps): React.ReactNode {
	if (appearance === "native")
		return (
			<select
				id={id}
				value={value}
				onChange={onChange}
				className={cn(focusRing, className)}
				{...rest}
			>
				{children}
			</select>
		);
	return (
		<span className={cn("relative inline-flex", className)}>
			<select
				id={id}
				value={value}
				onChange={onChange}
				className={cn(
					field,
					"appearance-none pr-8 font-mono tracking-[0.02em]",
				)}
				{...rest}
			>
				{children}
			</select>
			<ChevronDown
				aria-hidden
				className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
			/>
		</span>
	);
}

export function RowConfirm({
	question,
	onConfirm,
	onCancel,
}: RowConfirmProps): React.ReactNode {
	const yesRef = useRef<HTMLButtonElement>(null);
	useMountEffect(() => yesRef.current?.focus());
	return (
		// biome-ignore lint/a11y/useSemanticElements: This inline confirmation group uses a span to preserve its placement within a settings row.
		<span
			role="group"
			aria-label={question}
			className="flex items-center gap-1 animate-in fade-in duration-150"
		>
			<span className={cn(folioSm, "text-foreground")}>{question}</span>
			<Button
				type="button"
				ref={yesRef}
				variant="ghost"
				size="sm"
				onClick={onConfirm}
				className="text-destructive hover:bg-destructive/10 hover:text-destructive"
			>
				Yes
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				onClick={onCancel}
				className="text-muted-foreground"
			>
				No
			</Button>
		</span>
	);
}

export function InlineForm({
	title,
	onClose,
	onSubmit,
	children,
}: InlineFormProps): React.ReactNode {
	return (
		<form
			aria-label={title}
			onSubmit={(event) => {
				event.preventDefault();
				onSubmit();
			}}
			className="animate-in fade-in duration-200 border-b border-border bg-card"
		>
			<div className="flex h-10 items-center gap-3 border-b border-border px-4">
				<h3 className={folioLabel}>{title}</h3>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label="Close"
					onClick={onClose}
					className="ml-auto"
				>
					<X aria-hidden />
				</Button>
			</div>
			<div className="space-y-4 px-4 py-4">{children}</div>
		</form>
	);
}

/**
 * A ledger's column heads in small folio type, one span per column, each with
 * the same width class as its column in the rows. Hidden on phones, where
 * rows drop columns, and from assistive technology, since each row names its
 * own cells.
 */
export function ColumnHeads({ children }: ColumnHeadsProps): React.ReactNode {
	return (
		<div
			aria-hidden
			className={cn(
				folioSm,
				"flex h-8 items-center gap-4 border-b border-border px-4 max-sm:hidden",
			)}
		>
			{children}
		</div>
	);
}

/**
 * A ledger with columns: the sheet, its ColumnHeads, and the rows as a list.
 * `before` sits at the top of the sheet, such as an inline add form. `empty`,
 * when given, replaces the heads and rows with one centered line.
 */
export function LedgerTable({
	columns,
	before,
	empty,
	className,
	children,
}: LedgerTableProps): React.ReactNode {
	return (
		<div className={cn("border-y border-border bg-card", className)}>
			{before}
			{empty ? (
				<div className="px-4 py-6 text-center text-2sm text-muted-foreground">
					{empty}
				</div>
			) : (
				<>
					<ColumnHeads>
						{columns.map((column, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a fixed column set; spacer columns have no label.
							<span key={index} className={column.className}>
								{column.label}
							</span>
						))}
					</ColumnHeads>
					<ul className="divide-y divide-border">{children}</ul>
				</>
			)}
		</div>
	);
}

/** What a Stamp says: its icon, its label, and the text color class of its hue. */
export interface StampSpec {
	readonly icon?:
		| React.ComponentType<{ readonly className?: string }>
		| undefined;
	readonly label: string;
	readonly tone: string;
}
interface StampProps extends StampSpec {
	readonly className?: string;
}
interface LedgerProps {
	readonly title: React.ReactNode;
	/** One line in an info bubble beside the heading. */
	readonly hint?: string;
	/** Beside the heading, such as a count. */
	readonly aside?: React.ReactNode;
	/** A control at the far end of the head. */
	readonly action?: React.ReactNode;
	readonly children: React.ReactNode;
	readonly className?: string;
}
interface RowsProps {
	readonly children: React.ReactNode;
	readonly className?: string;
}
interface HintProps {
	readonly text: string;
}
interface RowProps {
	readonly label: string;
	/** one line, in an info tooltip beside the label */
	readonly hint?: string;
	readonly htmlFor?: string;
	readonly fact?: React.ReactNode;
	readonly note?: React.ReactNode;
	readonly control?: React.ReactNode;
}
interface InlineConfirmProps {
	readonly label: string;
	readonly question: string;
	readonly onConfirm: () => void;
	readonly tone?: string;
	readonly size?: "sm" | "xs";
}
interface RowMenuProps {
	readonly label: string;
	readonly items: readonly {
		readonly label: string;
		readonly onSelect: () => void;
		readonly destructive?: boolean;
		readonly disabled?: boolean;
	}[];
}
interface SegmentedProps<T extends string> {
	readonly labelId: string;
	readonly value: T;
	readonly onChange: (value: T) => void;
	readonly options: readonly {
		readonly value: T;
		readonly label: string;
		readonly hint?: string;
	}[];
}
interface RowConfirmProps {
	readonly question: string;
	readonly onConfirm: () => void;
	readonly onCancel: () => void;
}
interface InlineFormProps {
	readonly title: string;
	readonly onClose: () => void;
	readonly onSubmit: () => void;
	readonly children: React.ReactNode;
}
interface ColumnHeadsProps {
	readonly children: React.ReactNode;
}
/** One column: its head, which may be empty for a spacer, and the width class its cells share. */
export interface LedgerColumn {
	readonly label?: React.ReactNode;
	readonly className?: string;
}
interface LedgerTableProps {
	readonly columns: readonly LedgerColumn[];
	readonly before?: React.ReactNode;
	readonly empty?: React.ReactNode;
	readonly className?: string;
	readonly children?: React.ReactNode;
}

type SelectPropsBase = React.ComponentProps<"select"> & {
	readonly appearance?: "field" | "native";
};
interface SelectProps extends Readonly<SelectPropsBase> {}
