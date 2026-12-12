import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, createEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import QuickAddBar from './QuickAddBar';

const cats = [
  { id: 'c1', name: 'Fruit', order: 0, archived: false },
  { id: 'c2', name: 'Bakery', order: 1, archived: false },
] as any; // eslint-disable-line @typescript-eslint/no-explicit-any

const suggestions = [
  { name: 'Cherry', categoryId: 'c1', category: 'Fruit', count: 5 },
] as any; // eslint-disable-line @typescript-eslint/no-explicit-any

function setup(sugs: any[] = []) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const onAdd = vi.fn();
  render(<QuickAddBar cats={cats} suggestions={sugs} currency="AUD" onAdd={onAdd} />);
  return { onAdd };
}

describe('QuickAddBar', () => {
  it('is a plain strip without a "Quick add" heading', () => {
    setup();
    expect(screen.queryByText(/quick add/i)).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Shared' })).toBeChecked();
  });

  it('adds an item with the entered name, amount, category and shared', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Cherry' } });
    fireEvent.change(screen.getByLabelText(/unit price/i), { target: { value: '3.00' } });
    fireEvent.click(screen.getByRole('combobox', { name: /category/i }));
    fireEvent.click(screen.getByRole('option', { name: 'Fruit' }));
    fireEvent.click(screen.getByRole('button', { name: /add item/i }));
    expect(onAdd).toHaveBeenCalledWith({
      name: 'Cherry',
      amount: '3.00',
      quantity: '1',
      categoryId: 'c1',
      shared: true,
    });
  });

  it('clears name and amount but keeps category after adding', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Cherry' } });
    fireEvent.change(screen.getByLabelText(/unit price/i), { target: { value: '3.00' } });
    fireEvent.click(screen.getByRole('combobox', { name: /category/i }));
    fireEvent.click(screen.getByRole('option', { name: 'Fruit' }));
    fireEvent.click(screen.getByRole('button', { name: /add item/i }));
    expect((screen.getByPlaceholderText(/item name/i) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/unit price/i) as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('combobox', { name: /category/i })).toHaveTextContent('Fruit');
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('adds when Enter is pressed in the amount field', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Milk' } });
    fireEvent.change(screen.getByLabelText(/unit price/i), { target: { value: '4.20' } });
    fireEvent.keyDown(screen.getByLabelText(/unit price/i), { key: 'Enter' });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('does not add and shows a hint when the name is empty', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByLabelText(/unit price/i), { target: { value: '3.00' } });
    fireEvent.click(screen.getByRole('button', { name: /add item/i }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText(/enter an item name/i)).toBeTruthy();
  });

  it('does not add when the amount is missing or invalid', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Cherry' } });
    fireEvent.click(screen.getByRole('button', { name: /add item/i }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText(/enter a unit price/i)).toBeTruthy();
  });

  it('adds when Enter is pressed in the item-name field', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Milk' } });
    fireEvent.change(screen.getByLabelText(/unit price/i), { target: { value: '4.20' } });
    fireEvent.keyDown(screen.getByPlaceholderText(/item name/i), { key: 'Enter' });
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith({
      name: 'Milk',
      amount: '4.20',
      quantity: '1',
      categoryId: '',
      shared: true,
    });
  });

  it('does not add and shows the amount hint on Enter in the name field when amount is missing', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Milk' } });
    fireEvent.keyDown(screen.getByPlaceholderText(/item name/i), { key: 'Enter' });
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText(/enter a unit price/i)).toBeTruthy();
  });

  it('returns focus to the item-name input after adding via the Add button', () => {
    setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Cherry' } });
    fireEvent.change(screen.getByLabelText(/unit price/i), { target: { value: '3.00' } });
    fireEvent.click(screen.getByRole('button', { name: /add item/i }));
    expect(document.activeElement).toBe(screen.getByPlaceholderText(/item name/i));
  });

  it('returns focus to the item-name input after adding via Enter in the amount field', () => {
    setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Cherry' } });
    fireEvent.change(screen.getByLabelText(/unit price/i), { target: { value: '3.00' } });
    fireEvent.keyDown(screen.getByLabelText(/unit price/i), { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByPlaceholderText(/item name/i));
  });

  it('selects the highlighted suggestion on Enter in the name field without adding', async () => {
    const u = userEvent.setup();
    const { onAdd } = setup(suggestions);
    await u.type(screen.getByPlaceholderText(/item name/i), 'Che');
    // Dropdown is open with a matching suggestion.
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await u.keyboard('{ArrowDown}{Enter}');
    // Enter picked the suggestion instead of adding the item.
    expect(onAdd).not.toHaveBeenCalled();
    expect((screen.getByPlaceholderText(/item name/i) as HTMLInputElement).value).toBe('Cherry');
  });
});

