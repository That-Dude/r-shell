/** How many leading characters of a name are enough to confirm a delete. */
export const CONFIRM_PREFIX_LENGTH = 4;

/**
 * Whether `typed` confirms deleting `name`: the whole name, or at least its
 * first {@link CONFIRM_PREFIX_LENGTH} characters (all of a shorter name).
 * Case and surrounding spaces are ignored.
 */
export function confirmsName(typed: string, name: string): boolean {
  const entry = typed.trim().toLocaleLowerCase();
  const target = name.trim().toLocaleLowerCase();
  if (target === '') return entry === '';
  return entry.length >= Math.min(target.length, CONFIRM_PREFIX_LENGTH) && target.startsWith(entry);
}
