/**
 * Settings read back from storage are only trusted key by key: a value
 * must have the default's type (a finite number for a number) and sit
 * inside its limits, or the default stands. A hand-edited or stale entry
 * such as `masterVolume: null` would otherwise reach an AudioParam and
 * throw on every frame.
 */
export function mergeSettings<T extends object>(
  defaults: T,
  stored: unknown,
  limits: Partial<Record<keyof T, { min: number; max: number }>> = {},
): T {
  const out = { ...defaults };
  if (!stored || typeof stored !== "object") return out;
  const src = stored as Record<string, unknown>;
  for (const key of Object.keys(defaults) as Array<keyof T & string>) {
    const value = src[key];
    const fallback = defaults[key];
    if (typeof value !== typeof fallback) continue;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      const lim = limits[key];
      (out as Record<string, unknown>)[key] = lim ? Math.min(lim.max, Math.max(lim.min, value)) : value;
    } else {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  return out;
}
