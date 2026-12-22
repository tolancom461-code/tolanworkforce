import { expect, it, vi } from 'vitest';
import { router } from '../_core/trpc';
import { usersRouter } from '../routers/users';
import { restaurantsRouter } from '../routers/restaurants';

const db = vi.hoisted(() => ({
  getDb: vi.fn(), getUserOperationScope: vi.fn(async () => []),
  assignUserOperationScope: vi.fn(), logAudit: vi.fn(), getGroupCallSummary: vi.fn(),
}));
vi.mock('../db', () => db);
vi.mock('../notifications', () => ({ sendNotification: vi.fn() }));

const caller = (role: string) => router({ users: usersRouter, restaurants: restaurantsRouter }).createCaller({
  user: { id: 7, role, callSummaryFrom: '10:00', callSummaryTo: '04:40' },
} as never);
const input = { userId: 8, scopes: [{ costCenterId: 1, allGroups: true, groupIds: [] }] };

it.each([{ from: '08:00', to: '10:00' }, null])('saves or clears a period with the group scope and audit', async summaryPeriod => {
  const previous = { from: '10:00', to: '04:40' };
  const set = vi.fn(() => ({ where: vi.fn() }));
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ for: async () => [previous] }) }) }),
    update: () => ({ set }),
  };
  db.getDb.mockResolvedValue({ transaction: (run: (t: typeof tx) => Promise<void>) => run(tx) });
  await caller('super_admin').users.assignOperationScope({ ...input, summaryPeriod });
  expect(set).toHaveBeenCalledWith({ callSummaryFrom: summaryPeriod?.from ?? null, callSummaryTo: summaryPeriod?.to ?? null });
  expect(db.assignUserOperationScope).toHaveBeenCalledWith(8, input.scopes, tx);
  expect(db.logAudit).toHaveBeenLastCalledWith(expect.objectContaining({
    oldValues: { scopes: [], summaryPeriod: previous }, newValues: { scopes: input.scopes, summaryPeriod }, tx,
  }));
});

it.each(['24:00', '05:60', '10:00', ''])('rejects invalid or equal times %s', async to => {
  await expect(caller('super_admin').users.assignOperationScope({ ...input, summaryPeriod: { from: '10:00', to } }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

it('uses the authenticated period and rejects supervisor overrides', async () => {
  const api = caller('supervisor_tolan');
  const request = { costCenterId: 1, workDate: '2026-12-20' };
  await api.restaurants.groupCallSummary(request);
  expect(db.getGroupCallSummary).toHaveBeenCalledWith({
    ...request, actorUserId: 7, actorRole: 'supervisor_tolan', summaryPeriod: { from: '10:00', to: '04:40' },
  });
  const override = { ...request, summaryPeriod: null };
  await expect(api.restaurants.groupCallSummary(override)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(api.users.assignOperationScope({ ...input, userId: 7, summaryPeriod: null }))
    .rejects.toMatchObject({ code: 'FORBIDDEN' });
});
