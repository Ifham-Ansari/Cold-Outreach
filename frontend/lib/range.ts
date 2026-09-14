export interface RangeInput {
  from: string;
  to: string;
}

export interface RowRange {
  from: number;
  to: number;
}

export const EMPTY_RANGE: RangeInput = { from: "", to: "" };

export function parseRange(input: RangeInput, total: number): { range: RowRange | null; error: string | null } {
  if (!input.from.trim() && !input.to.trim()) return { range: null, error: null };
  const from = Number(input.from);
  const to = Number(input.to);
  if (!Number.isInteger(from) || !Number.isInteger(to)) return { range: null, error: "Enter whole row numbers for From and To." };
  if (from < 1) return { range: null, error: "From must be 1 or more." };
  if (to < from) return { range: null, error: "To must not be before From." };
  if (to > total) return { range: null, error: `The list only has ${total} rows.` };
  return { range: { from, to }, error: null };
}

export function toRangeInput(range: RowRange): RangeInput {
  return { from: String(range.from), to: String(range.to) };
}
