import { AxiosError, type AxiosAdapter } from 'axios';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shipmentDatabase } from '@test/support/shipment-database.js';
import { EchoShipAdapter } from '@modules/carriers/adapters/echoship/echoship.adapter.js';
import { EchoShipConfiguration } from '@modules/carriers/adapters/echoship/echoship.config.js';
import { CarrierAdapterRegistry } from '@modules/carriers/adapters/carrier-adapter.registry.js';
import { TypeOrmCarriersRepository } from '@modules/carriers/typeorm-carriers.repository.js';
import { TypeOrmShipmentsRepository } from '@modules/shipments/typeorm-shipments.repository.js';
import { TypeOrmTrackingRepository } from '@modules/tracking/typeorm-tracking.repository.js';
import { TrackingService } from '@modules/tracking/tracking.service.js';
import { TrackingExecutorService } from '@modules/tracking/tracking-executor.service.js';
import { ProjectLogger } from '@infrastructure/logging/logging.types.js';

class SilentLogger extends ProjectLogger {
  debug() {}

  info() {}

  warn() {}

  error() {}

  setLevel() {}

  child() {
    return this;
  }
}

describe('EchoShip outcomes persisted through the real executor', () => {
  let db: Awaited<ReturnType<typeof shipmentDatabase>>;

  beforeAll(async () => {
    db = await shipmentDatabase();
  });
  afterAll(async () => {
    await db?.close();
  });

  it('keeps status-only shipments scheduled, preserves dates, and records later tracking events', async () => {
    const carriers = new TypeOrmCarriersRepository(db.source);
    const carrier = (await carriers.list()).find(
      (row) => row.code === 'echoship',
    )!;
    const shipments = new TypeOrmShipmentsRepository(db.source);
    const reference = '80000001';
    const created = await shipments.createMany([
      {
        carrierExternalId: carrier.externalId,
        trackingReference: reference,
        notes: null,
      },
    ]);

    if (created.kind !== 'created') throw new Error('Fixture creation failed');

    const shipment = created.inserted[0]!;
    const tracking = new TrackingService(
      new TypeOrmTrackingRepository(db.source),
    );
    const stages = [
      { status: 'CheckedIn', eventStatus: null, pickupDate: null },
      {
        status: 'PickedUp',
        eventStatus: 'Shipment enroute',
        pickupDate: '2026-10-27T10:00:00',
      },
      { status: 'PickedUp', eventStatus: null, pickupDate: null },
      { status: 'PickedUp', eventStatus: 'Out for delivery', pickupDate: null },
    ];
    let stage = stages[0]!;
    const transport: AxiosAdapter = async (request) => {
      const data = request.url!.endsWith('signIn')
        ? {}
        : request.url!.includes('loadSummaries')
          ? { results: [{ id: reference }], totalRecordCount: 1 }
          : request.url!.endsWith('/tracking')
            ? stage.eventStatus
              ? [
                  {
                    id: reference,
                    typeName: stage.eventStatus,
                    notes: null,
                    createdDate: '2026-10-27T12:00:00',
                    modifiedDate: '2026-10-27T12:00:00',
                  },
                ]
              : []
            : {
                id: reference,
                status: stage.status,
                pickupDate: stage.pickupDate,
                deliveryByDate: stage.pickupDate ? '2026-10-30' : null,
              };

      return {
        config: request,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        data: { status: { code: 200 }, data },
      };
    };
    const adapter = new EchoShipAdapter(
      new EchoShipConfiguration({
        ECHOSHIP_URL: 'https://echoship.com',
        ECHOSHIP_USERNAME: 'fixture',
        ECHOSHIP_PASSWORD: 'PRIVATE',
      }),
      transport,
    );
    const executor = new TrackingExecutorService(
      tracking,
      new CarrierAdapterRegistry([adapter]),
      new SilentLogger(),
    );

    try {
      for (const [index, next] of stages.entries()) {
        stage = next;

        const run = await tracking.createRun({
          carrierExternalId: carrier.externalId,
          trigger: 'scheduled',
          shipmentExternalIds: [shipment.externalId],
          requestedById: null,
        });

        await executor.execute(
          run.externalId,
          carrier,
          new AbortController().signal,
        );

        const [stored] = await db.source.query(
          `SELECT s.monitoring_status, s.consecutive_failure_count,
            s.consecutive_not_found_count, s.next_check_at > s.last_attempted_at AS scheduled,
            snapshot.carrier_status, snapshot.picked_up_on::text AS picked_up_on,
            snapshot.estimated_delivery_on::text AS estimated_delivery_on,
            attempt.outcome, attempt.source_data, run.status AS run_status
          FROM shipments s
          JOIN shipment_tracking_snapshots snapshot ON snapshot.id=s.current_tracking_snapshot_id
          JOIN tracking_attempts attempt ON attempt.shipment_id=s.id
          JOIN tracking_runs run ON run.id=attempt.tracking_run_id
          WHERE s.external_id=$1 AND run.external_id=$2`,
          [shipment.externalId, run.externalId],
        );

        expect(stored).toMatchObject({
          monitoring_status: 'active',
          consecutive_failure_count: 0,
          consecutive_not_found_count: 0,
          scheduled: true,
          carrier_status: stage.eventStatus ?? stage.status,
          picked_up_on: index === 0 ? null : '2026-10-27',
          estimated_delivery_on: index === 0 ? null : '2026-10-30',
          outcome: 'found',
          run_status: 'succeeded',
          source_data: { load: { status: stage.status } },
        });
        expect(stored.source_data.trackingEvent).toEqual(
          stage.eventStatus
            ? expect.objectContaining({ typeName: stage.eventStatus })
            : null,
        );
      }
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it('preserves earlier success and old snapshot/counter when authentication fails after detail', async () => {
    const carriers = new TypeOrmCarriersRepository(db.source);
    const carrier = (await carriers.list()).find(
      (row) => row.code === 'echoship',
    )!;
    const shipments = new TypeOrmShipmentsRepository(db.source);
    const created = await shipments.createMany(
      ['69451086', '69372728', '69173190'].map((trackingReference) => ({
        carrierExternalId: carrier.externalId,
        trackingReference,
        notes: null,
      })),
    );

    if (created.kind !== 'created') throw new Error('Fixture creation failed');

    const tracking = new TrackingService(
      new TypeOrmTrackingRepository(db.source),
    );
    const second = created.inserted[1]!;
    const previous = await tracking.createRun({
      carrierExternalId: carrier.externalId,
      trigger: 'manual',
      shipmentExternalIds: [second.externalId],
      requestedById: null,
    });
    const started = await tracking.startRun(previous.externalId);

    await tracking.finalizeFound({
      runExternalId: previous.externalId,
      shipmentExternalId: second.externalId,
      expectedLockVersion: started.targets[0]!.expectedLockVersion,
      effectiveIntervalMinutes: 5,
      sourceData: null,
      snapshot: {
        carrierStatus: 'Previously known',
        carrierStatusDetail: null,
        pickedUpOn: '2026-10-01',
        estimatedDeliveryOn: null,
        deliveredOn: null,
      },
    });
    await tracking.finalizeRun(previous.externalId);
    await db.source.query(
      'UPDATE shipments SET consecutive_not_found_count = 2 WHERE external_id = $1',
      [second.externalId],
    );

    const calls: string[] = [];
    const transport: AxiosAdapter = async (request) => {
      calls.push(request.url!);

      if (request.url!.endsWith('/69372728/tracking'))
        throw new AxiosError('PRIVATE', undefined, request, undefined, {
          config: request,
          status: 401,
          statusText: 'PRIVATE',
          headers: {},
          data: {},
        });

      const reference = request.url!.includes('loadSummaries')
        ? request.params.searchQuery || '69451086'
        : request.url!.split('/').filter(Boolean)[3];
      const data = request.url!.endsWith('signIn')
        ? {}
        : request.url!.includes('loadSummaries')
          ? { results: [{ id: Number(reference) }], totalRecordCount: 1 }
          : request.url!.endsWith('/tracking')
            ? [
                {
                  id: Number(reference),
                  typeName: 'Shipment enroute',
                  notes: null,
                  createdDate: '2026-10-13T10:00:00',
                  modifiedDate: '2026-10-13T10:00:00',
                },
              ]
            : { id: reference, pickupDate: '2026-10-08T16:23:00' };

      return {
        config: request,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        data: { status: { code: 200 }, data },
      };
    };
    const adapter = new EchoShipAdapter(
      new EchoShipConfiguration({
        ECHOSHIP_URL: 'https://echoship.com',
        ECHOSHIP_USERNAME: 'fixture',
        ECHOSHIP_PASSWORD: 'PRIVATE',
      }),
      transport,
    );

    try {
      const executor = new TrackingExecutorService(
        tracking,
        new CarrierAdapterRegistry([adapter]),
        new SilentLogger(),
      );
      const run = await tracking.createRun({
        carrierExternalId: carrier.externalId,
        trigger: 'scheduled',
        shipmentExternalIds: created.inserted.map((row) => row.externalId),
        requestedById: null,
      });

      await executor.execute(
        run.externalId,
        carrier,
        new AbortController().signal,
      );

      const outcomes = await db.source.query(
        `SELECT attempt.outcome, attempt.reason_code, attempt.source_data FROM tracking_attempts attempt JOIN tracking_runs run ON run.id=attempt.tracking_run_id WHERE run.external_id=$1 ORDER BY attempt.id`,
        [run.externalId],
      );

      expect(outcomes.map((row: { outcome: string }) => row.outcome)).toEqual([
        'found',
        'failed',
        'failed',
      ]);
      expect(outcomes[1]).toMatchObject({
        reason_code: 'ECHOSHIP_AUTHENTICATION_FAILED',
        source_data: null,
      });

      const [preserved] = await db.source.query(
        `SELECT s.consecutive_not_found_count, snapshot.carrier_status, snapshot.picked_up_on::text AS picked_up_on FROM shipments s JOIN shipment_tracking_snapshots snapshot ON snapshot.id=s.current_tracking_snapshot_id WHERE s.external_id=$1`,
        [second.externalId],
      );

      expect(preserved).toEqual({
        consecutive_not_found_count: 2,
        carrier_status: 'Previously known',
        picked_up_on: '2026-10-01',
      });

      const [record] = await db.source.query(
        'SELECT status,fetch_mode FROM tracking_runs WHERE external_id=$1',
        [run.externalId],
      );

      expect(record).toEqual({
        status: 'partially_succeeded',
        fetch_mode: 'request',
      });
      expect(calls.some((url) => url.includes('69173190'))).toBe(false);

      const repeated = await tracking.createRun({
        carrierExternalId: carrier.externalId,
        trigger: 'manual',
        shipmentExternalIds: [created.inserted[0]!.externalId],
        requestedById: null,
      });

      await executor.execute(
        repeated.externalId,
        carrier,
        new AbortController().signal,
      );

      const [same] = await db.source.query(
        'SELECT snapshot_changed FROM tracking_attempts attempt JOIN tracking_runs run ON run.id=attempt.tracking_run_id WHERE run.external_id=$1',
        [repeated.externalId],
      );

      expect(same.snapshot_changed).toBe(false);
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it('records EchoSync API delivery and counts rejected credentials once per run', async () => {
    const carriers = new TypeOrmCarriersRepository(db.source);
    const echo = (await carriers.list()).find(
      (row) => row.code === 'echoship',
    )!;
    const carrier = (await carriers.update(echo.externalId, {
      fetchMode: 'api',
    }))!;
    const shipments = new TypeOrmShipmentsRepository(db.source);
    const created = await shipments.createMany(
      ['80000011', '80000012', '80000013'].map((trackingReference) => ({
        carrierExternalId: carrier.externalId,
        trackingReference,
        notes: null,
      })),
    );

    if (created.kind !== 'created') throw new Error('Fixture creation failed');

    const tracking = new TrackingService(
      new TypeOrmTrackingRepository(db.source),
    );
    const calls: string[] = [];
    const adapter = new EchoShipAdapter(
      new EchoShipConfiguration({
        ECHOSYNC_USERNAME: 'E12345',
        ECHOSYNC_API_KEY: 'PRIVATE',
      }),
      async (config) => {
        calls.push(config.url!);
        if (!config.url!.includes('80000011'))
          throw new AxiosError('PRIVATE', undefined, config, undefined, {
            config,
            status: 401,
            statusText: 'PRIVATE',
            headers: {},
            data: {},
          });

        return {
          config,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          data: config.url!.endsWith('/status')
            ? {
                ShipmentId: 80000011,
                ShipmentStatus: 'DELIVERED',
                PickUpDate: '12/09/2026 12:15',
                DeliveryDate: '12/16/2026 11:58',
              }
            : {
                ShipmentId: 80000011,
                Activities: [
                  ...[
                    'SHIPMENT DELIVERED',
                    'SHIPMENT DELIVERED',
                    'DELIVERED',
                  ].map((Type) => ({
                    Type,
                    TimeStamp: '2026-12-16T12:11:00.0000000',
                    Note:
                      Type === 'DELIVERED'
                        ? 'Signed at dock'
                        : 'Duplicate event',
                  })),
                  ...Array.from({ length: 39 }, () => ({
                    Type: 'MOVING',
                    TimeStamp: '2026-12-15T09:00:00.0000000',
                  })),
                ],
              },
        };
      },
    );
    const executor = new TrackingExecutorService(
      tracking,
      new CarrierAdapterRegistry([adapter]),
      new SilentLogger(),
    );

    try {
      for (const [index, targets] of [
        created.inserted,
        created.inserted.slice(1),
      ].entries()) {
        const run = await tracking.createRun({
          carrierExternalId: carrier.externalId,
          trigger: 'scheduled',
          shipmentExternalIds: targets.map((row) => row.externalId),
          requestedById: null,
        });

        await executor.execute(
          run.externalId,
          carrier,
          new AbortController().signal,
        );

        expect(await carriers.find(carrier.externalId)).toMatchObject({
          consecutiveSessionFailures: index + 1,
          isActive: index === 0,
        });
        const [stored] = await db.source.query(
          'SELECT fetch_mode,session_failure_recorded FROM tracking_runs WHERE external_id=$1',
          [run.externalId],
        );

        expect(stored).toEqual({
          fetch_mode: 'api',
          session_failure_recorded: true,
        });
      }

      expect(calls).toHaveLength(4);
      expect(calls.some((path) => path.includes('80000013'))).toBe(false);

      const saved = await shipments.find(created.inserted[0]!.externalId);

      expect(saved).toMatchObject({
        monitoringStatus: 'completed',
        monitoringReason: 'delivered',
        nextCheckAt: null,
        currentTracking: {
          carrierStatus: 'DELIVERED',
          carrierStatusDetail: 'Signed at dock',
          pickedUpOn: '2026-12-09',
          deliveredOn: '2026-12-16',
          estimatedDeliveryOn: null,
        },
        latestLookup: { outcome: 'found', reasonCode: null },
        latestRun: { fetchMode: 'api', status: 'partially_succeeded' },
      });
      expect(JSON.stringify(saved)).not.toMatch(
        /sourceData|Duplicate event|PRIVATE/,
      );

      await carriers.update(echo.externalId, { fetchMode: 'request' });
      await expect(db.source.undoLastMigration()).rejects.toMatchObject({
        code: '23514',
      });
    } finally {
      await adapter.onModuleDestroy();
    }
  });
});
