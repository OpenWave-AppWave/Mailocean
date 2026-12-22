/** `value` without the `characters` at its end. Linear, unlike `/[…]+$/`. */
export function trimEnd(value: string, characters: string): string {
  let end = value.length;
  while (end > 0 && characters.includes(value[end - 1])) end -= 1;
  return value.slice(0, end);
}
