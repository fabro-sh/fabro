import type * as React from "react";

import { cn } from "./utils.ts";

/** A product this package has artwork for. */
export type Product = "fabro";

/** Each product's deepest brand color, for tiles such as the sidebar switcher's. */
export const productTints: Readonly<Record<Product, string>> = {
	fabro: "#4855f4",
};

/**
 * The product mark in full color. Decorative; label the containing element.
 * The artwork is the product's favicon, cropped to its artboard.
 */
export function ProductMark({
	product,
	className,
}: ProductMarkProps): React.ReactNode {
	return (
		<svg
			viewBox="2 2 124 124"
			className={cn("shrink-0", className)}
			aria-hidden="true"
			focusable="false"
		>
			<Shapes shapes={artwork[product].mark} />
		</svg>
	);
}

/**
 * The horizontal lockup, the kit file as is. Its canvas is 300 tall with the
 * artwork in the middle 171, so negative margins trim the empty border: at
 * 42px tall the artwork is 24px and each border is about 9px. The wordmark is
 * black in the kit, so it does not follow dark mode. Decorative.
 */
export function ProductLockup({
	product,
	className,
}: ProductLockupProps): React.ReactNode {
	const { lockup, lockupViewBox } = artwork[product];
	return (
		<svg
			viewBox={lockupViewBox}
			className={cn("-m-[9px] h-[42px] w-auto max-w-none shrink-0", className)}
			aria-hidden="true"
			focusable="false"
		>
			<Shapes shapes={lockup} />
		</svg>
	);
}

function Shapes({ shapes }: ShapesProps): React.ReactNode {
	return shapes.map((shape, index) =>
		shape.kind === "polygon" ? (
			// Artwork order is paint order, so the index is the stable key.
			// biome-ignore lint/suspicious/noArrayIndexKey: fixed artwork, never reordered.
			<polygon key={index} fill={shape.fill} points={shape.points} />
		) : (
			// biome-ignore lint/suspicious/noArrayIndexKey: fixed artwork, never reordered.
			<path key={index} fill={shape.fill} d={shape.d} />
		),
	);
}

type Shape =
	| {
			readonly kind: "polygon";
			readonly fill?: string;
			readonly points: string;
	  }
	| { readonly kind: "path"; readonly fill?: string; readonly d: string };

interface Artwork {
	readonly mark: readonly Shape[];
	readonly lockupViewBox: string;
	readonly lockup: readonly Shape[];
}

