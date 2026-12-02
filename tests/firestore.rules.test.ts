import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  arrayUnion, collection, deleteDoc, deleteField, doc, getDoc, getDocs, serverTimestamp, setDoc, Timestamp, updateDoc, writeBatch,
} from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';

const rules = readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8');

// Every rule requires a verified email on the allowlist. These are the emails
// the suites sign in with; initRulesEnv seeds them and re-seeds after a clear.
const ALLOWLISTED = ['usera@test.com', 'userb@test.com', 'userc@test.com', 'alicea@test.com', 'bob@test.com'];

async function seedAllowlist(env: RulesTestEnvironment) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await Promise.all(ALLOWLISTED.map((email) => setDoc(doc(ctx.firestore(), 'allowlist', email), {})));
  });
}

// A test environment whose contexts sign in as `<uid>@test.com`, verified,
// unless the test passes its own email claims.
async function initRulesEnv(): Promise<RulesTestEnvironment> {
  const env = await initializeTestEnvironment({
    projectId: 'demo-spendshare',
    firestore: { rules, host: 'localhost', port: 8080 },
  });
  const clear = env.clearFirestore.bind(env);
  env.clearFirestore = async () => {
    await clear();
    await seedAllowlist(env);
  };
  const authenticated = env.authenticatedContext.bind(env);
  env.authenticatedContext = (uid, claims) =>
    authenticated(uid, { email: `${uid.toLowerCase()}@test.com`, email_verified: true, ...claims });
  await seedAllowlist(env);
  return env;
}

describe('Firestore Rules - sign-in allowlist', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const stranger = () => testEnv.authenticatedContext('stranger');

  it('denies a verified user who is not on the allowlist their own user document', async () => {
    await assertFails(getDoc(doc(stranger().firestore(), 'users', 'stranger')));
    await assertFails(setDoc(doc(stranger().firestore(), 'users', 'stranger'), { uid: 'stranger' }));
  });

  it('denies a user who is not on the allowlist creating a group', async () => {
    await assertFails(setDoc(doc(stranger().firestore(), 'groups', 'strangerGroup'), {
      ownerUid: 'stranger', name: 'Mine', currency: 'AUD',
      members: { stranger: { role: 'owner' } }, memberUids: ['stranger'],
    }));
  });

  it('denies an allowlisted email that is not verified', async () => {
    const unverified = testEnv.authenticatedContext('userA', { email_verified: false });
    await assertFails(getDoc(doc(unverified.firestore(), 'users', 'userA')));
  });

  it('allows an allowlisted, verified email whatever its case', async () => {
    const userA = testEnv.authenticatedContext('userA', { email: 'UserA@Test.com' });
    await assertSucceeds(getDoc(doc(userA.firestore(), 'users', 'userA')));
  });

  it('lets anyone signed in read their own allowlist entry, and only their own', async () => {
    await assertSucceeds(getDoc(doc(stranger().firestore(), 'allowlist', 'stranger@test.com')));
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext('userA').firestore(), 'allowlist', 'usera@test.com')));
    await assertFails(getDoc(doc(stranger().firestore(), 'allowlist', 'usera@test.com')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'allowlist', 'usera@test.com')));
  });

  it('never lets the app list or write the allowlist', async () => {
    const userA = testEnv.authenticatedContext('userA');
    await assertFails(getDocs(collection(userA.firestore(), 'allowlist')));
    await assertFails(setDoc(doc(stranger().firestore(), 'allowlist', 'stranger@test.com'), {}));
    await assertFails(setDoc(doc(userA.firestore(), 'allowlist', 'friend@test.com'), {}));
    await assertFails(deleteDoc(doc(userA.firestore(), 'allowlist', 'usera@test.com')));
  });
});

describe('Firestore Rules - /users collection', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  it('denies reading another user document', async () => {
    const userA = testEnv.authenticatedContext('userA');
    await assertFails(getDoc(doc(userA.firestore(), 'users', 'userB')));
  });

  it('allows reading own user document', async () => {
    const userA = testEnv.authenticatedContext('userA');
    await assertSucceeds(getDoc(doc(userA.firestore(), 'users', 'userA')));
  });

  it('denies unauthenticated read', async () => {
    const unauth = testEnv.unauthenticatedContext();
    await assertFails(getDoc(doc(unauth.firestore(), 'users', 'userA')));
  });
});

describe('Firestore Rules - /groups privilege escalation', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
    // Seed: group with ownerUid=userA, members={userA, userB}, memberUids=[userA, userB]
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'group1'), {
        ownerUid: 'userA',
        name: 'Test Group',
        currency: 'USD',
        members: {
          userA: { uid: 'userA', name: 'Alice', email: 'alice@test.com', role: 'owner' },
          userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        },
        memberUids: ['userA', 'userB'],
        createdAt: new Date(),
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  it('denies member changing ownerUid', async () => {
    const userB = testEnv.authenticatedContext('userB');
    await assertFails(updateDoc(doc(userB.firestore(), 'groups', 'group1'), { ownerUid: 'userB' }));
  });

  it('denies member rewriting members map', async () => {
    const userB = testEnv.authenticatedContext('userB');
    await assertFails(
      updateDoc(doc(userB.firestore(), 'groups', 'group1'), {
        members: { userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com' } },
        memberUids: ['userB'],
      })
    );
  });

  it('denies member rewriting memberUids array', async () => {
    const userB = testEnv.authenticatedContext('userB');
    await assertFails(
      updateDoc(doc(userB.firestore(), 'groups', 'group1'), { memberUids: ['userB'] })
    );
  });

  it('denies member deleting the group', async () => {
    const userB = testEnv.authenticatedContext('userB');
    await assertFails(deleteDoc(doc(userB.firestore(), 'groups', 'group1')));
  });

  it('allows member to update group name', async () => {
    const userB = testEnv.authenticatedContext('userB');
    await assertSucceeds(
      updateDoc(doc(userB.firestore(), 'groups', 'group1'), { name: 'Renamed Group' })
    );
  });

  it('allows member to update currency', async () => {
    const userB = testEnv.authenticatedContext('userB');
    await assertSucceeds(
      updateDoc(doc(userB.firestore(), 'groups', 'group1'), { currency: 'EUR' })
    );
  });

  it('allows owner to update ownerUid (ownership transfer)', async () => {
    const userA = testEnv.authenticatedContext('userA');
    // Owner can transfer ownership; after this, we reset for isolation
    await assertSucceeds(
      updateDoc(doc(userA.firestore(), 'groups', 'group1'), { ownerUid: 'userA' })
    );
  });

  it('allows owner to add/remove members (members map + memberUids)', async () => {
    const userA = testEnv.authenticatedContext('userA');
    await assertSucceeds(
      updateDoc(doc(userA.firestore(), 'groups', 'group1'), {
        'members.userC': { uid: 'userC', name: 'Carol', email: 'carol@test.com', role: 'member' },
        memberUids: ['userA', 'userB', 'userC'],
      })
    );
  });
});

describe('/groups invite-accept takeover prevention', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
    // Seed: group2 with ownerUid=userA, members={userA, userB}, memberUids=[userA, userB]
    // and a pending invite for userc@test.com
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'group2'), {
        ownerUid: 'userA',
        name: 'Takeover Test Group',
        currency: 'USD',
        members: {
          userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com' },
          userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com' },
        },
        memberUids: ['userA', 'userB'],
        createdAt: new Date(),
      });
      await setDoc(doc(db, 'groups', 'group2', 'invites', 'userc@test.com'), {
        status: 'pending',
        email: 'userc@test.com',
        groupId: 'group2',
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  it('denies invite-accept that evicts existing members', async () => {
    // userC wipes userA and userB, sets only themselves
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group2'), {
      members: { userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com' } },
      memberUids: ['userC']
    }));
  });

  it('allows invite-accept that preserves existing members', async () => {
    // userC adds themselves while keeping userA and userB
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertSucceeds(updateDoc(doc(userC.firestore(), 'groups', 'group2'), {
      members: {
        userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com' },
        userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com' },
        userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'member' }
      },
      memberUids: ['userA', 'userB', 'userC']
    }));
  });
});

