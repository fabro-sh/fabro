"use client";

import type * as React from "react";

import { useProductName } from "./housing.tsx";

/**
 * The browser tab's title, most specific part first, ending with the product
 * name from ProductProvider: "Traces · Require high quality PR metadata ·
 * Assay". React hoists the title element into the document head, so each page
 * renders its own.
 */
export function DocumentTitle({ parts }: DocumentTitleProps): React.ReactNode {
	const product = useProductName();
	return (
		<title>
			{(product === undefined ? parts : [...parts, product]).join(" · ")}
		</title>
	);
}

interface DocumentTitleProps {
	readonly parts: readonly string[];
}
