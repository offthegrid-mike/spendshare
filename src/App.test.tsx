import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import App from './App';
import { useUIStore } from './stores/uiStore';
import { paths } from './lib/paths';
import { makeGroup, makeTrip } from './test/fixtures';

const state = vi.hoisted(() => ({
  user: null as { uid: string; email: string } | null,
  groups: [] as unknown[],
  expense: null as { id: string; kind?: string; refundOf?: string } | null,
  refunds: [] as { id: string; total: number }[],
  refundsError: false,
  access: 'allowed' as string,
  groupsUid: undefined as string | undefined,
}));
const flags = vi.hoisted(() => ({ work: false, travel: false }));

vi.mock('./lib/features', () => ({
  get WORK_ENABLED() {
    return flags.work;
  },
  get TRAVEL_ENABLED() {
    return flags.travel;
  },
  DARK_MODE_ENABLED: true,
}));

vi.mock('./hooks/useAuth', () => ({ useAuth: () => ({ user: state.user, loading: false }) }));
vi.mock('./hooks/useAllowlist', () => ({ useAllowlist: () => state.access }));
vi.mock('./hooks/useGroups', () => ({
  useGroups: (uid: string | undefined) => {
    state.groupsUid = uid;
    return { groups: state.groups, loading: false };
  },
}));
vi.mock('./hooks/useGroup', () => ({ useGroup: () => ({ group: state.groups[0] ?? null }) }));
vi.mock('./hooks/useExpense', () => ({
  useExpense: () => ({ expense: state.expense, items: [], loading: false }),
}));
vi.mock('./hooks/useIncome', () => ({ useIncome: () => ({ income: null, loading: false }) }));
vi.mock('./hooks/useTripRecords', () => ({ useTripRecords: () => undefined }));
vi.mock('./hooks/useWorkSettings', async () => {
  const { DEFAULT_WORK_SETTINGS } = await import('./lib/work/workSettings');
  return { useWorkSettings: () => ({ settings: DEFAULT_WORK_SETTINGS, loading: false, loaded: true }) };
});