describe('/groups invite-accept arbitrary-UID injection (H-1)', () => {
  let testEnv: RulesTestEnvironment;

  beforeEach(async () => {
    testEnv = await initRulesEnv();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'group3'), {
        ownerUid: 'userA',
        name: 'Injection Test Group',
        currency: 'USD',
        members: {
          userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' },
          userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        },
        memberUids: ['userA', 'userB'],
        createdAt: new Date(),
      });
      await setDoc(doc(db, 'groups', 'group3', 'invites', 'userc@test.com'), {
        status: 'pending',
        email: 'userc@test.com',
        groupId: 'group3',
      });
    });
  });

  afterEach(async () => {
    await testEnv.cleanup();
  });

  it('denies accept that adds a UID other than the caller to memberUids', async () => {
    // userC has a valid pending invite, but injects attackerX into memberUids
    // while only putting themselves in the members map.
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group3'), {
      members: {
        userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' },
        userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'member' },
      },
      // adds attackerX (not the caller) as the single new memberUids element
      memberUids: ['userA', 'userB', 'attackerX'],
    }));
  });

  it('denies accept that adds extra keys to the members map', async () => {
    // userC adds both themselves and an arbitrary attackerX to the members map.
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group3'), {
      members: {
        userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' },
        userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'member' },
        attackerX: { uid: 'attackerX', name: 'Mallory', email: 'mallory@test.com', role: 'member' },
      },
      memberUids: ['userA', 'userB', 'userC'],
    }));
  });

  it('denies accept that pins the new member role to owner', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group3'), {
      members: {
        userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' },
        userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'owner' },
      },
      memberUids: ['userA', 'userB', 'userC'],
    }));
  });

  it("denies accept that rewrites an existing member's entry", async () => {
    // Keys are preserved, but the owner's name/email are tampered with.
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group3'), {
      members: {
        userA: { uid: 'userA', name: 'Hacked', email: 'attacker@test.com', role: 'owner' },
        userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'member' },
      },
      memberUids: ['userA', 'userB', 'userC'],
    }));
  });

  it("denies accept that changes an existing member's role", async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group3'), {
      members: {
        userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'member' },
        userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'owner' },
        userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'member' },
      },
      memberUids: ['userA', 'userB', 'userC'],
    }));
  });

  it('allows a dotted-path accept, as the app writes it', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertSucceeds(updateDoc(doc(userC.firestore(), 'groups', 'group3'), {
      'members.userC': { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'member' },
      memberUids: ['userA', 'userB', 'userC'],
    }));
  });

  it('allows a clean accept that adds only the caller as a member', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertSucceeds(updateDoc(doc(userC.firestore(), 'groups', 'group3'), {
      members: {
        userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' },
        userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        userC: { uid: 'userC', name: 'Carol', email: 'userc@test.com', role: 'member' },
      },
      memberUids: ['userA', 'userB', 'userC'],
    }));
  });
});

describe('/groups/{id}/invites invitee write transitions (M-1)', () => {
  let testEnv: RulesTestEnvironment;

  beforeEach(async () => {
    testEnv = await initRulesEnv();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'group4'), {
        ownerUid: 'userA',
        name: 'Invite State Group',
        currency: 'USD',
        members: { userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' } },
        memberUids: ['userA'],
        createdAt: new Date(),
      });
      // A revoked invite for userc@test.com
      await setDoc(doc(db, 'groups', 'group4', 'invites', 'userc@test.com'), {
        status: 'revoked',
        email: 'userc@test.com',
        groupId: 'group4',
      });
    });
  });

  afterEach(async () => {
    await testEnv.cleanup();
  });

  it('denies invitee resurrecting a revoked invite back to pending', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group4', 'invites', 'userc@test.com'), {
      status: 'pending',
    }));
  });

  it('allows invitee declining their own invite', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertSucceeds(updateDoc(doc(userC.firestore(), 'groups', 'group4', 'invites', 'userc@test.com'), {
      status: 'declined',
    }));
  });

  it('allows a group member (owner) to revoke an invite back/forth', async () => {
    const userA = testEnv.authenticatedContext('userA', { email: 'alicea@test.com', email_verified: true });
    await assertSucceeds(updateDoc(doc(userA.firestore(), 'groups', 'group4', 'invites', 'userc@test.com'), {
      status: 'pending',
    }));
  });
});

describe('/groups invites email_verified gating (L-1)', () => {
  let testEnv: RulesTestEnvironment;

  beforeEach(async () => {
    testEnv = await initRulesEnv();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'group5'), {
        ownerUid: 'userA',
        name: 'Verify Group',
        currency: 'USD',
        members: { userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' } },
        memberUids: ['userA'],
        createdAt: new Date(),
      });
      await setDoc(doc(db, 'groups', 'group5', 'invites', 'userc@test.com'), {
        status: 'pending',
        email: 'userc@test.com',
        groupId: 'group5',
      });
    });
  });

  afterEach(async () => {
    await testEnv.cleanup();
  });

  it('denies unverified-email invitee reading their nested invite doc', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: false });
    await assertFails(getDoc(doc(userC.firestore(), 'groups', 'group5', 'invites', 'userc@test.com')));
  });

  it('denies unverified-email invitee writing their nested invite doc', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: false });
    await assertFails(updateDoc(doc(userC.firestore(), 'groups', 'group5', 'invites', 'userc@test.com'), {
      status: 'declined',
    }));
  });

  it('allows verified-email invitee reading their nested invite doc', async () => {
    const userC = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true });
    await assertSucceeds(getDoc(doc(userC.firestore(), 'groups', 'group5', 'invites', 'userc@test.com')));
  });
});

