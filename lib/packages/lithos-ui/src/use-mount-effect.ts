"use client";

import type { EffectCallback } from "react";
import { useEffect } from "react";
export function useMountEffect(effect: EffectCallback): void {
	// biome-ignore lint/correctness/useExhaustiveDependencies: mount-only by design.
	useEffect(effect, []);
}
