/** Primary image of a record: the one flagged primary, else the first. */
export function primaryImage(images = []) {
  return images?.find((i) => i.isPrimary) ?? images?.[0] ?? null;
}
