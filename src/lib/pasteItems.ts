/** One line of a pasted shopping list. `amount` is the unit price as a plain decimal string. */
export interface PastedItem {
  name: string;
  amount: string;
}

const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** Whether pasted text is a list to turn into items: two or more non-blank lines. */
export function isItemList(text: string): boolean {
  return lines(text).length >= 2;
}

/** A price token as a plain decimal string ("$1,299.00" → "1299.00"), or null. */
function readPrice(token: string): string | null {
  // A currency sign or code in front ("$", "A$", "£") is dropped.
  const bare = token.replace(/^[^\d.-]+/, '');
  const plain = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(bare) ? bare.replace(/,/g, '') : bare;
  return /^(\d+(\.\d+)?|\.\d+)$/.test(plain) ? plain : null;
}

/**
 * Reads a pasted list, one item per line as `<name> <price>`. The name may
 * hold spaces; the price is the last word. Lines it can't read are returned
 * in `skipped`, so the user can be told.
 */
export function parseItemList(text: string): { items: PastedItem[]; skipped: string[] } {
  const items: PastedItem[] = [];
  const skipped: string[] = [];
  for (const line of lines(text)) {
    const m = /^(.*\S)\s+(\S+)$/.exec(line);
    const amount = m ? readPrice(m[2]) : null;
    if (m && amount !== null) items.push({ name: m[1].replace(/\s+/g, ' '), amount });
    else skipped.push(line);
  }
  return { items, skipped };
}
