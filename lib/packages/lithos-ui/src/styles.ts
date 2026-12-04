export const folioLabel =
	"font-mono text-[11px] tracking-[0.02em] text-muted-foreground uppercase";
export const folioSm =
	"font-mono text-[10px] tracking-[0.02em] text-muted-foreground uppercase";
// Row facts and ledger cells read at body size; 11px mono stays for stamps and headings only.
export const dataMono = "font-mono text-2sm tracking-[0.02em] tabular-nums";
// One step wider than the usual 5xl so ledgers have room for their columns.
export const gutter = "mx-auto w-full max-w-6xl px-6 md:px-10";
// The 48px page band under a header: meta lines, control lines, and the tab band share it.
export const band = "h-12 border-b border-border";
export const field =
	"h-8 rounded-md border border-brand-subtle/70 bg-card px-2.5 text-2sm text-foreground caret-brand transition-colors duration-150 placeholder:text-brand-ink/70 hover:border-brand-subtle focus-visible:border-brand focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
// Makes a link cover its whole positioned row, with the focus ring on the row.
// Give the row "relative"; other controls in the row need "relative" to stay clickable.
export const stretchedLink =
	"outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring";
export const focusRing =
	"focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

// Mono digits are already fixed width, so mono needs no tabular-nums for figures.
export const mono = "font-mono text-[11px] tracking-[0.02em]";
export const monoSm = "font-mono text-[10px] tracking-[0.02em]";
// One step narrower than gutter, for pages of cards and forms rather than ledgers.
export const narrowGutter = "mx-auto w-full max-w-5xl px-6 md:px-10";
// Two title sizes, on purpose. An index page opens with pageTitleType in its
// content column. A detail page's title sits in its 48px letterhead band, so
// titleType is one step smaller to fit the band.
export const pageTitleType = "font-heading text-2xl font-semibold";
// The large mono figure that leads a title or a ledger row, such as a run
// order or a pull request number. It shares the title's line height.
export const numeral = "font-mono text-xl leading-7 tracking-[-0.02em]";
export const titleType =
	"font-heading text-[1.375rem] leading-[1.25] font-semibold tracking-[-0.01em]";
export const searchField =
	"h-8 w-full rounded-md border border-brand-subtle/70 bg-card pr-2.5 pl-8 font-mono text-[11px] tracking-[0.02em] text-foreground caret-brand transition-colors duration-150 placeholder:text-brand-ink/70 hover:border-brand-subtle hover:bg-accent focus-visible:border-brand focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
export const composerField =
	"field-sizing-content max-h-48 w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1 text-2sm leading-5 text-foreground caret-brand outline-none placeholder:text-brand-ink/70";
export const toolStrip =
	"flex h-9 shrink-0 items-center gap-2 border-b border-border bg-card px-4 font-mono text-[11px] tracking-[0.02em] text-muted-foreground uppercase";
export const fieldStates =
	"disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20";