// Generated from the kit's favicon and horizontal lockup SVGs. Shapes without
// a fill are the wordmark, which the kit leaves black.
const artwork: Readonly<Record<Product, Artwork>> = {
	fabro: {
		mark: [
			{
				kind: "polygon",
				fill: "#c48bf7",
				points: "126 33 64 2 2 33 2 43.33 64 74.33 126 43.33 126 33",
			},
			{
				kind: "polygon",
				fill: "#9a8ef4",
				points:
					"111.85 70.34 64.06 46.44 16.26 70.34 16.26 78.3 64.06 102.2 111.85 78.3 111.85 70.34",
			},
			{
				kind: "polygon",
				fill: "#7898ff",
				points:
					"100.17 101.91 64 83.84 27.83 101.91 27.83 107.93 64 126 100.17 107.93 100.17 101.91",
			},
			{
				kind: "polygon",
				fill: "#764dec",
				points: "64.06 46.44 36.14 60.4 64 74.33 91.92 60.37 64.06 46.44",
			},
			{
				kind: "polygon",
				fill: "#4855f4",
				points: "64.06 102.2 82.39 93.03 64 83.84 45.67 93 64.06 102.2",
			},
		],
		lockupViewBox: "0 0 700 300",
		lockup: [
			{
				kind: "path",
				d: "M299.86,100.05h60.45v10.08h-48.39v29.83h46.14v10.08h-46.14v42.82h-12.06v-92.8Z",
			},
			{
				kind: "path",
				d: "M370.41,175.36c0-11.67,8.75-17.77,21.48-19.89l14.19-2.12c4.91-.66,6.63-2.65,6.63-6.5,0-6.89-5.3-11-13.39-11-9.94,0-15.11,5.04-15.51,13.13h-11.4c.53-11.93,10.47-22.14,26.12-22.14s25.32,8.88,25.32,23.86v42.16h-10.87v-8.62c-3.18,6.76-10.61,10.61-20.28,10.61-6.5,0-11.8-1.72-15.91-5.3-4.24-3.58-6.36-8.22-6.36-14.19ZM394.28,185.96c5.3,0,9.68-1.59,13.26-4.77,3.45-3.18,5.17-7.29,5.17-12.46v-9.41c-.66,1.06-3.18,1.99-7.42,2.78l-9.28,1.72c-9.15,1.72-13.79,5.57-13.79,11.53,0,6.5,5.17,10.61,12.06,10.61Z",
			},
			{
				kind: "path",
				d: "M443.39,100.05h11.27v37.52c4.38-6.23,12.06-10.74,21.21-10.74,18.03,0,29.43,14.32,29.43,34.07s-11.8,33.94-29.7,33.94c-8.88,0-16.7-4.38-20.95-10.87v8.88h-11.27v-92.8ZM473.75,185.96c5.97,0,10.74-2.39,14.32-7.03,3.58-4.64,5.3-10.61,5.3-18.03s-1.72-13.52-5.3-18.16c-3.58-4.64-8.35-6.89-14.32-6.89-11.67,0-19.62,9.55-19.62,24.92s8.22,25.19,19.62,25.19Z",
			},
			{
				kind: "path",
				d: "M523.25,128.96h11.4v12.06c3.71-8.09,11.67-14.05,24-14.05,1.46,0,3.05.13,4.77.4v11.14c-3.18-.27-5.04-.4-5.7-.4-15.25,0-23.07,7.69-23.07,22.14v32.61h-11.4v-63.9Z",
			},
			{
				kind: "path",
				d: "M602.51,126.83c12.06,0,22.01,5.97,27.44,16.31,2.65,5.17,3.98,11.14,3.98,17.63,0,20.28-13.26,34.07-31.42,34.07s-31.42-13.79-31.42-34.07,12.99-33.94,31.42-33.94ZM602.51,185.96c12.06,0,19.62-9.94,19.62-25.19,0-7.56-1.72-13.52-5.3-18.16-3.58-4.51-8.35-6.76-14.32-6.76s-10.61,2.25-14.19,6.76c-3.58,4.64-5.44,10.61-5.44,18.16,0,15.25,7.56,25.19,19.62,25.19Z",
			},
			{
				kind: "polygon",
				fill: "#c48bf7",
				points:
					"235.71 107.14 150 64.29 64.29 107.14 64.29 121.43 150 164.29 235.71 121.43 235.71 107.14",
			},
			{
				kind: "polygon",
				fill: "#9a8ef4",
				points:
					"216.15 158.76 150.08 125.72 84.01 158.76 84.01 169.77 150.08 202.81 216.15 169.77 216.15 158.76",
			},
			{
				kind: "polygon",
				fill: "#7898ff",
				points:
					"200 202.41 150 177.43 100 202.41 100 210.74 150 235.71 200 210.74 200 202.41",
			},
			{
				kind: "polygon",
				fill: "#764dec",
				points:
					"150.08 125.72 111.48 145.02 150 164.29 188.6 144.99 150.08 125.72",
			},
			{
				kind: "polygon",
				fill: "#4855f4",
				points:
					"150.08 202.81 175.42 190.13 150 177.43 124.65 190.1 150.08 202.81",
			},
		],
	},
};

interface ProductMarkProps {
	readonly product: Product;
	readonly className?: string;
}
interface ProductLockupProps {
	readonly product: Product;
	readonly className?: string;
}
interface ShapesProps {
	readonly shapes: readonly Shape[];
}