describe('/groups financial sub-collection validation (M-2)', () => {
  let testEnv: RulesTestEnvironment;

  beforeEach(async () => {
    testEnv = await initRulesEnv();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'group6'), {
        ownerUid: 'userA',
        name: 'Finance Group',
        currency: 'USD',
        members: {
          userA: { uid: 'userA', name: 'Alice', email: 'alicea@test.com', role: 'owner' },
          userB: { uid: 'userB', name: 'Bob', email: 'bob@test.com', role: 'member' },
        },
        memberUids: ['userA', 'userB'],
        createdAt: new Date(),
      });
    });
  });

  afterEach(async () => {
    await testEnv.cleanup();
  });

  // --- Income author binding (auto-generated IDs) ---
  it('allows a member creating their own income with auto-ID (uid field matches)', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertSucceeds(setDoc(doc(userB.firestore(), 'groups', 'group6', 'income', 'randomAutoId1'), {
      uid: 'userB', month: '2026-06', amount: 500000, description: 'Salary',
    }));
  });

  it('denies creating income when data.uid does not match auth uid', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertFails(setDoc(doc(userB.firestore(), 'groups', 'group6', 'income', 'randomAutoId2'), {
      uid: 'userA', month: '2026-06', amount: 500000,
    }));
  });

  it('denies income with negative amount', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertFails(setDoc(doc(userB.firestore(), 'groups', 'group6', 'income', 'randomAutoId3'), {
      uid: 'userB', month: '2026-06', amount: -100,
    }));
  });

  it("denies a member overwriting another member's existing income doc (update hijack)", async () => {
    // Seed an income doc owned by userA.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'group6', 'income', 'incomeA'), {
        uid: 'userA', month: '2026-06', amount: 500000,
      });
    });
    // userB tries to overwrite userA's doc, claiming it as their own income.
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertFails(setDoc(doc(userB.firestore(), 'groups', 'group6', 'income', 'incomeA'), {
      uid: 'userB', month: '2026-06', amount: 999999,
    }));
  });

  it('allows a member updating their own existing income doc', async () => {
    // Seed an income doc owned by userB.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'group6', 'income', 'incomeB'), {
        uid: 'userB', month: '2026-06', amount: 400000,
      });
    });
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertSucceeds(updateDoc(doc(userB.firestore(), 'groups', 'group6', 'income', 'incomeB'), {
      amount: 450000,
    }));
  });

  // --- Category budgets ---
  describe('recurring expenses', () => {
    const recDoc = (db: Firestore, id = 'r1') => doc(db, 'groups', 'group6', 'recurring', id);
    const asUser = (uid: string, email: string) => testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
    const recurring = (extra: Record<string, unknown> = {}) => ({
      groupId: 'group6', shopName: 'Landlord', payerUid: 'userA', period: 'weekly',
      startDate: '2026-06-01', nextDue: '2026-06-01', total: 30000, createdByUid: 'userB',
      items: [{ name: 'Rent', categoryId: 'c1', category: 'Housing', amount: 30000, unitAmount: 30000, quantity: 1, shared: true }],
      ...extra,
    });

    it('lets a member create, amend and remove one', async () => {
      const bob = asUser('userB', 'bob@test.com');
      await assertSucceeds(setDoc(recDoc(bob), recurring()));
      await assertSucceeds(updateDoc(recDoc(bob), { period: 'monthly', nextDue: '2026-07-01' }));
      await assertSucceeds(deleteDoc(recDoc(bob)));
    });

    it('lets another member amend it, and keeps its author', async () => {
      await assertSucceeds(setDoc(recDoc(asUser('userB', 'bob@test.com')), recurring()));
      await assertSucceeds(updateDoc(recDoc(asUser('userA', 'alicea@test.com')), { shopName: 'Landlord Ltd' }));
      await assertFails(updateDoc(recDoc(asUser('userA', 'alicea@test.com')), { createdByUid: 'userA' }));
    });

    it('denies a non-member, and a new one authored as someone else', async () => {
      await assertFails(setDoc(recDoc(asUser('userC', 'userc@test.com')), recurring({ createdByUid: 'userC' })));
      await assertFails(setDoc(recDoc(asUser('userB', 'bob@test.com')), recurring({ createdByUid: 'userA' })));
    });

    it('denies a payer who is not in the group, an unknown period and a bad date', async () => {
      const bob = asUser('userB', 'bob@test.com');
      await assertFails(setDoc(recDoc(bob), recurring({ payerUid: 'stranger' })));
      await assertFails(setDoc(recDoc(bob), recurring({ period: 'yearly' })));
      await assertFails(setDoc(recDoc(bob), recurring({ nextDue: 'soon' })));
    });

    it('lets a member add the expense a recurrence is due for', async () => {
      const bob = asUser('userB', 'bob@test.com');
      await assertSucceeds(setDoc(doc(bob, 'groups', 'group6', 'expenses', 'rec_r1_2026-06-01'), {
        groupId: 'group6', month: '2026-06', shopName: 'Landlord', payerUid: 'userA', total: 30000, itemCount: 1,
        createdByUid: 'userB', date: Timestamp.now(), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      }));
    });
  });

  describe('category budgets', () => {
    const category = (extra: Record<string, unknown> = {}) => ({ id: 'c1', name: 'Groceries', order: 0, archived: false, ...extra });
    const catDoc = (db: Firestore) => doc(db, 'groups', 'group6', 'categories', 'c1');
    const bob = () => testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true }).firestore();

    it('still lets a member create, rename and archive a category without a budget', async () => {
      await assertSucceeds(setDoc(catDoc(bob()), category()));
      await assertSucceeds(updateDoc(catDoc(bob()), { name: 'Food' }));
      await assertSucceeds(updateDoc(catDoc(bob()), { archived: true }));
    });

    it('allows a whole-cent budget of zero or more', async () => {
      await assertSucceeds(setDoc(catDoc(bob()), category({ monthlyBudget: 40000 })));
      await assertSucceeds(updateDoc(catDoc(bob()), { monthlyBudget: 0 }));
    });

    it('allows setting a budget on an existing category, and removing it again', async () => {
      await assertSucceeds(setDoc(catDoc(bob()), category()));
      await assertSucceeds(updateDoc(catDoc(bob()), { monthlyBudget: 25000 }));
      await assertSucceeds(updateDoc(catDoc(bob()), { monthlyBudget: deleteField() }));
    });

    it('denies a budget that is negative, fractional or not a number', async () => {
      await assertFails(setDoc(catDoc(bob()), category({ monthlyBudget: -1 })));
      await assertFails(setDoc(catDoc(bob()), category({ monthlyBudget: 12.5 })));
      await assertFails(setDoc(catDoc(bob()), category({ monthlyBudget: '400' })));
      await assertFails(setDoc(catDoc(bob()), category({ monthlyBudget: null })));
    });

    it('denies an update that leaves a bad budget on the category', async () => {
      await assertSucceeds(setDoc(catDoc(bob()), category({ monthlyBudget: 40000 })));
      await assertFails(updateDoc(catDoc(bob()), { monthlyBudget: -5 }));
      await assertFails(updateDoc(catDoc(bob()), { monthlyBudget: 1.5 }));
    });

    it('lets a member delete a category and denies a non-member any access', async () => {
      await assertSucceeds(setDoc(catDoc(bob()), category({ monthlyBudget: 40000 })));
      const stranger = testEnv.authenticatedContext('userC', { email: 'userc@test.com', email_verified: true }).firestore();
      await assertFails(getDoc(catDoc(stranger)));
      await assertFails(setDoc(catDoc(stranger), category()));
      await assertSucceeds(deleteDoc(catDoc(bob())));
    });
  });

  // --- Expense numeric checks ---
  describe('refunds', () => {
    const expense = (extra: Record<string, unknown>) => ({
      groupId: 'group6', month: '2026-06', shopName: 'Shop', payerUid: 'userA',
      total: 500, itemCount: 1, createdByUid: 'userB', ...extra,
    });
    const item = (extra: Record<string, unknown>) => ({
      groupId: 'group6', expenseId: 'r1', month: '2026-06', name: 'Milk', categoryId: 'c', category: 'C',
      amount: 500, shared: true, payerUid: 'userA', ...extra,
    });
    const bob = () => testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true }).firestore();

    it('allows a refund linked to its original, with refund items', async () => {
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1' })));
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1', 'items', 'i1'), item({ refund: true })));
    });

    it('denies an unknown expense kind', async () => {
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'gift', refundOf: 'e1' })));
    });

    it('denies a refund that does not name its original', async () => {
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund' })));
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 7 })));
    });

    it('denies refundOf on an expense that is not a refund', async () => {
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ refundOf: 'e1' })));
    });

    it('denies a gift card on a refund', async () => {
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1', giftCardAmount: 100 })));
    });

    it('denies an item refund flag that is not a boolean', async () => {
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1', 'items', 'i1'), item({ refund: 'yes' })));
    });

    it('denies a discount on a refund', async () => {
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1', discountPercent: 2 })));
    });

    it("needs an item's refund flag to match its expense", async () => {
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1'), expense({})));
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1' })));
      // a refund item under a purchase, a plain item under a refund
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1', 'items', 'i1'), item({ expenseId: 'e1', refund: true })));
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1', 'items', 'i1'), item({})));
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1', 'items', 'i1'), item({ expenseId: 'e1' })));
    });

    it('allows a refund and its items saved together in one batch', async () => {
      const db = bob();
      const batch = writeBatch(db);
      batch.set(doc(db, 'groups', 'group6', 'expenses', 'r2'), expense({ kind: 'refund', refundOf: 'e1' }));
      batch.set(doc(db, 'groups', 'group6', 'expenses', 'r2', 'items', 'i1'), item({ expenseId: 'r2', refund: true }));
      await assertSucceeds(batch.commit());
    });

    it('allows up to 10 tags on an item, and no more', async () => {
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1'), expense({})));
      const tags = (n: number) => Array.from({ length: n }, (_, i) => `tag ${i}`);
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1', 'items', 'i1'), item({ expenseId: 'e1', tags: tags(10) })));
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1', 'items', 'i2'), item({ expenseId: 'e1', tags: tags(11) })));
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1', 'items', 'i3'), item({ expenseId: 'e1', tags: 'Holiday' })));
    });

    it('denies moving a refund onto a different original', async () => {
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1' })));
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e2' })));
    });

    it("allows editing a refund's items the way the editor saves them, in one batch", async () => {
      const db = bob();
      await assertSucceeds(setDoc(doc(db, 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1' })));
      await assertSucceeds(setDoc(doc(db, 'groups', 'group6', 'expenses', 'r1', 'items', 'old'), item({ refund: true })));
      const batch = writeBatch(db);
      batch.set(doc(db, 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1', total: 300 }));
      batch.delete(doc(db, 'groups', 'group6', 'expenses', 'r1', 'items', 'old'));
      batch.set(doc(db, 'groups', 'group6', 'expenses', 'r1', 'items', 'new'), item({ amount: 300, refund: true }));
      await assertSucceeds(batch.commit());
    });

    it('allows a refund with many items in one batch, within the rules read limit', async () => {
      const db = bob();
      const batch = writeBatch(db);
      batch.set(doc(db, 'groups', 'group6', 'expenses', 'r3'), expense({ kind: 'refund', refundOf: 'e1', total: 2500, itemCount: 25 }));
      for (let i = 0; i < 25; i++) {
        batch.set(doc(db, 'groups', 'group6', 'expenses', 'r3', 'items', `i${i}`), item({ expenseId: 'r3', amount: 100, refund: true }));
      }
      await assertSucceeds(batch.commit());
    });

    it('denies turning a purchase into a refund, or a refund into a purchase', async () => {
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1'), expense({})));
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'e1'), expense({ kind: 'refund', refundOf: 'e0' })));
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1' })));
      await assertFails(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({})));
      await assertSucceeds(setDoc(doc(bob(), 'groups', 'group6', 'expenses', 'r1'), expense({ kind: 'refund', refundOf: 'e1', total: 400 })));
    });
  });

  it('denies expense with negative total', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertFails(setDoc(doc(userB.firestore(), 'groups', 'group6', 'expenses', 'exp1'), {
      groupId: 'group6', month: '2026-06', shopName: 'Shop', payerUid: 'userA',
      total: -50, itemCount: 1, createdByUid: 'userB',
    }));
  });

  it('denies expense whose createdByUid is another member', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertFails(setDoc(doc(userB.firestore(), 'groups', 'group6', 'expenses', 'exp1'), {
      groupId: 'group6', month: '2026-06', shopName: 'Shop', payerUid: 'userA',
      total: 100, itemCount: 1, createdByUid: 'userA',
    }));
  });

  it('allows a valid expense (payerUid may be another member)', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertSucceeds(setDoc(doc(userB.firestore(), 'groups', 'group6', 'expenses', 'exp1'), {
      groupId: 'group6', month: '2026-06', shopName: 'Shop', payerUid: 'userA',
      total: 100, itemCount: 1, createdByUid: 'userB',
    }));
  });

  // --- Settlement numeric checks ---
  it('denies settlement with negative amount', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertFails(setDoc(doc(userB.firestore(), 'groups', 'group6', 'settlements', '2026-06_userA_userB'), {
      id: '2026-06_userA_userB', month: '2026-06', fromUid: 'userA', toUid: 'userB',
      amount: -100, paid: true, markedByUid: 'userB',
    }));
  });

  it('allows a valid settlement', async () => {
    const userB = testEnv.authenticatedContext('userB', { email: 'bob@test.com', email_verified: true });
    await assertSucceeds(setDoc(doc(userB.firestore(), 'groups', 'group6', 'settlements', '2026-06_userA_userB'), {
      id: '2026-06_userA_userB', month: '2026-06', fromUid: 'userA', toUid: 'userB',
      amount: 100, paid: true, markedByUid: 'userB',
    }));
  });
});