vi.mock('./components/Layout', async () => {
  const { Outlet } = await import('react-router-dom');
  return { default: () => <Outlet /> };
});
vi.mock('./features/auth/SignIn', () => ({ default: () => <div data-testid="sign-in" /> }));
vi.mock('./features/auth/NotAllowed', () => ({
  default: ({ status }: { status: string }) => <div data-testid="not-allowed" data-status={status} />,
}));
vi.mock('./features/groups/CreateGroup', () => ({ default: () => <div data-testid="create-group" /> }));
vi.mock('./features/invites/PendingInvites', () => ({ default: () => <div data-testid="pending-invites" /> }));
vi.mock('./features/groups/GroupSettings', () => ({ default: () => <div data-testid="group-settings" /> }));
vi.mock('./features/invites/SendInvite', () => ({ default: () => <div data-testid="send-invite" /> }));
vi.mock('./hooks/useRecurringGeneration', () => ({ useRecurringGeneration: () => undefined }));
vi.mock('./features/recurring/RecurringList', () => ({ default: () => <div data-testid="recurring-list" /> }));
vi.mock('./features/recurring/RecurringEditor', () => ({
  default: ({ recurringId }: { recurringId?: string }) => <div data-testid="recurring-editor">{recurringId ?? 'new'}</div>,
}));
vi.mock('./features/categories/CategoryManager', () => ({ default: () => <div data-testid="category-manager" /> }));
vi.mock('./features/expenses/ExpenseEditor', () => ({
  default: ({ expense, refunded }: { expense?: { id: string }; refunded?: number }) => (
    <div data-testid="expense-editor" data-expense={expense?.id ?? ''} data-refunded={refunded ?? ''} />
  ),
}));
vi.mock('./hooks/useRefunds', () => ({
  useRefunds: () => ({ refunds: state.refunds, loading: false, error: state.refundsError }),
}));
vi.mock('./features/expenses/RefundRoute', () => ({
  default: ({ originalId, refund }: { originalId: string; refund?: { id: string } }) => (
    <div data-testid="refund-route" data-original={originalId} data-expense={refund?.id ?? ''} />
  ),
}));
vi.mock('./features/tags/TagsScreen', () => ({ default: () => <div data-testid="tags-screen" /> }));
vi.mock('./features/tags/TagScreen', () => ({
  default: ({ tag }: { tag: string }) => <div data-testid="tag-screen" data-tag={tag} />,
}));
vi.mock('./features/prices/PriceScreen', () => ({
  default: ({ name }: { name: string }) => <div data-testid="price-screen" data-name={name} />,
}));
vi.mock('./features/expenses/ExpenseList', () => ({ default: () => <div data-testid="expense-list" /> }));
vi.mock('./features/income/IncomeEditor', () => ({ default: () => <div data-testid="income-editor" /> }));
vi.mock('./features/summary/Summary', () => ({ default: () => <div data-testid="summary" /> }));
vi.mock('./features/more/MoreScreen', () => ({ default: () => <div data-testid="more-screen" /> }));
vi.mock('./features/search/SearchScreen', () => ({ default: () => <div data-testid="search-screen" /> }));
vi.mock('./features/work/TodayTab', () => ({ default: () => <div data-testid="work-today" /> }));
vi.mock('./features/work/MonthTab', () => ({ default: () => <div data-testid="work-month" /> }));
vi.mock('./features/work/YearTab', () => ({ default: () => <div data-testid="work-year" /> }));
vi.mock('./features/work/WorkSettings', () => ({ default: () => <div data-testid="work-more" /> }));
vi.mock('./features/home/HomeScreen', () => ({
  default: ({ user, groups, group, trips }: {
    user: { uid: string }; groups: unknown[]; group: { id: string } | null; trips: { id: string }[];
  }) => (
    <div
      data-testid="home-screen" data-user={user.uid} data-groups={groups.length} data-group={group?.id ?? ''}
      data-trips={trips.map((t) => t.id).join(',')}
    />
  ),
}));
vi.mock('./features/travel/TripList', () => ({
  default: ({ trips }: { trips: { id: string }[] }) => <div data-testid="trip-list" data-trips={trips.map((t) => t.id).join(',')} />,
}));
vi.mock('./features/travel/TripScreen', () => ({ default: () => <div data-testid="trip-screen" /> }));
vi.mock('./features/travel/NewTripScreen', () => ({
  default: ({ defaultCurrency }: { defaultCurrency: string }) => <div data-testid="new-trip" data-currency={defaultCurrency} />,
}));
vi.mock('./features/travel/tripRoutes', () => ({
  NewTripExpenseRoute: () => <div data-testid="new-trip-expense" />,
  TripExpenseRoute: () => <div data-testid="trip-expense" />,
  EditTripExpenseRoute: () => <div data-testid="edit-trip-expense" />,
  TripSummaryRoute: () => <div data-testid="trip-summary" />,
  TripCashRoute: () => <div data-testid="trip-cash" />,
}));
vi.mock('./features/travel/TripSettings', () => ({
  default: ({ trip }: { trip: { id: string } }) => <div data-testid="trip-settings" data-trip={trip.id} />,
}));

const mike = { uid: 'mike', email: 'mike@example.com' };
const home = makeGroup('g1', 'Home');

function Location() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="location">{pathname + search + hash}</output>;
}

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Location />
    </MemoryRouter>,
  );
}

const location = () => screen.getByTestId('location').textContent;

beforeEach(() => {
  flags.work = false;
  flags.travel = false;
  state.user = mike;
  state.groups = [home];
  state.expense = null;
  state.access = 'allowed';
  state.groupsUid = undefined;
  useUIStore.setState({ selectedGroupId: 'g1', pendingGroupId: null });
});

describe('App routes', () => {
  it('sends / to the expenses list while the work tracker is off', () => {
    flags.work = false;
    renderApp('/');
    expect(screen.getByTestId('expense-list')).toBeInTheDocument();
    expect(screen.queryByTestId('home-screen')).toBeNull();
    expect(location()).toBe('/spend');
  });

  it('redirects the old /summary to /spend/summary', () => {
    renderApp('/summary');
    expect(screen.getByTestId('summary')).toBeInTheDocument();
    expect(location()).toBe('/spend/summary');
  });

  it('redirects an old path with a trailing slash', () => {
    renderApp('/summary/');
    expect(screen.getByTestId('summary')).toBeInTheDocument();
    expect(location()).toBe('/spend/summary');
  });

  it('keeps the query and hash when redirecting an old path', () => {
    renderApp('/search?q=milk%20bread#top');
    expect(screen.getByTestId('search-screen')).toBeInTheDocument();
    expect(location()).toBe('/spend/search?q=milk%20bread#top');
  });

  it('redirects an old edit-expense path with its id', () => {
    renderApp('/expense/abc123/edit');
    expect(location()).toBe('/spend/expense/abc123/edit');
  });

  it('sends an unknown path to the expenses list', () => {
    renderApp('/nope');
    expect(screen.getByTestId('expense-list')).toBeInTheDocument();
    expect(location()).toBe('/spend');
  });

  it.each([paths.work, paths.workMonth, paths.workYear, paths.workMore])(
    'sends %s to the expenses list while the work tracker is off',
    (path) => {
      renderApp(path);
      expect(screen.getByTestId('expense-list')).toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Work' })).toBeNull();
      expect(screen.queryByTestId('work-today')).toBeNull();
      expect(location()).toBe('/spend');
    },
  );
});

