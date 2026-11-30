import { SchedulerRegistry } from '@nestjs/schedule';
import { describe, expect, it, vi } from 'vitest';
import { createTestApp } from '../../test/helpers';
import { ReconciliationService } from './reconciliation.service';

describe('reconciliation schedule', () => {
  it('runs every RECONCILIATION_INTERVAL_MS and stops with the app', async () => {
    const t = await createTestApp({
      env: { RECONCILIATION_ENABLED: 'true', RECONCILIATION_INTERVAL_MS: '20' },
    });
    const reconcile = vi
      .spyOn(t.app.get(ReconciliationService), 'reconcile')
      .mockResolvedValue({ expired: 0, fixed: 0 });
    const registry = t.app.get(SchedulerRegistry);
    try {
      expect(registry.getIntervals()).toEqual(['reconciliation']);
      await vi.waitFor(() => expect(reconcile.mock.calls.length).toBeGreaterThanOrEqual(3), {
        timeout: 5000,
      });
    } finally {
      await t.close();
    }
    expect(registry.getIntervals()).toEqual([]);
  });
});