describe('/groups create (a second group)', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'home'), {
        ownerUid: 'userA',
        name: 'Home',
        currency: 'AUD',
        members: { userA: { role: 'owner', displayName: 'Alice', email: 'alice@test.com' } },
        memberUids: ['userA'],
        createdAt: new Date(),
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const newGroup = {
    id: '',
    name: 'Trip',
    currency: 'AUD',
    ownerUid: 'userA',
    members: { userA: { role: 'owner', displayName: 'Alice', email: 'alice@test.com', joinedAt: new Date() } },
    memberUids: ['userA'],
    createdAt: new Date(),
  };

  it('allows a member of one group to create a second group they own', async () => {
    const userA = testEnv.authenticatedContext('userA');
    await assertSucceeds(setDoc(doc(userA.firestore(), 'groups', 'trip'), newGroup));
  });

  it('allows the new owner to seed categories in the new group', async () => {
    const userA = testEnv.authenticatedContext('userA');
    await assertSucceeds(
      setDoc(doc(userA.firestore(), 'groups', 'trip', 'categories', 'c1'), {
        id: 'c1', name: 'Groceries', order: 0, archived: false,
      }),
    );
  });
});

describe('Firestore Rules - Work', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  afterAll(async () => {
    await testEnv.clearFirestore();
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  const DAY = '2026-10-12';
  const at = Timestamp.fromMillis(Date.UTC(2026, 9, 12, 1, 0));

  const revision = (overrides: Record<string, unknown> = {}) => ({
    at, kind: 'save', type: 'home', startTime: '09:00', finishTime: '17:00', minutes: 480,
    addedLater: false, countedInClaim: true, finishConfirmed: true, ...overrides,
  });

  // A valid first-save document: exactly one revision.
  const validDay = (overrides: Record<string, unknown> = {}) => ({
    date: DAY, incomeYear: '2026-27', type: 'home',
    startTime: '09:00', finishTime: '17:00', minutes: 480,
    addedLater: false, countedInClaim: true, finishConfirmed: true,
    finishConfirmedAt: at, firstRecordedAt: at, recordedAt: at, syncedAt: at,
    revisions: [revision()], ...overrides,
  });

  // Office, Leave and cleared days carry no times; undefined values are not allowed in a write.
  const withoutTimes = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !['startTime', 'finishTime', 'minutes'].includes(k)));
  const dayWithoutTimes = (type: string | null) =>
    withoutTimes(validDay({ type, revisions: [withoutTimes(revision({ type }))] }));

  // A first save as the writer sends it in a merge: placeholders for the server time and the revision.
  const firstSave = () => ({
    date: DAY, incomeYear: '2026-27', type: 'home',
    startTime: '09:00', finishTime: '17:00', minutes: 480,
    addedLater: false, countedInClaim: true, finishConfirmed: true,
    finishConfirmedAt: at, firstRecordedAt: at, recordedAt: at,
    syncedAt: serverTimestamp(),
    revisions: arrayUnion(revision()),
  });

  const dayRef = (db: Firestore, uid = 'userA', day = DAY) => doc(db, 'users', uid, 'workDays', day);
  const settingsRef = (db: Firestore, uid = 'userA', id = 'main') => doc(db, 'users', uid, 'workSettings', id);

  const seedDay = async (data: Record<string, unknown> = validDay(), uid = 'userA', day = DAY) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(dayRef(ctx.firestore(), uid, day), data);
    });
  };

  const seedSettings = async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(settingsRef(ctx.firestore()), {
        workWeekdays: [1, 2, 3, 4, 5], defaultMinutes: 480, ratesCentsPerHour: { '2026-27': 70 },
        trackingStartDate: null,
      });
    });
  };

  describe('workDays access', () => {
    it('allows the owner to create a day with one revision', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(dayRef(userA.firestore()), validDay()));
    });

    it('allows the owner to read their own day', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(getDoc(dayRef(userA.firestore())));
    });

    it('denies another signed-in user reading the day', async () => {
      await seedDay();
      const userB = testEnv.authenticatedContext('userB');
      await assertFails(getDoc(dayRef(userB.firestore())));
    });

    it('denies another signed-in user creating a day under the owner', async () => {
      const userB = testEnv.authenticatedContext('userB');
      await assertFails(setDoc(dayRef(userB.firestore(), 'userA'), validDay()));
    });

    it('denies another signed-in user appending a revision', async () => {
      await seedDay();
      const userB = testEnv.authenticatedContext('userB');
      await assertFails(
        updateDoc(dayRef(userB.firestore(), 'userA'), { revisions: arrayUnion(revision({ kind: 'confirm' })) }),
      );
    });

    it('denies an unauthenticated client reading the day', async () => {
      await seedDay();
      const unauth = testEnv.unauthenticatedContext();
      await assertFails(getDoc(dayRef(unauth.firestore(), 'userA')));
    });

    it('denies an unauthenticated client creating a day', async () => {
      const unauth = testEnv.unauthenticatedContext();
      await assertFails(setDoc(dayRef(unauth.firestore(), 'userA'), validDay()));
    });
  });

  describe('workDays revisions', () => {
    it('denies a first save with no revision', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ revisions: [] })));
    });

    it('denies a first save with two revisions', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(
        setDoc(dayRef(userA.firestore()), validDay({ revisions: [revision(), revision({ kind: 'confirm' })] })),
      );
    });

    it('allows an update that appends exactly one revision', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(
        updateDoc(dayRef(userA.firestore()), {
          type: 'office', minutes: deleteField(), startTime: deleteField(), finishTime: deleteField(),
          syncedAt: serverTimestamp(),
          revisions: arrayUnion(withoutTimes(revision({ kind: 'save', type: 'office' }))),
        }),
      );
    });

    it('denies an update that appends no revision', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(updateDoc(dayRef(userA.firestore()), { addedLater: true, syncedAt: serverTimestamp() }));
    });

    it('denies an update that appends two revisions', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(
        updateDoc(dayRef(userA.firestore()), {
          revisions: arrayUnion(revision({ kind: 'confirm' }), revision({ kind: 'include' })),
        }),
      );
    });

    it('denies an update that rewrites an earlier revision', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(
        updateDoc(dayRef(userA.firestore()), {
          revisions: [revision({ minutes: 1 }), revision({ kind: 'confirm' })],
        }),
      );
    });

    it('denies an update that drops the revision history', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(updateDoc(dayRef(userA.firestore()), { revisions: [revision({ kind: 'confirm' })] }));
    });

    it('denies deleting a day', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(deleteDoc(dayRef(userA.firestore())));
    });
  });

  describe('workDays batched merge writes as the app sends them', () => {
    it('allows a first merge save with a server timestamp and one arrayUnion revision', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(dayRef(userA.firestore()), firstSave(), { merge: true }));
    });

    it('allows a later merge save that appends one revision', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(
        setDoc(
          dayRef(userA.firestore()),
          {
            date: DAY, incomeYear: '2026-27', type: 'office', startTime: deleteField(), finishTime: deleteField(),
            minutes: deleteField(), addedLater: false, countedInClaim: true, finishConfirmed: false,
            finishConfirmedAt: deleteField(), recordedAt: at, syncedAt: serverTimestamp(),
            revisions: arrayUnion(withoutTimes(revision({ type: 'office', finishConfirmed: false }))),
          },
          { merge: true },
        ),
      );
    });

    it('allows a cleared day (type null)', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(
        setDoc(
          dayRef(userA.firestore()),
          {
            date: DAY, type: null, startTime: deleteField(), finishTime: deleteField(), minutes: deleteField(),
            addedLater: false, countedInClaim: false, finishConfirmed: false, syncedAt: serverTimestamp(),
            revisions: arrayUnion(withoutTimes(revision({ kind: 'save', type: null, countedInClaim: false, finishConfirmed: false }))),
          },
          { merge: true },
        ),
      );
    });

    it('denies a merge save that appends a second revision in the same write', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(
        setDoc(
          dayRef(userA.firestore()),
          { revisions: arrayUnion(revision({ kind: 'confirm' }), revision({ kind: 'include' })) },
          { merge: true },
        ),
      );
    });
  });

  describe('workDays and settings written in one batch, as the app sends the first day', () => {
    // Reads a document with the rules off, so a denied write can be seen to have left nothing behind.
    const exists = async (pick: (db: Firestore) => ReturnType<typeof doc>) => {
      let found = false;
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        found = (await getDoc(pick(ctx.firestore()))).exists();
      });
      return found;
    };

    it('allows a first day save and the tracking start date together, and both documents exist', async () => {
      const userA = testEnv.authenticatedContext('userA');
      const db = userA.firestore();
      const batch = writeBatch(db);
      batch.set(dayRef(db), firstSave(), { merge: true });
      batch.set(settingsRef(db), { trackingStartDate: DAY }, { merge: true });

      await assertSucceeds(batch.commit());

      expect(await exists((d) => dayRef(d))).toBe(true);
      expect(await exists((d) => settingsRef(d))).toBe(true);
    });

    it('denies the whole batch when the tracking start date is invalid, leaving no day behind', async () => {
      const userA = testEnv.authenticatedContext('userA');
      const db = userA.firestore();
      const batch = writeBatch(db);
      batch.set(dayRef(db), firstSave(), { merge: true });
      batch.set(settingsRef(db), { trackingStartDate: 'yesterday' }, { merge: true });

      await assertFails(batch.commit());

      expect(await exists((d) => dayRef(d))).toBe(false);
      expect(await exists((d) => settingsRef(d))).toBe(false);
    });

    it.each(['office', 'leave'])(
      'allows a first %s save that deletes the time fields on a document that does not exist yet',
      async (type) => {
        const userA = testEnv.authenticatedContext('userA');
        await assertSucceeds(
          setDoc(
            dayRef(userA.firestore()),
            {
              date: DAY, incomeYear: '2026-27', type,
              startTime: deleteField(), finishTime: deleteField(), minutes: deleteField(),
              addedLater: false, countedInClaim: false, finishConfirmed: false,
              finishConfirmedAt: deleteField(), firstRecordedAt: at, recordedAt: at,
              syncedAt: serverTimestamp(),
              revisions: arrayUnion(withoutTimes(revision({ type, countedInClaim: false, finishConfirmed: false }))),
            },
            { merge: true },
          ),
        );
        expect(await exists((d) => dayRef(d))).toBe(true);
      },
    );
  });

  describe('workDays revisions must be a list', () => {
    it.each([['a string', 'x'], ['a map', { at: 1 }]])('denies a first save with revisions as %s', async (_label, value) => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ revisions: value })));
    });

    it('denies an update that replaces the revisions with a string', async () => {
      await seedDay(validDay({ revisions: [] }));
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(updateDoc(dayRef(userA.firestore()), { revisions: 'x', syncedAt: serverTimestamp() }));
    });
  });

  describe('workDays field validation', () => {
    it('denies type "remote"', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ type: 'remote' })));
    });

    it.each(['home', 'office', 'leave'])('allows type "%s"', async (type) => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(
        setDoc(dayRef(userA.firestore()), dayWithoutTimes(type)),
      );
    });

    it('allows type null (a cleared day)', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(
        setDoc(dayRef(userA.firestore()), dayWithoutTimes(null)),
      );
    });

    it('denies minutes of 0', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ minutes: 0 })));
    });

    it('denies minutes of 1441', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ minutes: 1441 })));
    });

    it('denies fractional minutes', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ minutes: 480.5 })));
    });

    it.each([1, 1440])('allows minutes of %i', async (minutes) => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(dayRef(userA.firestore()), validDay({ minutes })));
    });

    it('denies a non-boolean addedLater', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ addedLater: 'no' })));
    });

    it('denies a non-boolean countedInClaim', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ countedInClaim: 1 })));
    });

    it('denies a non-boolean finishConfirmed', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ finishConfirmed: 'yes' })));
    });

    it('denies an update that sets an invalid type even when it appends one revision', async () => {
      await seedDay();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(
        updateDoc(dayRef(userA.firestore()), {
          type: 'remote', revisions: arrayUnion(revision({ kind: 'confirm' })),
        }),
      );
    });

    it('denies a date field that differs from the document id', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(dayRef(userA.firestore()), validDay({ date: '2026-10-13' })));
    });

    it('denies a document id that is not a date', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(
        setDoc(dayRef(userA.firestore(), 'userA', 'not-a-date'), validDay({ date: 'not-a-date' })),
      );
    });
  });

  describe('workSettings', () => {
    const validSettings = (overrides: Record<string, unknown> = {}) => ({
      workWeekdays: [1, 2, 3, 4, 5], defaultMinutes: 480, ratesCentsPerHour: { '2026-27': 70 },
      trackingStartDate: null, ...overrides,
    });

    it('allows the owner to write workSettings/main', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(settingsRef(userA.firestore()), validSettings(), { merge: true }));
    });

    it('allows the owner to merge a partial update into existing settings', async () => {
      await seedSettings();
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(settingsRef(userA.firestore()), { defaultMinutes: 450 }, { merge: true }));
    });

    it('allows the owner to read workSettings/main', async () => {
      await seedSettings();
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(getDoc(settingsRef(userA.firestore())));
    });

    it('denies another signed-in user reading the settings', async () => {
      await seedSettings();
      const userB = testEnv.authenticatedContext('userB');
      await assertFails(getDoc(settingsRef(userB.firestore(), 'userA')));
    });

    it('denies another signed-in user writing the settings', async () => {
      const userB = testEnv.authenticatedContext('userB');
      await assertFails(setDoc(settingsRef(userB.firestore(), 'userA'), validSettings(), { merge: true }));
    });

    it('denies an unauthenticated client reading or writing the settings', async () => {
      await seedSettings();
      const unauth = testEnv.unauthenticatedContext();
      await assertFails(getDoc(settingsRef(unauth.firestore(), 'userA')));
      await assertFails(setDoc(settingsRef(unauth.firestore(), 'userA'), validSettings(), { merge: true }));
    });

    it('denies a workWeekdays entry of 8', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore()), validSettings({ workWeekdays: [1, 2, 8] }), { merge: true }));
    });

    it('denies a workWeekdays entry of 0', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore()), validSettings({ workWeekdays: [0, 1] }), { merge: true }));
    });

    it('denies defaultMinutes of 0 and 1441', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore()), validSettings({ defaultMinutes: 0 }), { merge: true }));
      await assertFails(setDoc(settingsRef(userA.firestore()), validSettings({ defaultMinutes: 1441 }), { merge: true }));
    });

    it('denies a document id other than main', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore(), 'userA', 'other'), validSettings(), { merge: true }));
    });

    it('denies deleting the settings', async () => {
      await seedSettings();
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(deleteDoc(settingsRef(userA.firestore())));
    });

    it('allows trackingStartDate null', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(settingsRef(userA.firestore()), validSettings({ trackingStartDate: null }), { merge: true }));
    });

    it('allows trackingStartDate as a YYYY-MM-DD string', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(settingsRef(userA.firestore()), validSettings({ trackingStartDate: '2026-10-12' }), { merge: true }));
    });

    it('allows the start-date-only merge the first day save sends', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(settingsRef(userA.firestore()), { trackingStartDate: '2026-10-12' }, { merge: true }));
    });

    it('denies trackingStartDate "yesterday"', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore()), validSettings({ trackingStartDate: 'yesterday' }), { merge: true }));
    });

    it('denies trackingStartDate with a time part', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore()), validSettings({ trackingStartDate: '2026-10-12T00:00' }), { merge: true }));
    });

    it('denies ratesCentsPerHour that is not a map', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore()), { ratesCentsPerHour: 5 }, { merge: true }));
      await assertFails(setDoc(settingsRef(userA.firestore()), { ratesCentsPerHour: [70] }, { merge: true }));
    });

    it.each([[{}], [{ '2026-27': 70 }]])('allows ratesCentsPerHour of %j', async (rates) => {
      const userA = testEnv.authenticatedContext('userA');
      await assertSucceeds(setDoc(settingsRef(userA.firestore()), { ratesCentsPerHour: rates }, { merge: true }));
    });

    it('denies a numeric trackingStartDate', async () => {
      const userA = testEnv.authenticatedContext('userA');
      await assertFails(setDoc(settingsRef(userA.firestore()), validSettings({ trackingStartDate: 20261012 }), { merge: true }));
    });
  });
});

