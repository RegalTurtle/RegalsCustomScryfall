export const brackets = [1, 2, 3, 4, 5];

export function isEdh(format: string) {
  return format.trim().toLowerCase() === "edh";
}

export function deckFormatLabel({ format, bracket }: { format: string; bracket?: number }) {
  return bracket && isEdh(format) ? `EDH (B${bracket})` : format ?? "Unknown";
}

export function validateBracket(format: string, bracket?: number | null) {
  if (bracket != null && (!isEdh(format) || !brackets.includes(bracket))) {
    throw new Error("EDH bracket must be an integer from 1 to 5");
  }
}
