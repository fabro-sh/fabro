"use client";

import type { RefObject } from "react";
import { useEffect } from "react";

interface ConfirmationFocusOptions {
	readonly asking: boolean;
	readonly confirmationRef: RefObject<HTMLButtonElement | null>;
}

/** Dependency-driven focus synchronization after the confirmation button mounts. */
export function useConfirmationFocus({
	asking,
	confirmationRef,
}: ConfirmationFocusOptions): void {
	useEffect(() => {
		if (asking) confirmationRef.current?.focus();
	}, [asking, confirmationRef]);
}

/** Listens for keydown on the document while mounted, following the latest handler. */
export function useDocumentKeydown(
	onKeyDown: (event: KeyboardEvent) => void,
): void {
	useEffect(() => {
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [onKeyDown]);
}