describe('/groups trips (kind: trip)', () => {
  let testEnv: RulesTestEnvironment;

  const owner = { userA: { role: 'owner', displayName: 'Alice', email: 'alice@test.com', joinedAt: new Date() } };
  /** A copy of `obj` without the given keys. */
  function without(obj: Record<string, unknown>, ...keys: string[]) {
    return Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));
  }

  const baseTrip = {
    id: '',
    name: 'Japan',
    currency: 'AUD',
    ownerUid: 'userA',
    members: owner,
    memberUids: ['userA'],
    createdAt: new Date(),
    kind: 'trip',
    trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
  };

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'japan'), {
        ...baseTrip,
        members: { ...owner, userB: { role: 'member', displayName: 'Bob', email: 'userb@test.com', joinedAt: new Date() } },
        memberUids: ['userA', 'userB'],
      });
      await setDoc(doc(db, 'groups', 'home'), { ...without(baseTrip, 'kind', 'trip'), name: 'Home' });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const as = (uid: string) => testEnv.authenticatedContext(uid).firestore();

  describe('create', () => {
    it('allows creating a trip with valid dates', async () => {
      await assertSucceeds(setDoc(doc(as('userA'), 'groups', 'new'), baseTrip));
    });

    it('allows a one-day trip', async () => {
      await assertSucceeds(setDoc(doc(as('userA'), 'groups', 'new'), {
        ...baseTrip, trip: { startDate: '2027-05-10', endDate: '2027-05-10' },
      }));
    });

    it('still allows a household with neither kind nor trip', async () => {
      await assertSucceeds(setDoc(doc(as('userA'), 'groups', 'new'), without(baseTrip, 'kind', 'trip')));
    });

    it('denies any kind other than trip', async () => {
      await assertFails(setDoc(doc(as('userA'), 'groups', 'new'), { ...baseTrip, kind: 'household' }));
    });

    it('denies a trip without dates, and dates without kind trip', async () => {
      await assertFails(setDoc(doc(as('userA'), 'groups', 'new'), without(baseTrip, 'trip')));
      await assertFails(setDoc(doc(as('userA'), 'groups', 'new'), without(baseTrip, 'kind')));
    });

    it('denies an end before the start, a malformed date, or extra keys in trip', async () => {
      await assertFails(setDoc(doc(as('userA'), 'groups', 'new'), {
        ...baseTrip, trip: { startDate: '2027-05-10', endDate: '2027-05-09' },
      }));
      await assertFails(setDoc(doc(as('userA'), 'groups', 'new'), {
        ...baseTrip, trip: { startDate: '10/05/2027', endDate: '2027-05-20' },
      }));
      await assertFails(setDoc(doc(as('userA'), 'groups', 'new'), {
        ...baseTrip, trip: { startDate: '2027-05-10', endDate: '2027-05-20', closedAt: 'x' },
      }));
    });
  });

  describe('update', () => {
    it('lets the owner change the dates', async () => {
      await assertSucceeds(updateDoc(doc(as('userA'), 'groups', 'japan'), {
        trip: { startDate: '2027-05-11', endDate: '2027-05-21' },
      }));
    });

    it('denies the owner invalid dates', async () => {
      await assertFails(updateDoc(doc(as('userA'), 'groups', 'japan'), {
        trip: { startDate: '2027-05-11', endDate: '2027-05-01' },
      }));
    });

    it('denies a member who is not the owner changing the dates', async () => {
      await assertFails(updateDoc(doc(as('userB'), 'groups', 'japan'), {
        trip: { startDate: '2027-05-11', endDate: '2027-05-21' },
      }));
    });

    it('still lets a member rename the trip', async () => {
      await assertSucceeds(updateDoc(doc(as('userB'), 'groups', 'japan'), { name: 'Japan & Korea' }));
    });

    it('never lets anyone change kind: not turning a trip into a household or back', async () => {
      await assertFails(updateDoc(doc(as('userA'), 'groups', 'japan'), { kind: deleteField(), trip: deleteField() }));
      await assertFails(updateDoc(doc(as('userA'), 'groups', 'home'), {
        kind: 'trip', trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
      }));
    });

    it('lets only the owner change a trip’s home currency, though any member may change a household’s', async () => {
      await assertSucceeds(updateDoc(doc(as('userA'), 'groups', 'japan'), { currency: 'USD' }));
      await assertFails(updateDoc(doc(as('userB'), 'groups', 'japan'), { currency: 'EUR' }));
      await assertSucceeds(updateDoc(doc(as('userA'), 'groups', 'home'), { currency: 'USD' }));
    });

    it('denies a malformed home currency, or changing a closed trip’s', async () => {
      await assertFails(updateDoc(doc(as('userA'), 'groups', 'japan'), { currency: 'usd' }));
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'groups', 'japan'), { tripClosedAt: new Date() });
      });
      await assertFails(updateDoc(doc(as('userA'), 'groups', 'japan'), { currency: 'USD' }));
    });
  });

  describe('delete', () => {
    it('lets only the owner delete a trip', async () => {
      await assertFails(deleteDoc(doc(as('userB'), 'groups', 'japan')));
      await assertSucceeds(deleteDoc(doc(as('userA'), 'groups', 'japan')));
    });

    it('lets the owner clear out an open trip’s expenses, cash and settle-up before deleting it', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'groups', 'japan', 'expenses', 'e1'), { groupId: 'japan', total: 100 });
        await setDoc(doc(db, 'groups', 'japan', 'expenses', 'e1', 'items', 'i1'), { groupId: 'japan', amount: 100 });
        await setDoc(doc(db, 'groups', 'japan', 'wallets', 'userA_JPY'), { kind: 'personal', ownerUid: 'userA', currency: 'JPY' });
        await setDoc(doc(db, 'groups', 'japan', 'topUps', 't1'), { walletId: 'userA_JPY' });
        await setDoc(doc(db, 'groups', 'japan', 'handovers', 'h1'), { fromUid: 'userA', toUid: 'userB' });
        await setDoc(doc(db, 'groups', 'japan', 'settlements', 's1'), { amount: 5 });
        await setDoc(doc(db, 'groups', 'japan', 'categories', 'c1'), { name: 'Food' });
        await setDoc(doc(db, 'groups', 'japan', 'suggestions', 'index'), {});
      });
      const db = as('userA');
      const batch = writeBatch(db);
      for (const path of [
        ['expenses', 'e1', 'items', 'i1'], ['expenses', 'e1'], ['wallets', 'userA_JPY'], ['topUps', 't1'],
        ['handovers', 'h1'], ['settlements', 's1'], ['categories', 'c1'], ['suggestions', 'index'],
      ]) batch.delete(doc(db, 'groups', 'japan', ...path));
      await assertSucceeds(batch.commit());
      await assertSucceeds(deleteDoc(doc(db, 'groups', 'japan')));
    });

    it('denies adding trip dates to a household', async () => {
      await assertFails(updateDoc(doc(as('userA'), 'groups', 'home'), {
        trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
      }));
    });
  });

  it('lets a member send an invite marked as a trip invite', async () => {
    await assertSucceeds(setDoc(doc(as('userA'), 'groups', 'japan', 'invites', 'userc@test.com'), {
      email: 'userc@test.com', invitedByUid: 'userA', invitedByName: 'Alice', groupName: 'Japan',
      groupKind: 'trip', status: 'pending', createdAt: new Date(),
    }));
  });
});