describe('App route table', () => {
  // The child routes in App.tsx are string literals and every link comes from `paths`,
  // so a typo in either one would still typecheck. Rendering each path pins them together.
  const screens = [
    { name: 'spend', path: paths.spend, screen: 'expense-list' },
    { name: 'summary', path: paths.summary, screen: 'summary' },
    { name: 'income', path: paths.income, screen: 'income-editor' },
    { name: 'search', path: paths.search, screen: 'search-screen' },
    { name: 'more', path: paths.more, screen: 'more-screen' },
    { name: 'categories', path: paths.categories, screen: 'category-manager' },
    { name: 'group settings', path: paths.groupSettings, screen: 'group-settings' },
    { name: 'group invites', path: paths.groupInvites, screen: 'send-invite' },
    { name: 'new expense', path: paths.newExpense, screen: 'expense-editor', editing: '' },
    { name: 'edit expense', path: paths.editExpense('x'), screen: 'expense-editor', editing: 'x' },
    { name: 'refund', path: paths.refundExpense('x'), screen: 'refund-route', editing: '' },
    { name: 'tags', path: paths.tags, screen: 'tags-screen' },
    { name: 'recurring', path: paths.recurring, screen: 'recurring-list' },
    { name: 'new recurring', path: paths.newRecurring, screen: 'recurring-editor' },
    { name: 'edit recurring', path: paths.editRecurring('r1'), screen: 'recurring-editor' },
  ];

  it.each(screens)('serves $name at $path without redirecting', ({ path, screen: testId, editing }) => {
    state.expense = { id: 'x' };
    renderApp(path);
    expect(screen.getByTestId(testId)).toBeInTheDocument();
    expect(location()).toBe(path);
    if (editing !== undefined) expect(screen.getByTestId(testId)).toHaveAttribute('data-expense', editing);
  });
});

describe('App tags', () => {
  it("opens a tag's page with the tag decoded from the path", () => {
    renderApp(paths.tag('Holiday 2026'));
    expect(screen.getByTestId('tag-screen')).toHaveAttribute('data-tag', 'Holiday 2026');
  });
});

describe('App prices', () => {
  it("opens an item's price page with the name decoded from the path", () => {
    renderApp(paths.price('Milk 2L'));
    expect(screen.getByTestId('price-screen')).toHaveAttribute('data-name', 'Milk 2L');
  });
});

describe('App refunds', () => {
  it("won't edit a purchase without knowing what has been refunded from it", () => {
    state.expense = { id: 'e1' };
    state.refundsError = true;
    try {
      renderApp(paths.editExpense('e1'));
      expect(screen.getByText("Could not load this expense's refunds. Please try again.")).toBeInTheDocument();
      expect(screen.queryByTestId('expense-editor')).toBeNull();
    } finally {
      state.refundsError = false;
    }
  });

  it("passes what has been refunded from a purchase to its editor", () => {
    state.expense = { id: 'e1' };
    state.refunds = [{ id: 'r1', total: 1500 }, { id: 'r2', total: 500 }];
    try {
      renderApp(paths.editExpense('e1'));
      expect(screen.getByTestId('expense-editor')).toHaveAttribute('data-refunded', '2000');
    } finally {
      state.refunds = [];
    }
  });

  it('edits an existing refund as a refund of its original', () => {
    state.expense = { id: 'r1', kind: 'refund', refundOf: 'e1' };
    renderApp(paths.editExpense('r1'));
    const route = screen.getByTestId('refund-route');
    expect(route).toHaveAttribute('data-original', 'e1');
    expect(route).toHaveAttribute('data-expense', 'r1');
    expect(screen.queryByTestId('expense-editor')).toBeNull();
  });
});

