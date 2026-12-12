import { describe, it, expect } from 'vitest';
import { isItemList, parseItemList } from './pasteItems';

describe('parseItemList', () => {
  it('reads one item per line as <name> <price>', () => {
    expect(parseItemList('Milk 3.50\nBread 4\n')).toEqual({
      items: [
        { name: 'Milk', amount: '3.50' },
        { name: 'Bread', amount: '4' },
      ],
      skipped: [],
    });
  });

  it('keeps spaces inside the name and trims the ends', () => {
    expect(parseItemList('   Full cream  milk 2L   3.50  \r\n\tRed apples\t5.99').items).toEqual([
      { name: 'Full cream milk 2L', amount: '3.50' },
      { name: 'Red apples', amount: '5.99' },
    ]);
  });

  it('ignores blank lines', () => {
    expect(parseItemList('\n\nMilk 3\n   \nEggs 6.2\n\n').items).toHaveLength(2);
  });

  it('accepts a currency sign and thousands separators on the price', () => {
    expect(parseItemList('TV $1,299.00\nTea A$4.50\nCake £3').items).toEqual([
      { name: 'TV', amount: '1299.00' },
      { name: 'Tea', amount: '4.50' },
      { name: 'Cake', amount: '3' },
    ]);
  });

  it('skips lines without a name or a valid price', () => {
    const r = parseItemList('Milk 3.50\nJust a name\n4.20\nBad 1.2.3\nNeg -2');
    expect(r.items).toEqual([{ name: 'Milk', amount: '3.50' }]);
    expect(r.skipped).toEqual(['Just a name', '4.20', 'Bad 1.2.3', 'Neg -2']);
  });
});

describe('isItemList', () => {
  it('is true only for text with two or more non-blank lines', () => {
    expect(isItemList('Milk 3\nEggs 4')).toBe(true);
    expect(isItemList('Milk 3\n\n')).toBe(false);
    expect(isItemList('Milk 3')).toBe(false);
  });
});