describe('/groups trip expenses (currency, paidWith, sharedWith)', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan'), {
        ownerUid: 'userA', name: 'Japan', currency: 'AUD',
        members: { userA: { role: 'owner', displayName: 'Alice', email: 'usera@test.com' } },
        memberUids: ['userA'], createdAt: new Date(),
        kind: 'trip', trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const db = () => testEnv.authenticatedContext('userA').firestore();
  const expense = (extra: Record<string, unknown> = {}) => ({
    groupId: 'japan', date: new Date(), month: '2027-05', shopName: 'Ichiran', payerUid: 'userA',
    total: 4500, itemCount: 1, createdByUid: 'userA', createdAt: new Date(), updatedAt: new Date(),
    currency: 'JPY', paidWith: { kind: 'card', rate: 99, rateStatus: 'estimated' },
    ...extra,
  });
  const item = (extra: Record<string, unknown> = {}) => ({
    groupId: 'japan', expenseId: 'e1', month: '2027-05', name: 'Ramen', categoryId: 'food', category: 'Food',
    amount: 4500, shared: true, payerUid: 'userA', sharedWith: ['userA'],
    ...extra,
  });

  async function save(exp: Record<string, unknown>, it: Record<string, unknown> = item()) {
    const fs = db();
    const batch = writeBatch(fs);
    batch.set(doc(fs, 'groups', 'japan', 'expenses', 'e1'), exp);
    batch.set(doc(fs, 'groups', 'japan', 'expenses', 'e1', 'items', 'i1'), it);
    return batch.commit();
  }

  it('allows a card payment in a foreign currency with an estimated rate, and its sharers', async () => {
    await assertSucceeds(save(expense()));
  });

  it('allows recording what the card was actually charged', async () => {
    await assertSucceeds(save(expense({ paidWith: { kind: 'card', rate: 96.7, rateStatus: 'actual', homeTotal: 15510 } })));
  });

  it('allows a cash payment from the payer’s own wallet, and no one else’s or a missing one', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan', 'wallets', 'userA_JPY'), { kind: 'personal', ownerUid: 'userA', currency: 'JPY' });
      await setDoc(doc(ctx.firestore(), 'groups', 'japan', 'wallets', 'sam_JPY'), { kind: 'personal', ownerUid: 'sam', currency: 'JPY' });
    });
    await assertSucceeds(save(expense({ paidWith: { kind: 'wallet', walletId: 'userA_JPY' } })));
    await assertFails(save(expense({ paidWith: { kind: 'wallet', walletId: 'sam_JPY' } })));
    await assertFails(save(expense({ paidWith: { kind: 'wallet', walletId: 'nope_JPY' } })));
  });

  it('denies a malformed currency', async () => {
    await assertFails(save(expense({ currency: 'yen' })));
    await assertFails(save(expense({ currency: 5 })));
  });

  it('denies a card payment without a positive rate, with a bad status, or with extra keys', async () => {
    await assertFails(save(expense({ paidWith: { kind: 'card', rate: 0, rateStatus: 'estimated' } })));
    await assertFails(save(expense({ paidWith: { kind: 'card', rateStatus: 'estimated' } })));
    await assertFails(save(expense({ paidWith: { kind: 'card', rate: 99, rateStatus: 'guessed' } })));
    await assertFails(save(expense({ paidWith: { kind: 'card', rate: 99, rateStatus: 'actual', homeTotal: -1 } })));
    await assertFails(save(expense({ paidWith: { kind: 'card', rate: 99, rateStatus: 'estimated', note: 'x' } })));
  });

  it('denies any other way of paying', async () => {
    await assertFails(save(expense({ paidWith: { kind: 'cheque' } })));
    await assertFails(save(expense({ paidWith: { kind: 'wallet' } })));
  });

  it('denies an empty or oversized list of sharers', async () => {
    await assertFails(save(expense(), item({ sharedWith: [] })));
    await assertFails(save(expense(), item({ sharedWith: Array.from({ length: 21 }, (_, i) => `u${i}`) })));
    await assertFails(save(expense(), item({ sharedWith: 'userA' })));
  });
});