describe('App gates', () => {
  it('turns away a signed-in user who is not on the allowlist, without loading their groups', () => {
    state.access = 'denied';
    renderApp('/spend');
    expect(screen.getByTestId('not-allowed')).toHaveAttribute('data-status', 'denied');
    expect(screen.queryByTestId('expense-list')).toBeNull();
    expect(state.groupsUid).toBeUndefined();
  });

  it('asks a signed-in user with an unverified email to verify it', () => {
    state.access = 'unverified';
    renderApp('/spend');
    expect(screen.getByTestId('not-allowed')).toHaveAttribute('data-status', 'unverified');
  });

  it('shows the splash while the allowlist check is loading', () => {
    state.access = 'loading';
    renderApp('/spend');
    expect(screen.queryByTestId('not-allowed')).toBeNull();
    expect(screen.queryByTestId('expense-list')).toBeNull();
  });

  it('loads the groups of an allowed user', () => {
    renderApp('/spend');
    expect(state.groupsUid).toBe('mike');
    expect(screen.getByTestId('expense-list')).toBeInTheDocument();
  });

  it('shows the sign-in screen at a /spend path when signed out, without redirecting', () => {
    state.user = null;
    renderApp('/spend/summary');
    expect(screen.getByTestId('sign-in')).toBeInTheDocument();
    expect(location()).toBe('/spend/summary');
  });

  it('asks a signed-in user with no groups to create one, beside any pending invites', () => {
    state.groups = [];
    renderApp('/spend');
    expect(screen.getByTestId('create-group')).toBeInTheDocument();
    expect(screen.getByTestId('pending-invites')).toBeInTheDocument();
  });

  it('offers no way back to Home from the household gate while the work tracker is off', () => {
    state.groups = [];
    renderApp('/spend');
    expect(screen.getByTestId('create-group')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Home' })).toBeNull();
  });

  it('applies the same gate to every /spend screen', () => {
    state.groups = [];
    renderApp('/spend/summary');
    expect(screen.getByTestId('create-group')).toBeInTheDocument();
    expect(screen.getByTestId('pending-invites')).toBeInTheDocument();
    expect(screen.queryByTestId('summary')).toBeNull();
  });
});

describe('App with the work tracker on', () => {
  beforeEach(() => {
    flags.work = true;
  });

  it('shows Home at / without redirecting', () => {
    renderApp('/');
    expect(screen.getByTestId('home-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('expense-list')).toBeNull();
    expect(location()).toBe('/');
  });

  it('hands Home the user, the groups and the selected group', () => {
    renderApp('/');
    const homeScreen = screen.getByTestId('home-screen');
    expect(homeScreen).toHaveAttribute('data-user', 'mike');
    expect(homeScreen).toHaveAttribute('data-groups', '1');
    expect(homeScreen).toHaveAttribute('data-group', 'g1');
  });

  it('shows Home at / even with no groups', () => {
    state.groups = [];
    renderApp('/');
    expect(screen.getByTestId('home-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('create-group')).toBeNull();
    expect(location()).toBe('/');
  });

  it('still asks for a household at /spend when there are no groups', () => {
    state.groups = [];
    renderApp('/spend');
    expect(screen.getByTestId('create-group')).toBeInTheDocument();
    expect(screen.getByTestId('pending-invites')).toBeInTheDocument();
    expect(screen.queryByTestId('home-screen')).toBeNull();
  });

  it('offers a way back to Home above the household gate', () => {
    state.groups = [];
    renderApp('/spend');
    const back = screen.getByRole('link', { name: 'Home' });
    expect(back).toHaveAttribute('href', '/');
    const follows = (id: string) =>
      Boolean(back.compareDocumentPosition(screen.getByTestId(id)) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows('pending-invites')).toBe(true);
    expect(follows('create-group')).toBe(true);
  });

  it('goes to Home from the household gate', async () => {
    state.groups = [];
    renderApp('/spend');
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    expect(location()).toBe('/');
    expect(screen.getByTestId('home-screen')).toBeInTheDocument();
    expect(screen.queryByTestId('create-group')).toBeNull();
  });

  it('keeps /spend on the expenses list', () => {
    renderApp('/spend');
    expect(screen.getByTestId('expense-list')).toBeInTheDocument();
    expect(location()).toBe('/spend');
  });

  it('shows the sign-in screen at / when signed out', () => {
    state.user = null;
    renderApp('/');
    expect(screen.getByTestId('sign-in')).toBeInTheDocument();
    expect(screen.queryByTestId('home-screen')).toBeNull();
  });

  it('serves the Work layout and the Today tab at /work without redirecting', () => {
    renderApp(paths.work);
    expect(screen.getByRole('navigation', { name: 'Work' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Work' })).toBeInTheDocument();
    expect(screen.getByTestId('work-today')).toBeInTheDocument();
    expect(location()).toBe('/work');
  });

  it('serves the Month, Year and More tabs inside the Work layout', () => {
    let { unmount } = renderApp(paths.workMonth);
    expect(screen.getByTestId('work-month')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Work' })).toBeInTheDocument();
    expect(location()).toBe('/work/month');
    unmount();

    ({ unmount } = renderApp(paths.workYear));
    expect(screen.getByTestId('work-year')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Work' })).toBeInTheDocument();
    expect(location()).toBe('/work/year');
    unmount();

    renderApp(paths.workMore);
    expect(screen.getByTestId('work-more')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Work' })).toBeInTheDocument();
    expect(location()).toBe('/work/more');
  });

  it('works for a user with no groups', () => {
    state.groups = [];
    renderApp(paths.work);
    expect(screen.getByTestId('work-today')).toBeInTheDocument();
    expect(screen.queryByTestId('create-group')).toBeNull();
  });

  it('shows the sign-in screen at /work when signed out', () => {
    state.user = null;
    renderApp(paths.work);
    expect(screen.getByTestId('sign-in')).toBeInTheDocument();
    expect(screen.queryByTestId('work-today')).toBeNull();
  });
});

describe('App with trips', () => {
  const japan = makeTrip('japan', 'Japan', '2027-05-10', '2027-05-20');

  beforeEach(() => {
    flags.work = true;
    flags.travel = true;
    state.groups = [japan, home];
  });

  it('hands Home the households and the trips separately', () => {
    renderApp('/');
    const homeScreen = screen.getByTestId('home-screen');
    expect(homeScreen).toHaveAttribute('data-groups', '1');
    expect(homeScreen).toHaveAttribute('data-trips', 'japan');
  });

  it('never selects a trip as the household, even when it comes first', () => {
    useUIStore.setState({ selectedGroupId: null });
    renderApp('/');
    expect(useUIStore.getState().selectedGroupId).toBe('g1');
  });

  it('moves a stale selection off a trip onto a household', () => {
    useUIStore.setState({ selectedGroupId: 'japan' });
    renderApp('/');
    expect(useUIStore.getState().selectedGroupId).toBe('g1');
  });

  it('serves the trip list, a new trip, a trip and its settings under /travel', () => {
    const { unmount } = renderApp('/travel');
    expect(screen.getByTestId('trip-list')).toHaveAttribute('data-trips', 'japan');
    unmount();
    const second = renderApp('/travel/new');
    expect(screen.getByTestId('new-trip')).toHaveAttribute('data-currency', 'AUD');
    second.unmount();
    const third = renderApp('/travel/japan');
    expect(screen.getByTestId('trip-screen')).toBeInTheDocument();
    third.unmount();
    renderApp('/travel/japan/settings');
    expect(screen.getByTestId('trip-settings')).toHaveAttribute('data-trip', 'japan');
  });

  it('defaults a new trip to the selected household’s currency', () => {
    const usd = { ...makeGroup('g2', 'Flat'), currency: 'USD' };
    state.groups = [japan, home, usd];
    useUIStore.setState({ selectedGroupId: 'g2' });
    renderApp('/travel/new');
    expect(screen.getByTestId('new-trip')).toHaveAttribute('data-currency', 'USD');
  });

  it('serves adding, viewing and editing a trip expense', () => {
    const first = renderApp('/travel/japan/expense/new');
    expect(screen.getByTestId('new-trip-expense')).toBeInTheDocument();
    first.unmount();
    const second = renderApp('/travel/japan/expense/e1');
    expect(screen.getByTestId('trip-expense')).toBeInTheDocument();
    second.unmount();
    const third = renderApp('/travel/japan/expense/e1/edit');
    expect(screen.getByTestId('edit-trip-expense')).toBeInTheDocument();
    third.unmount();
    const fourth = renderApp('/travel/japan/summary');
    expect(screen.getByTestId('trip-summary')).toBeInTheDocument();
    fourth.unmount();
    renderApp('/travel/japan/cash');
    expect(screen.getByTestId('trip-cash')).toBeInTheDocument();
  });

  it('sends the settings of an unknown trip back to the trip list', () => {
    renderApp('/travel/nope/settings');
    expect(location()).toBe('/travel');
  });

  it('has no /travel while Travel is off', () => {
    flags.travel = false;
    renderApp('/travel');
    expect(screen.queryByTestId('trip-list')).toBeNull();
  });
});
