import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { GroupDoc, RecurringDoc } from '../../types/models';

const { useRecurring, saveRecurring, removeRecurring, catchUpRecurring, navigate, clock } = vi.hoisted(() => ({
  useRecurring: vi.fn(),
  saveRecurring: vi.fn().mockResolvedValue('r1'),
  removeRecurring: vi.fn().mockResolvedValue(undefined),
  catchUpRecurring: vi.fn(),
  navigate: vi.fn(),
  clock: { value: { today: '2026-06-10', wake: 0 } },
}));
vi.mock('../../hooks/useRecurring', () => ({ useRecurring: (...a: unknown[]) => useRecurring(...a) }));
vi.mock('../../hooks/useToday', () => ({ useToday: () => clock.value }));
vi.mock('../../lib/recurrenceWrite', () => ({
  saveRecurring: (...a: unknown[]) => saveRecurring(...a),
  removeRecurring: (...a: unknown[]) => removeRecurring(...a),
  catchUpRecurring: (...a: unknown[]) => catchUpRecurring(...a),
}));
const { cats } = vi.hoisted(() => ({
  cats: {
    value: {
      all: [{ id: 'c1', name: 'Housing', order: 0, archived: false }],
      active: [{ id: 'c1', name: 'Housing', order: 0, archived: false }],
      loading: false,
    },
  },
}));
vi.mock('../../hooks/useCategories', () => ({ useCategories: () => cats.value }));
// A stub calendar: one button picks 1 July 2026; the props it was given are kept.
const { dayPickerProps } = vi.hoisted(() => ({ dayPickerProps: { value: {} as Record<string, unknown> } }));
vi.mock('react-day-picker', () => ({
  DayPicker: (props: { onSelect: (d: Date) => void }) => {
    dayPickerProps.value = props;
    return <button type="button" onClick={() => props.onSelect(new Date(2026, 6, 1))}>pick 1 July</button>;
  },
}));
vi.mock('react-router-dom', async (orig) => ({ ...(await orig<typeof import('react-router-dom')>()), useNavigate: () => navigate }));

import RecurringList from './RecurringList';
import RecurringEditor from './RecurringEditor';

const group = {
  id: 'g1', currency: 'AUD', memberUids: ['u1', 'u2'],
  members: { u1: { displayName: 'Ann' }, u2: { displayName: 'Bo' } },
} as unknown as GroupDoc;

const rec: RecurringDoc = {
  id: 'r1', groupId: 'g1', shopName: 'Landlord', payerUid: 'u1', period: 'fortnightly',
  startDate: '2026-06-01', nextDue: '2026-06-15',
  items: [{ name: 'Rent', categoryId: 'c1', category: 'Housing', amount: 30000, unitAmount: 30000, quantity: 1, shared: true }],
  total: 30000, createdByUid: 'u1', createdAt: 'x' as never, updatedAt: 'x' as never,
};

const wrap = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  clock.value = { today: '2026-06-10', wake: 0 };
  catchUpRecurring.mockResolvedValue({ added: 1, failed: false });
  useRecurring.mockReturnValue({ items: [rec], loading: false });
  cats.value = {
    all: [{ id: 'c1', name: 'Housing', order: 0, archived: false }],
    active: [{ id: 'c1', name: 'Housing', order: 0, archived: false }],
    loading: false,
  };
});