describe('/groups cash wallets and top-ups', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan'), {
        ownerUid: 'userA', name: 'Japan', currency: 'AUD',
        members: {
          userA: { role: 'owner', displayName: 'Alice', email: 'usera@test.com' },
          manual_sam: { role: 'member', displayName: 'Sam', email: '', manual: true },
        },
        memberUids: ['userA', 'manual_sam'], createdAt: new Date(),
        kind: 'trip', trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const fs = (uid = 'userA') => testEnv.authenticatedContext(uid).firestore();
  const wallet = (extra: Record<string, unknown> = {}) => ({
    id: 'userA_JPY', kind: 'personal', ownerUid: 'userA', currency: 'JPY', createdByUid: 'userA', createdAt: new Date(), ...extra,
  });
  const topUp = (extra: Record<string, unknown> = {}) => ({
    id: 't1', walletId: 'userA_JPY', byUid: 'userA', date: '2027-05-09', foreignAmount: 50000, homeAmount: 50000, createdAt: new Date(), ...extra,
  });

  async function addCash(w: Record<string, unknown>, t: Record<string, unknown>, walletId = 'userA_JPY') {
    const db = fs();
    const batch = writeBatch(db);
    batch.set(doc(db, 'groups', 'japan', 'wallets', walletId), w);
    batch.set(doc(db, 'groups', 'japan', 'topUps', 't1'), t);
    return batch.commit();
  }

  it('lets a member create their wallet and add cash to it in one go', async () => {
    await assertSucceeds(addCash(wallet(), topUp()));
  });

  it('lets a member keep a wallet for someone without an account', async () => {
    await assertSucceeds(addCash(wallet({ id: 'manual_sam_JPY', ownerUid: 'manual_sam' }), topUp({ walletId: 'manual_sam_JPY' }), 'manual_sam_JPY'));
  });

  it('allows only one wallet per person per currency: the id must be owner_currency', async () => {
    await assertFails(addCash(wallet(), topUp({ walletId: 'other' }), 'other'));
  });

  it('denies a wallet for someone not on the trip, or with a malformed currency', async () => {
    await assertFails(addCash(wallet({ id: 'stranger_JPY', ownerUid: 'stranger' }), topUp({ walletId: 'stranger_JPY' }), 'stranger_JPY'));
    await assertFails(addCash(wallet({ id: 'userA_yen', currency: 'yen' }), topUp({ walletId: 'userA_yen' }), 'userA_yen'));
  });

  it('denies cash added to a wallet that does not exist', async () => {
    await assertFails(setDoc(doc(fs(), 'groups', 'japan', 'topUps', 't1'), topUp()));
  });

  it('denies top-ups with no cash, a negative cost, a bad date, another author or extra fields', async () => {
    await assertFails(addCash(wallet(), topUp({ foreignAmount: 0 })));
    await assertFails(addCash(wallet(), topUp({ foreignAmount: 1.5 })));
    await assertFails(addCash(wallet(), topUp({ homeAmount: -1 })));
    await assertFails(addCash(wallet(), topUp({ date: '9 May' })));
    await assertFails(addCash(wallet(), topUp({ byUid: 'someoneElse' })));
    await assertFails(addCash(wallet(), topUp({ note: 'x' })));
  });

  it('never lets a wallet change owner or currency', async () => {
    await assertSucceeds(addCash(wallet(), topUp()));
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan', 'wallets', 'userA_JPY'), { ownerUid: 'manual_sam' }));
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan', 'wallets', 'userA_JPY'), { currency: 'KRW' }));
  });

  it('keeps wallets and top-ups to members of the trip', async () => {
    await assertSucceeds(addCash(wallet(), topUp()));
    await assertFails(getDoc(doc(fs('userB'), 'groups', 'japan', 'wallets', 'userA_JPY')));
    await assertFails(getDoc(doc(fs('userB'), 'groups', 'japan', 'topUps', 't1')));
    await assertSucceeds(deleteDoc(doc(fs(), 'groups', 'japan', 'topUps', 't1')));
  });
});

describe('/groups the kitty', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan'), {
        ownerUid: 'userA', name: 'Japan', currency: 'AUD',
        members: {
          userA: { role: 'owner', displayName: 'Alice', email: 'usera@test.com' },
          manual_sam: { role: 'member', displayName: 'Sam', email: '', manual: true },
        },
        memberUids: ['userA', 'manual_sam'], createdAt: new Date(),
        kind: 'trip', trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const fs = () => testEnv.authenticatedContext('userA').firestore();
  const kitty = (extra: Record<string, unknown> = {}) => ({
    id: 'kitty_JPY', kind: 'kitty', currency: 'JPY', createdByUid: 'userA', createdAt: new Date(), ...extra,
  });
  const putIn = (extra: Record<string, unknown> = {}) => ({
    id: 't1', walletId: 'kitty_JPY', byUid: 'userA', fromUid: 'manual_sam', date: '2027-05-09',
    foreignAmount: 30000, homeAmount: 30000, createdAt: new Date(), ...extra,
  });

  async function start(w: Record<string, unknown>, t: Record<string, unknown>, walletId = 'kitty_JPY') {
    const db = fs();
    const batch = writeBatch(db);
    batch.set(doc(db, 'groups', 'japan', 'wallets', walletId), w);
    batch.set(doc(db, 'groups', 'japan', 'topUps', 't1'), t);
    return batch.commit();
  }

  it('lets a member start a kitty and record what anyone on the trip put in', async () => {
    await assertSucceeds(start(kitty(), putIn()));
  });

  it('keeps one kitty per currency, with no owner', async () => {
    await assertFails(start(kitty({ id: 'pot' }), putIn({ walletId: 'pot' }), 'pot'));
    await assertFails(start(kitty({ ownerUid: 'userA' }), putIn()));
  });

  it('requires who put money into the kitty, and that they are on the trip', async () => {
    const { fromUid: _f, ...noFrom } = putIn();
    void _f;
    await assertFails(start(kitty(), noFrom));
    await assertFails(start(kitty(), putIn({ fromUid: 'stranger' })));
  });

  it('keeps fromUid to the kitty: a personal wallet’s cash is its owner’s', async () => {
    await assertFails(start(
      { id: 'userA_JPY', kind: 'personal', ownerUid: 'userA', currency: 'JPY', createdByUid: 'userA', createdAt: new Date() },
      putIn({ walletId: 'userA_JPY', fromUid: 'manual_sam' }),
      'userA_JPY',
    ));
  });

  it('never turns a personal wallet into a kitty', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan', 'wallets', 'kitty_KRW'), { id: 'kitty_KRW', kind: 'kitty', currency: 'KRW' });
    });
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan', 'wallets', 'kitty_KRW'), { kind: 'personal', ownerUid: 'kitty' }));
  });

  it('requires whoever hands over the kitty’s cash to be on the trip', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan', 'wallets', 'kitty_JPY'), { id: 'kitty_JPY', kind: 'kitty', currency: 'JPY' });
    });
    const db = fs();
    await assertFails(setDoc(doc(db, 'groups', 'japan', 'expenses', 'e2'), {
      groupId: 'japan', date: new Date(), month: '2027-05', shopName: 'Dinner', payerUid: 'stranger',
      total: 500, itemCount: 0, createdByUid: 'userA', createdAt: new Date(), updatedAt: new Date(),
      currency: 'JPY', paidWith: { kind: 'wallet', walletId: 'kitty_JPY' },
    }));
  });

  it('lets a member choose who keeps what’s left in the kitty, or go back to handing it out', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan', 'wallets', 'kitty_JPY'), { id: 'kitty_JPY', kind: 'kitty', currency: 'JPY' });
      await setDoc(doc(ctx.firestore(), 'groups', 'japan', 'wallets', 'userA_JPY'), { id: 'userA_JPY', kind: 'personal', ownerUid: 'userA', currency: 'JPY' });
    });
    await assertSucceeds(updateDoc(doc(fs(), 'groups', 'japan', 'wallets', 'kitty_JPY'), { keptBy: 'manual_sam' }));
    await assertSucceeds(updateDoc(doc(fs(), 'groups', 'japan', 'wallets', 'kitty_JPY'), { keptBy: deleteField() }));
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan', 'wallets', 'kitty_JPY'), { keptBy: 'stranger' }));
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan', 'wallets', 'userA_JPY'), { keptBy: 'manual_sam' }));
  });

  it('lets anyone on the trip pay from the kitty', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'japan', 'wallets', 'kitty_JPY'), { id: 'kitty_JPY', kind: 'kitty', currency: 'JPY' });
    });
    const db = fs();
    const batch = writeBatch(db);
    batch.set(doc(db, 'groups', 'japan', 'expenses', 'e1'), {
      groupId: 'japan', date: new Date(), month: '2027-05', shopName: 'Dinner', payerUid: 'userA',
      total: 50000, itemCount: 1, createdByUid: 'userA', createdAt: new Date(), updatedAt: new Date(),
      currency: 'JPY', paidWith: { kind: 'wallet', walletId: 'kitty_JPY' },
    });
    batch.set(doc(db, 'groups', 'japan', 'expenses', 'e1', 'items', 'i1'), {
      groupId: 'japan', expenseId: 'e1', month: '2027-05', name: 'Dinner', categoryId: 'f', category: 'Food',
      amount: 50000, shared: true, payerUid: 'userA', sharedWith: ['userA', 'manual_sam'],
    });
    await assertSucceeds(batch.commit());
  });
});