describe('QuickAddBar pasting a list', () => {
  const paste = (text: string) =>
    fireEvent.paste(screen.getByPlaceholderText(/item name/i), {
      clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') },
    });

  it('adds one item per pasted line, with the sticky category and shared setting', () => {
    const { onAdd } = setup();
    fireEvent.click(screen.getByRole('combobox', { name: /category/i }));
    fireEvent.click(screen.getByRole('option', { name: 'Bakery' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Shared' }));
    paste('  Sourdough loaf 6.50\nCroissant  3 \n');
    expect(onAdd).toHaveBeenNthCalledWith(1, { name: 'Sourdough loaf', amount: '6.50', quantity: '1', categoryId: 'c2', shared: false });
    expect(onAdd).toHaveBeenNthCalledWith(2, { name: 'Croissant', amount: '3', quantity: '1', categoryId: 'c2', shared: false });
    expect((screen.getByPlaceholderText(/item name/i) as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('status')).toHaveTextContent('Added 2 items.');
  });

  it('takes the category an item had before when its name is known', () => {
    const { onAdd } = setup(suggestions);
    paste('cherry 4\nMilk 2');
    expect(onAdd).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: 'cherry', categoryId: 'c1' }));
    expect(onAdd).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: 'Milk', categoryId: '' }));
  });

  it('says which lines it could not read', () => {
    const { onAdd } = setup();
    paste('Milk 2\nNo price here');
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Added 1 item. Skipped 1 line without a price: “No price here”.');
  });

  it('leaves a list with no prices to the text field, and keeps what was typed', () => {
    const { onAdd } = setup();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Milk' } });
    const event = createEvent.paste(screen.getByPlaceholderText(/item name/i), {
      clipboardData: { getData: () => 'Milk\nBread' },
    });
    fireEvent(screen.getByPlaceholderText(/item name/i), event);
    expect(event.defaultPrevented).toBe(false);
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
    expect((screen.getByPlaceholderText(/item name/i) as HTMLInputElement).value).toBe('Milk');
  });

  it('leaves a single-line paste to the text field', () => {
    const { onAdd } = setup();
    paste('Milk 2');
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('QuickAddBar last price', () => {
  const priced = [
    { name: 'Cherry', categoryId: 'c1', category: 'Fruit', count: 5, last: { unit: 340, shop: 'Coles', date: '2026-10-12' } },
  ];

  it('says what the typed item cost last time', () => {
    setup(priced);
    expect(screen.queryByText(/^Last /)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: ' cherry' } });
    expect(screen.getByText('Last A$3.40 at Coles, 12 Oct')).toBeTruthy();
  });

  it('says nothing for a name that is not remembered, or has no price', () => {
    setup([...priced, { name: 'Bread', categoryId: 'c2', category: 'Bakery', count: 1 }]);
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Bread' } });
    expect(screen.queryByText(/^Last /)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/item name/i), { target: { value: 'Che' } });
    expect(screen.queryByText(/^Last /)).toBeNull();
  });
});