describe('RecurringList', () => {
  it('shows each recurrence with its period, amount and next date', () => {
    wrap(<RecurringList group={group} uid="u1" />);
    expect(screen.getByText('Landlord')).toBeInTheDocument();
    expect(screen.getByText(/Fortnightly · A\$300\.00 · next/)).toBeInTheDocument();
  });

  it('says when there are none', () => {
    useRecurring.mockReturnValue({ items: [], loading: false });
    wrap(<RecurringList group={group} uid="u1" />);
    expect(screen.getByText('No recurring expenses yet.')).toBeInTheDocument();
  });

  it('removes only after confirming', async () => {
    const user = userEvent.setup();
    wrap(<RecurringList group={group} uid="u1" />);
    await user.click(screen.getByRole('button', { name: 'Remove Landlord' }));
    expect(removeRecurring).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    expect(removeRecurring).toHaveBeenCalledWith('g1', 'r1');
  });

  it('marks one whose date has come as due, not next', () => {
    clock.value = { today: '2026-06-16', wake: 0 };
    wrap(<RecurringList group={group} uid="u1" />);
    expect(screen.getByText(/Fortnightly · A\$300\.00 · due/)).toBeInTheDocument();
  });

  it('adds what was missed when asked, and says how many', async () => {
    const user = userEvent.setup();
    const later: RecurringDoc = { ...rec, id: 'r2', shopName: 'Gym', nextDue: '2026-07-01' };
    useRecurring.mockReturnValue({ items: [rec, later], loading: false });
    clock.value = { today: '2026-06-30', wake: 0 };
    catchUpRecurring.mockResolvedValue({ added: 2, failed: false });
    wrap(<RecurringList group={group} uid="u1" />);
    await user.click(screen.getByRole('button', { name: /Add missed/ }));
    expect(catchUpRecurring).toHaveBeenCalledTimes(1);
    expect(catchUpRecurring).toHaveBeenCalledWith(rec, '2026-06-30', 'u1');
    expect(await screen.findByText('Added 2 missed expenses.')).toBeInTheDocument();
  });

  it('says nothing was missed when every recurrence is up to date', async () => {
    const user = userEvent.setup();
    wrap(<RecurringList group={group} uid="u1" />);
    await user.click(screen.getByRole('button', { name: /Add missed/ }));
    expect(catchUpRecurring).not.toHaveBeenCalled();
    expect(await screen.findByText(/Nothing missed/)).toBeInTheDocument();
  });

  it('says when what was missed could not be added', async () => {
    const user = userEvent.setup();
    clock.value = { today: '2026-06-16', wake: 0 };
    catchUpRecurring.mockResolvedValue({ added: 0, failed: true });
    wrap(<RecurringList group={group} uid="u1" />);
    await user.click(screen.getByRole('button', { name: /Add missed/ }));
    expect(await screen.findByText(/Could not add the missed expenses/)).toBeInTheDocument();
  });
  it('names a recurrence that was refused and says how to fix it', async () => {
    const user = userEvent.setup();
    clock.value = { today: '2026-06-16', wake: 0 };
    catchUpRecurring.mockResolvedValue({ added: 0, failed: true, refused: true });
    wrap(<RecurringList group={group} uid="u1" />);
    await user.click(screen.getByRole('button', { name: /Add missed/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Landlord/);
    expect(alert).toHaveTextContent(/who pays/);
    expect(alert).not.toHaveTextContent(/connection/);
  });
});

describe('RecurringEditor', () => {
  it('creates a recurrence with the chosen period', async () => {
    const user = userEvent.setup();
    wrap(<RecurringEditor group={group} uid="u1" />);
    await user.type(screen.getByLabelText('Name'), 'Gym');
    await user.click(screen.getByRole('combobox', { name: 'Repeats' }));
    await user.click(screen.getByRole('option', { name: 'Weekly' }));
    await user.type(screen.getByLabelText('Item 1 name'), 'Membership');
    await user.type(screen.getByLabelText('Item 1 amount'), '25');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveRecurring).toHaveBeenCalled());
    const [gid, uid, existing, input] = saveRecurring.mock.calls[0];
    expect([gid, uid, existing]).toEqual(['g1', 'u1', null]);
    expect(input).toMatchObject({ shopName: 'Gym', period: 'weekly', payerUid: 'u1' });
    expect(input.items[0]).toMatchObject({ name: 'Membership', amount: 2500, category: 'Housing' });
    expect(navigate).toHaveBeenCalledWith('/spend/recurring');
  });

  it('will not save without a name or an item amount', async () => {
    const user = userEvent.setup();
    wrap(<RecurringEditor group={group} uid="u1" />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter a name/);
    expect(saveRecurring).not.toHaveBeenCalled();
  });

  it('amends an existing recurrence, prefilled', async () => {
    const user = userEvent.setup();
    wrap(<RecurringEditor group={group} uid="u2" recurringId="r1" />);
    expect(screen.getByLabelText('Name')).toHaveValue('Landlord');
    expect(screen.getByRole('combobox', { name: 'Repeats' })).toHaveTextContent('Fortnightly');
    await user.click(screen.getByRole('combobox', { name: 'Repeats' }));
    await user.click(screen.getByRole('option', { name: 'Monthly' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveRecurring).toHaveBeenCalled());
    expect(saveRecurring.mock.calls[0][2]).toBe(rec);
    expect(saveRecurring.mock.calls[0][3]).toMatchObject({ period: 'monthly' });
    expect(saveRecurring.mock.calls[0][3].nextDue).toBeUndefined();
  });

  it('leaves the date out when amending without touching it', async () => {
    const user = userEvent.setup();
    wrap(<RecurringEditor group={group} uid="u1" recurringId="r1" />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveRecurring).toHaveBeenCalledTimes(1));
    expect(saveRecurring.mock.calls[0][3].nextDue).toBeUndefined();
  });

  it('sends the date once the user changes it', async () => {
    const user = userEvent.setup();
    wrap(<RecurringEditor group={group} uid="u1" recurringId="r1" />);
    await user.click(screen.getByRole('button', { name: 'Next on: Jun 15, 2026' }));
    await user.click(screen.getByRole('button', { name: 'pick 1 July' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveRecurring).toHaveBeenCalledTimes(1));
    expect(saveRecurring.mock.calls[0][3].nextDue).toBe('2026-07-01');
  });

  it('keeps the category of an item whose category was archived', async () => {
    const user = userEvent.setup();
    cats.value = {
      all: [{ id: 'c1', name: 'Housing', order: 0, archived: false }, { id: 'c9', name: 'Rent', order: 1, archived: true }],
      active: [{ id: 'c1', name: 'Housing', order: 0, archived: false }],
      loading: false,
    };
    useRecurring.mockReturnValue({
      items: [{ ...rec, items: [{ ...rec.items[0], categoryId: 'c9', category: 'Rent' }] }],
      loading: false,
    });
    wrap(<RecurringEditor group={group} uid="u1" recurringId="r1" />);
    await user.click(screen.getByRole('combobox', { name: 'Item 1 category' }));
    expect(screen.getByRole('option', { name: 'Rent (archived)' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveRecurring).toHaveBeenCalled());
    expect(saveRecurring.mock.calls[0][3].items[0]).toMatchObject({ categoryId: 'c9', category: 'Rent' });
  });

  it('waits for categories, so a new item never has an empty category', () => {
    cats.value = { all: [], active: [], loading: true };
    wrap(<RecurringEditor group={group} uid="u1" />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
  });

  it('asks for a category when the group has none', async () => {
    const user = userEvent.setup();
    cats.value = { all: [], active: [], loading: false };
    wrap(<RecurringEditor group={group} uid="u1" />);
    await user.type(screen.getByLabelText('Name'), 'Gym');
    await user.type(screen.getByLabelText('Item 1 name'), 'Fee');
    await user.type(screen.getByLabelText('Item 1 amount'), '5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Add a category/);
    expect(saveRecurring).not.toHaveBeenCalled();
  });

  it('removes from the editor after confirming', async () => {
    const user = userEvent.setup();
    wrap(<RecurringEditor group={group} uid="u1" recurringId="r1" />);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removeRecurring).toHaveBeenCalledWith('g1', 'r1'));
    expect(navigate).toHaveBeenCalledWith('/spend/recurring');
  });

  it('uses the app\'s own controls, not the browser\'s', async () => {
    const user = userEvent.setup();
    const { container } = wrap(<RecurringEditor group={group} uid="u1" />);
    expect(container.querySelector('select, input[type="date"]')).toBeNull();
    // Paid by is the member pills of the new expense page.
    expect(screen.getByRole('radiogroup', { name: 'Paid by' })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Bo/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Shared' }));
    await user.type(screen.getByLabelText('Name'), 'Gym');
    await user.type(screen.getByLabelText('Item 1 name'), 'Fee');
    await user.type(screen.getByLabelText('Item 1 amount'), '5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveRecurring).toHaveBeenCalled());
    expect(saveRecurring.mock.calls[0][3]).toMatchObject({ payerUid: 'u2' });
    expect(saveRecurring.mock.calls[0][3].items[0]).toMatchObject({ shared: false });
  });

  it('will not offer a past start date for a new recurrence', async () => {
    const user = userEvent.setup();
    wrap(<RecurringEditor group={group} uid="u1" />);
    await user.click(screen.getByRole('button', { name: /^Starts on:/ }));
    expect(dayPickerProps.value.disabled).toEqual({ before: expect.any(Date) });
  });

  it('says so when the recurrence is gone', () => {
    useRecurring.mockReturnValue({ items: [], loading: false });
    wrap(<RecurringEditor group={group} uid="u1" recurringId="nope" />);
    expect(screen.getByText(/no longer exists/)).toBeInTheDocument();
  });
});
