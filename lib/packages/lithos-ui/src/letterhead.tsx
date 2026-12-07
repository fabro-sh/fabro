import { ChevronRight } from "lucide-react";
import type * as React from "react";

import { band, mono, gutter as sharedGutter, titleType } from "./styles.ts";
import { cn } from "./utils.ts";

/**
 * A detail page's letterhead: 48px bands on Sheet white, each closed by a
 * full-width hairline level with the sidebar's logo and switcher rows. The
 * first band carries the breadcrumb, an optional lead, the title, and the
 * actions at the far end. Further bands, such as a MetaBand and a TabBand,
 * follow as children. The bands never wrap or grow; long content truncates
 * or scrolls sideways.
 */
export function Letterhead(props: LetterheadProps): React.ReactNode {
	const {
		crumbs,
		lead,
		after,
		actions,
		gutter = sharedGutter,
		className,
		children,
	} = props;
	return (
		<div className={cn("bg-card", className)}>
			<header className={cn(band, "flex items-center")}>
				<div className={cn(gutter, "flex min-w-0 items-center gap-3")}>
					{crumbs.length > 0 && (
						<nav
							aria-label="Breadcrumb"
							className="flex min-w-0 shrink items-center gap-1.5 max-md:hidden"
						>
							{crumbs.map((crumb) => (
								<span
									key={crumb.href}
									className="flex min-w-0 items-center gap-1.5"
								>
									<a
										href={crumb.href}
										className="truncate rounded-sm text-sm font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
									>
										{crumb.label}
									</a>
									<ChevronRight
										aria-hidden
										className="size-4 shrink-0 text-rule"
									/>
								</span>
							))}
						</nav>
					)}
					{lead}
					{props.heading === undefined ? (
						<h1
							title={props.title}
							className={cn(titleType, "min-w-0 truncate")}
						>
							{props.title}
						</h1>
					) : (
						props.heading
					)}
					{after}
					{actions && (
						<span className="ml-auto flex shrink-0 items-center gap-1.5">
							{actions}
						</span>
					)}
				</div>
			</header>
			{children}
		</div>
	);
}

/**
 * A letterhead's meta band: the page's identity in muted mono apparatus,
 * such as a stamp, a source path, and a version, with `trailing` content at
 * the far end. It keeps the 48px band and scrolls sideways rather than
 * wrap. `collapsed` folds it away, such as while the page scrolls.
 */
export function MetaBand({
	trailing,
	collapsed,
	gutter = sharedGutter,
	className,
	children,
}: MetaBandProps): React.ReactNode {
	return (
		<div
			aria-hidden={collapsed || undefined}
			className={cn(
				band,
				collapsed !== undefined &&
					"overflow-hidden transition-[height,opacity] duration-200 ease-out motion-reduce:transition-none",
				collapsed && "h-0 border-b-0 opacity-0",
				className,
			)}
		>
			<div
				className={cn(
					gutter,
					mono,
					"flex h-full items-center gap-x-4 overflow-x-auto whitespace-nowrap text-muted-foreground",
				)}
			>
				{children}
				{trailing && (
					<span className="ml-auto flex shrink-0 items-center gap-x-4 pl-4">
						{trailing}
					</span>
				)}
			</div>
		</div>
	);
}

/**
 * One fact in a MetaBand: an optional 14px icon and its text, kept on one
 * line. `prose` sets the text in sans at body size, for a name or a sentence
 * among the mono identifiers.
 */
export function MetaItem({
	icon: Icon,
	prose = false,
	title,
	className,
	children,
}: MetaItemProps): React.ReactNode {
	return (
		<span
			{...(title === undefined ? {} : { title })}
			className={cn(
				"flex shrink-0 items-center gap-1.5",
				prose && "font-sans text-2sm tracking-normal",
				className,
			)}
		>
			{Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
			{children}
		</span>
	);
}

/** One step back up the page hierarchy. */
export interface Crumb {
	readonly label: string;
	readonly href: string;
}

interface LetterheadBaseProps {
	/** The pages above this one, outermost first. Hidden on small screens. */
	readonly crumbs: readonly Crumb[];
	/** Before the title, such as a numeral or an icon tile. */
	readonly lead?: React.ReactNode;
	/** Right after the title, such as a stamp or a read-only mark. */
	readonly after?: React.ReactNode;
	/** At the far end of the band: buttons and the page's menu. */
	readonly actions?: React.ReactNode;
	/** The column the bands sit in; defaults to the shared gutter. */
	readonly gutter?: string;
	/** Further bands, in order, such as a MetaBand and a TabBand. */
	readonly children?: React.ReactNode;
	readonly className?: string;
}
interface TitledLetterheadProps extends LetterheadBaseProps {
	/** The page title, set in titleType and truncated, with the full text on hover. */
	readonly title: string;
	readonly heading?: undefined;
}
interface HeadedLetterheadProps extends LetterheadBaseProps {
	/** Replaces the plain title, such as an editable one. It must render the page's h1. */
	readonly heading: React.ReactNode;
	readonly title?: undefined;
}
type LetterheadProps = TitledLetterheadProps | HeadedLetterheadProps;
interface MetaBandProps {
	/** At the far end of the band, such as a history link or a readout. */
	readonly trailing?: React.ReactNode;
	/** Folds the band away with a short transition; omit for a band that always shows. */
	readonly collapsed?: boolean;
	/** The column the band sits in; defaults to the shared gutter. */
	readonly gutter?: string;
	readonly className?: string;
	readonly children: React.ReactNode;
}
interface MetaItemProps {
	readonly icon?: React.ComponentType<{
		readonly className?: string;
		readonly "aria-hidden"?: boolean;
	}>;
	readonly prose?: boolean;
	readonly title?: string;
	readonly className?: string;
	readonly children: React.ReactNode;
}
