const DEFAULT_DETAIL_SCALE = 0.78;

function estimatedTextUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x1100 && code <= 0x11ff) ||
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      code >= 0x1f000
    ) {
      units += 1.8;
    } else {
      units += 1;
    }
  }
  return units;
}

/**
 * Decides whether a single-line row's trailing detail should take the flexible space while the
 * title hugs its text (up to half the row), rather than capping the detail at a fixed slice.
 *
 * Keeping the shorter side capped at 50% guarantees both sides fit without truncation whenever
 * their combined width fits the row, while preventing either side from starving when both are long.
 */
export function detailShouldFlex(
  title: string,
  detail: string,
  options?: { readonly detailScale?: number },
): boolean {
  if (detail.length === 0) return false;
  const scale = options?.detailScale ?? DEFAULT_DETAIL_SCALE;
  return estimatedTextUnits(detail) * scale > estimatedTextUnits(title);
}