describe('/groups cash hand-overs', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'japan'), {
        ownerUid: 'userA', name: 'Japan', currency: 'AUD',
        members: {
          userA: { role: 'owner', displayName: 'Alice', email: 'usera@test.com' },
          manual_sam: { role: 'member', displayName: 'Sam', email: '', manual: true },
        },
        memberUids: ['userA', 'manual_sam'], createdAt: new Date(),
        kind: 'trip', trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
      });
      await setDoc(doc(db, 'groups', 'japan', 'wallets', 'userA_JPY'), { id: 'userA_JPY', kind: 'personal', ownerUid: 'userA', currency: 'JPY' });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const fs = () => testEnv.authenticatedContext('userA').firestore();
  const handover = (extra: Record<string, unknown> = {}) => ({
    id: 'h1', fromUid: 'userA', toUid: 'manual_sam', currency: 'JPY', foreignAmount: 20000, date: '2027-05-20',
    byUid: 'userA', createdAt: new Date(), ...extra,
  });
  async function give(h: Record<string, unknown>) {
    const db = fs();
    const batch = writeBatch(db);
    batch.set(doc(db, 'groups', 'japan', 'wallets', 'manual_sam_JPY'), {
      id: 'manual_sam_JPY', kind: 'personal', ownerUid: 'manual_sam', currency: 'JPY', createdByUid: 'userA', createdAt: new Date(),
    });
    batch.set(doc(db, 'groups', 'japan', 'handovers', 'h1'), h);
    return batch.commit();
  }

  it('records cash handed from one member’s wallet to another’s', async () => {
    await assertSucceeds(give(handover()));
  });

  it('needs the giver to have cash in that currency, and two different members', async () => {
    await assertFails(give(handover({ currency: 'KRW' })));
    await assertFails(give(handover({ toUid: 'userA' })));
    await assertFails(give(handover({ toUid: 'stranger' })));
  });

  it('denies no cash, a bad date, another author or extra fields', async () => {
    await assertFails(give(handover({ foreignAmount: 0 })));
    await assertFails(give(handover({ date: 'today' })));
    await assertFails(give(handover({ byUid: 'manual_sam' })));
    await assertFails(give(handover({ note: 'x' })));
  });

  it('lets a member undo a hand-over', async () => {
    await assertSucceeds(give(handover()));
    await assertSucceeds(deleteDoc(doc(fs(), 'groups', 'japan', 'handovers', 'h1')));
  });
});

describe('/groups closing a trip', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initRulesEnv();
  });

  async function seed(closed: boolean) {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'groups', 'japan'), {
        ownerUid: 'userA', name: 'Japan', currency: 'AUD',
        members: {
          userA: { role: 'owner', displayName: 'Alice', email: 'usera@test.com' },
          userB: { role: 'member', displayName: 'Bob', email: 'userb@test.com' },
        },
        memberUids: ['userA', 'userB'], createdAt: new Date(),
        kind: 'trip', trip: { startDate: '2027-05-10', endDate: '2027-05-20' },
        ...(closed ? { tripClosedAt: new Date() } : {}),
      });
      await setDoc(doc(db, 'groups', 'japan', 'expenses', 'e1'), {
        groupId: 'japan', date: new Date(), month: '2027-05', shopName: 'Dinner', payerUid: 'userA',
        total: 500, itemCount: 0, createdByUid: 'userA', createdAt: new Date(), updatedAt: new Date(),
      });
      await setDoc(doc(db, 'groups', 'japan', 'wallets', 'userA_JPY'), { id: 'userA_JPY', kind: 'personal', ownerUid: 'userA', currency: 'JPY' });
      await setDoc(doc(db, 'groups', 'japan', 'topUps', 't1'), { id: 't1', walletId: 'userA_JPY', byUid: 'userA', date: '2027-05-09', foreignAmount: 100, homeAmount: 1 });
    });
  }

  afterAll(async () => {
    await testEnv.cleanup();
  });

  const fs = (uid = 'userA') => testEnv.authenticatedContext(uid).firestore();
  const expense = { groupId: 'japan', date: new Date(), month: '2027-05', shopName: 'Taxi', payerUid: 'userA',
    total: 900, itemCount: 0, createdByUid: 'userA', createdAt: new Date(), updatedAt: new Date() };

  it('lets the owner close and reopen a trip, and no one else', async () => {
    await seed(false);
    await assertFails(updateDoc(doc(fs('userB'), 'groups', 'japan'), { tripClosedAt: new Date() }));
    await assertSucceeds(updateDoc(doc(fs(), 'groups', 'japan'), { tripClosedAt: new Date() }));
    await assertFails(updateDoc(doc(fs('userB'), 'groups', 'japan'), { tripClosedAt: deleteField() }));
    await assertSucceeds(updateDoc(doc(fs(), 'groups', 'japan'), { tripClosedAt: deleteField() }));
  });

  it('freezes a closed trip’s name and dates, while members can still join or leave', async () => {
    await seed(true);
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan'), { name: 'Japan 2' }));
    await assertFails(updateDoc(doc(fs('userB'), 'groups', 'japan'), { name: 'Japan 2' }));
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan'), { trip: { startDate: '2027-05-10', endDate: '2027-05-25' } }));
    await assertSucceeds(updateDoc(doc(fs(), 'groups', 'japan'), { tripClosedAt: deleteField(), name: 'Japan 2' }));
  });

  it('keeps an open trip open to changes', async () => {
    await seed(false);
    await assertSucceeds(setDoc(doc(fs(), 'groups', 'japan', 'expenses', 'e2'), expense));
  });

  it('freezes a closed trip’s expenses, cash and hand-overs', async () => {
    await seed(true);
    await assertFails(setDoc(doc(fs(), 'groups', 'japan', 'expenses', 'e2'), expense));
    await assertFails(updateDoc(doc(fs(), 'groups', 'japan', 'expenses', 'e1'), { shopName: 'Lunch' }));
    await assertFails(deleteDoc(doc(fs(), 'groups', 'japan', 'expenses', 'e1')));
    await assertFails(deleteDoc(doc(fs(), 'groups', 'japan', 'topUps', 't1')));
    await assertFails(setDoc(doc(fs(), 'groups', 'japan', 'topUps', 't2'), {
      id: 't2', walletId: 'userA_JPY', byUid: 'userA', date: '2027-05-09', foreignAmount: 100, homeAmount: 1,
    }));
    await assertFails(deleteDoc(doc(fs(), 'groups', 'japan', 'wallets', 'userA_JPY')));
  });

  it('still lets people mark settle-up paid on a closed trip', async () => {
    await seed(true);
    await assertSucceeds(setDoc(doc(fs(), 'groups', 'japan', 'settlements', 'trip_userB_userA'), {
      id: 'trip_userB_userA', month: 'trip', fromUid: 'userB', toUid: 'userA', amount: 500, paid: true,
    }));
  });

  it('never lets a household be closed', async () => {
    await seed(false);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'groups', 'home'), {
        ownerUid: 'userA', name: 'Home', currency: 'AUD', members: { userA: { role: 'owner' } }, memberUids: ['userA'], createdAt: new Date(),
      });
    });
    await assertFails(updateDoc(doc(fs(), 'groups', 'home'), { tripClosedAt: new Date() }));
  });
});
