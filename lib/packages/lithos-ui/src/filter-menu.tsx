"use client";

import { ChevronDown } from "lucide-react";
import type * as React from "react";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { Action } from "./action.tsx";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { mono, monoSm } from "./styles.ts";
import { cn } from "./utils.ts";

type Icon = ComponentType<{ readonly className?: string }>;

export interface FilterTriggerProps
	extends Readonly<ComponentProps<typeof Action>> {
	readonly active?: boolean;
	readonly icon?: Icon;
	readonly showChevron?: boolean;
}

/** Shared trigger geometry for single- and multi-select filters. */
export function FilterTrigger({
	active,
	icon: Icon,
	showChevron,
	className,
	children,
	...props
}: FilterTriggerProps): React.ReactNode {
	return (
		<Action
			type="button"
			className={cn(
				mono,
				"flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 uppercase transition-colors duration-150",
				active
					? "border-brand-subtle bg-brand-subtle/25 text-brand-ink"
					: "border-input bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
				className,
			)}
			{...props}
		>
			{Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
			{children}
			{showChevron && (
				<ChevronDown aria-hidden className="size-3 shrink-0 opacity-70" />
			)}
		</Action>
	);
}

export interface FilterOption<T extends string = string> {
	readonly value: T;
	readonly label: string;
	readonly count?: ReactNode;
	readonly dot?: string;
	readonly icon?: Icon;
	readonly disabled?: boolean;
}

interface FilterPresentation {
	readonly label: string;
	readonly icon?: Icon;
	readonly triggerLabel?: ReactNode;
	readonly triggerAriaLabel?: string;
	readonly showChevron?: boolean;
	readonly clearLabel?: string;
	readonly align?: "start" | "center" | "end";
	readonly className?: string;
	readonly contentClassName?: string;
	readonly countClassName?: string;
	readonly emptyLabel?: string;
}

export interface FilterMenuProps<T extends string = string>
	extends Readonly<FilterPresentation> {
	readonly options: readonly FilterOption<T>[];
	readonly selected: ReadonlySet<T>;
	/** The next selection, as a new set, after a check, an uncheck, or Clear. */
	readonly onChange: (selected: ReadonlySet<T>) => void;
	/**
	 * Names the unfiltered state, such as "All repositories", and makes this a
	 * scope filter for a page head. The trigger reads it until something is
	 * picked, then the one option's label or a count such as "2 repositories",
	 * with a chevron and a capped width; Clear reads it too, and the popup
	 * opens wider, aligned to the trigger's end.
	 */
	readonly allLabel?: string;
	/** Adds "· N" to the trigger while filtered; on by default without allLabel. */
	readonly showSelectionCount?: boolean;
}

/** Selection is controlled by the app; checking an option keeps the menu open. */
export function FilterMenu<T extends string>({
	label,
	icon,
	options,
	selected,
	onChange,
	allLabel,
	triggerLabel,
	triggerAriaLabel,
	showChevron = allLabel !== undefined,
	clearLabel = allLabel ?? "Clear",
	align = allLabel === undefined ? "start" : "end",
	className,
	contentClassName,
	countClassName,
	showSelectionCount = allLabel === undefined,
	emptyLabel = "No options available",
}: FilterMenuProps<T>): React.ReactNode {
	const active = selected.size > 0;
	const scoped = allLabel !== undefined;
	const toggle = (value: T) => {
		const next = new Set(selected);
		if (next.has(value)) next.delete(value);
		else next.add(value);
		onChange(next);
	};
	const scope =
		allLabel === undefined
			? undefined
			: selected.size === 0
				? allLabel
				: selected.size === 1
					? (options.find((o) => selected.has(o.value))?.label ?? allLabel)
					: `${selected.size} ${label.toLowerCase()}`;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<FilterTrigger
					active={active}
					{...(icon === undefined ? {} : { icon })}
					showChevron={showChevron}
					aria-label={
						triggerAriaLabel ??
						(scope === undefined ? undefined : `${label}: ${scope}`)
					}
					className={cn(scoped && "max-w-56 whitespace-nowrap", className)}
				>
					{triggerLabel ??
						(scope === undefined ? (
							label
						) : (
							<span className="min-w-0 truncate">{scope}</span>
						))}
					{active && showSelectionCount && (
						<span className="tabular-nums">· {selected.size}</span>
					)}
				</FilterTrigger>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align={align}
				collisionPadding={8}
				className={cn(scoped ? "w-72" : "w-56", contentClassName)}
			>
				<DropdownMenuLabel
					className={cn(monoSm, "flex items-center justify-between uppercase")}
				>
					{label}
					{active && (
						<Action
							type="button"
							onClick={() => onChange(new Set())}
							className="text-muted-foreground normal-case hover:text-foreground"
						>
							{clearLabel}
						</Action>
					)}
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				{options.length === 0 && (
					<DropdownMenuLabel className="text-2sm font-normal text-muted-foreground">
						{emptyLabel}
					</DropdownMenuLabel>
				)}
				{options.map((option) => {
					const OptionIcon = option.icon;
					return (
						<DropdownMenuCheckboxItem
							key={option.value}
							checked={selected.has(option.value)}
							disabled={option.disabled ?? false}
							onCheckedChange={() => {
								if (!option.disabled) toggle(option.value);
							}}
							onSelect={(event) => event.preventDefault()}
							className="gap-2"
						>
							{OptionIcon && (
								<OptionIcon
									aria-hidden
									className="size-4 shrink-0 text-muted-foreground"
								/>
							)}
							{option.dot && (
								<span
									aria-hidden
									className={cn("size-2 shrink-0 rounded-full", option.dot)}
								/>
							)}
							<span className="min-w-0 flex-1 truncate text-2sm">
								{option.label}
							</span>
							{option.count != null && (
								<span
									className={cn(mono, "text-muted-foreground", countClassName)}
								>
									{option.count}
								</span>
							)}
						</DropdownMenuCheckboxItem>
					);
				})}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export interface SelectFilterMenuProps<T extends string = string>
	extends Readonly<FilterPresentation> {
	readonly options: readonly FilterOption<T>[];
	readonly value: T;
	readonly defaultValue: T;
	readonly onChange: (value: T) => void;
	readonly heading?: string;
}

export function SelectFilterMenu<T extends string>({
	label,
	icon,
	options,
	value,
	defaultValue,
	onChange,
	heading = label,
	triggerLabel,
	triggerAriaLabel,
	showChevron,
	clearLabel = "Clear",
	align = "start",
	className,
	contentClassName,
	emptyLabel = "No options available",
}: SelectFilterMenuProps<T>): React.ReactNode {
	const active = value !== defaultValue;
	const selected = options.find((option) => option.value === value);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<FilterTrigger
					active={active}
					{...(icon === undefined ? {} : { icon })}
					{...(showChevron === undefined ? {} : { showChevron })}
					aria-label={triggerAriaLabel}
					className={cn("whitespace-nowrap", className)}
				>
					{triggerLabel ?? (active ? (selected?.label ?? label) : label)}
				</FilterTrigger>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align={align}
				collisionPadding={8}
				className={cn("w-48", contentClassName)}
			>
				<DropdownMenuLabel
					className={cn(monoSm, "flex items-center justify-between uppercase")}
				>
					{heading}
					{active && (
						<Action
							type="button"
							onClick={() => onChange(defaultValue)}
							className="text-muted-foreground normal-case hover:text-foreground"
						>
							{clearLabel}
						</Action>
					)}
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				{options.length === 0 && (
					<DropdownMenuLabel className="text-2sm font-normal text-muted-foreground">
						{emptyLabel}
					</DropdownMenuLabel>
				)}
				<DropdownMenuRadioGroup
					value={value}
					onValueChange={(next) => {
						const option = options.find((option) => option.value === next);
						if (option && !option.disabled) onChange(option.value);
					}}
				>
					{options.map((option) => (
						<DropdownMenuRadioItem
							key={option.value}
							value={option.value}
							disabled={option.disabled ?? false}
							className="text-2sm"
						>
							{option.label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
