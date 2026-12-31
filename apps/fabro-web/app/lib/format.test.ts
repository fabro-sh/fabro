import { describe, expect, test } from "bun:test";

import { formatBytes, formatDurationMs, formatDurationSecs, formatElapsedSecs } from "./format";

describe("formatElapsedSecs", () => {
  test("carries a rounded-up second into the minutes", () => {
    expect(formatElapsedSecs(23)).toBe("23s");
    expect(formatElapsedSecs(59.6)).toBe("1m");
    expect(formatElapsedSecs(119.6)).toBe("2m");
    expect(formatElapsedSecs(3599.6)).toBe("1h");
    expect(formatElapsedSecs(8100)).toBe("2h 15m");
  });
});

describe("formatDurationSecs", () => {
  test("carries a rounded-up second into the minutes", () => {
    expect(formatDurationSecs(72)).toBe("1m 12s");
    expect(formatDurationSecs(59.6)).toBe("1m");
    expect(formatDurationSecs(119.6)).toBe("2m");
    expect(formatDurationSecs(3599.6)).toBe("1h");
  });
});

describe("formatDurationMs", () => {
  test("keeps durations away from a boundary as they were", () => {
    expect(formatDurationMs(250)).toBe("250ms");
    expect(formatDurationMs(1500)).toBe("1.5s");
    expect(formatDurationMs(30_000)).toBe("30s");
    expect(formatDurationMs(72_000)).toBe("1m 12s");
    expect(formatDurationMs(8_100_000)).toBe("2h 15m");
    expect(formatDurationMs(97_200_000)).toBe("1d 3h");
  });

  test("picks the unit after rounding", () => {
    expect(formatDurationMs(999.6)).toBe("1.0s");
    expect(formatDurationMs(59_960)).toBe("1m");
    expect(formatDurationMs(119_600)).toBe("2m");
    expect(formatDurationMs(3_599_700)).toBe("1h");
    expect(formatDurationMs(7_170_000)).toBe("2h");
    expect(formatDurationMs(171_000_000)).toBe("2d");
  });
});

describe("formatBytes", () => {
  test("picks the unit after rounding", () => {
    expect(formatBytes(742)).toBe("742 B");
    expect(formatBytes(247_320)).toBe("247.32 KB");
    expect(formatBytes(999_999)).toBe("1.00 MB");
    expect(formatBytes(999_995_000)).toBe("1.00 GB");
    expect(formatBytes(1_230_000)).toBe("1.23 MB");
  });
});
