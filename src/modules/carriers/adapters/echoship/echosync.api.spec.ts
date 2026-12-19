import { describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { CarrierAdapterRegistry } from '../carrier-adapter.registry.js';
import { EchoShipAdapter } from './echoship.adapter.js';
import { EchoShipConfiguration } from './echoship.config.js';

const credentials = {
  ECHOSYNC_USERNAME: 'E12345',
  ECHOSYNC_API_KEY: 'PRIVATE',
};
const signal = new AbortController().signal;
const options = { signal, rateLimitPerMinute: null, fetchMode: 'api' as const };
const reference = '80000001';
const status = { ShipmentId: 80000001, ShipmentStatus: 'PICKED UP' };
const tracking = { ShipmentId: 80000001, Activities: [] };

function fixture(detail: unknown = status, history: unknown = tracking) {
  const requests: InternalAxiosRequestConfig[] = [];
  const transport: AxiosAdapter = async (config) => {
    requests.push(config);
    const data = config.url!.endsWith('/status') ? detail : history;

    return {
      config,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      data,
    };
  };
  const browser = vi.fn();
  const adapter = new EchoShipAdapter(
    new EchoShipConfiguration(credentials),
    transport,
    browser,
  );

  return { adapter, requests, browser };
}

describe('EchoShip API mode using EchoSync', () => {
  it('authenticates only on reads and maps actual delivery and the latest activity', async () => {
    const { adapter, requests, browser } = fixture(
      {
        ...status,
        ShipmentStatus: 'DELIVERED',
        PickUpDate: '12/09/2026 12:15',
        EstimatedDeliveryDate: '12/16/2026',
        DeliveryDate: '12/16/2026 11:58',
        BolNumber: 'PRIVATE',
      },
      {
        ...tracking,
        Activities: [
          {
            Type: 'SHIPMENT DELIVERED',
            Note: ' Left  at dock ',
            TimeStamp: '2026-12-16T12:11:00.0000000',
            City: 'PRIVATE',
          },
          {
            Type: 'MOVING',
            Note: 'PRIVATE',
            TimeStamp: '2026-12-15T10:10:00.0000000',
          },
        ],
      },
    );

    try {
      new CarrierAdapterRegistry([adapter]).validate('echoship', 'api');
      const session = await adapter.openSession(options);
      expect(session.healthVerifiedAtOpen).toBe(false);
      expect(requests).toHaveLength(0);

      const result = await session.read(reference, signal);

      expect(result).toMatchObject({
        outcome: 'found',
        snapshot: {
          carrierStatus: 'DELIVERED',
          carrierStatusDetail: 'Left at dock',
          pickedUpOn: '2026-12-09',
          estimatedDeliveryOn: null,
          deliveredOn: '2026-12-16',
        },
        sourceData: {
          load: { id: reference, status: 'DELIVERED' },
          trackingEvent: { typeName: 'SHIPMENT DELIVERED' },
        },
      });
      expect(JSON.stringify(result)).not.toContain('PRIVATE');
      expect(requests.map((r) => r.url)).toEqual([
        '/v2/shipments/80000001/status',
        '/v2/shipments/80000001/tracking',
      ]);
      for (const request of requests) {
        expect(request).toMatchObject({
          method: 'get',
          baseURL: 'https://restapi.echo.com',
          auth: { username: 'E12345', password: 'PRIVATE' },
        });
      }
      expect(browser).not.toHaveBeenCalled();
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it('distinguishes EchoSync timestamps within the same millisecond', async () => {
    const { adapter } = fixture(status, {
      ...tracking,
      Activities: [
        { Type: 'MOVING', TimeStamp: '2026-12-10T12:11:00.0010001Z' },
        {
          Type: 'OUT FOR DELIVERY',
          Note: 'Driver dispatched',
          TimeStamp: '2026-12-10T07:11:00.0010002-05:00',
        },
      ],
    });

    try {
      const session = await adapter.openSession(options);

      expect(await session.read(reference, signal)).toMatchObject({
        outcome: 'found',
        snapshot: {
          carrierStatus: 'PICKED UP',
          carrierStatusDetail: 'Driver dispatched',
        },
      });
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it('uses shipment status and matching detail regardless of tied event order', async () => {
    const TimeStamp = '2026-12-16T12:11:00.0000000';
    const Activities = [
      { Type: 'SHIPMENT DELIVERED', Note: 'Other note', TimeStamp },
      { Type: 'SHIPMENT DELIVERED', Note: 'Other note', TimeStamp },
      { Type: 'Delivered', Note: 'Signed at dock', TimeStamp },
    ];
    const { adapter } = fixture(
      {
        ...status,
        ShipmentStatus: ' DELIVERED ',
        DeliveryDate: '12/16/2026 11:58',
      },
      { ...tracking, Activities },
    );

    try {
      const session = await adapter.openSession(options);
      const first = await session.read(reference, signal);

      expect(first).toMatchObject({
        outcome: 'found',
        snapshot: {
          carrierStatus: 'DELIVERED',
          carrierStatusDetail: 'Signed at dock',
          deliveredOn: '2026-12-16',
        },
        sourceData: {
          trackingEvent: { typeName: 'Delivered', notes: 'Signed at dock' },
        },
      });
      Activities.reverse();
      expect(await session.read(reference, signal)).toEqual(first);
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it('keeps a valid shipment status when tied activities have contradictory notes', async () => {
    const TimeStamp = '2026-12-16T12:11:00.0000000';
    const { adapter } = fixture(status, {
      ...tracking,
      Activities: [
        { Type: 'MOVING', Note: 'In transit', TimeStamp },
        { Type: 'DELIVERED', Note: 'Unloaded', TimeStamp },
      ],
    });

    try {
      const session = await adapter.openSession(options);

      expect(await session.read(reference, signal)).toMatchObject({
        outcome: 'found',
        snapshot: {
          carrierStatus: 'PICKED UP',
          carrierStatusDetail: null,
          deliveredOn: null,
        },
        sourceData: { trackingEvent: null },
      });
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it('requires credentials for only the selected mode at worker validation', async () => {
    const { adapter } = fixture();
    const portal = new EchoShipAdapter(
      new EchoShipConfiguration({
        ECHOSHIP_URL: 'https://echoship.com/login',
        ECHOSHIP_USERNAME: 'fixture',
        ECHOSHIP_PASSWORD: 'PRIVATE',
      }),
      vi.fn(),
    );

    try {
      const registry = new CarrierAdapterRegistry([portal]);

      expect(registry.validate('echoship', 'browser')).toBe(portal);
      expect(() => registry.validate('echoship', 'api')).toThrow(
        'configuration is invalid',
      );
      expect(() =>
        new CarrierAdapterRegistry([adapter]).validate('echoship', 'browser'),
      ).toThrow('configuration is invalid');
    } finally {
      await portal.onModuleDestroy();
      await adapter.onModuleDestroy();
    }
  });

  it('uses status for empty activity, actual pickup and the tracking ETA when the status ETA is absent', async () => {
    const { adapter } = fixture(
      {
        ...status,
        PickUpDate: '2026-10-08T23:00:00-07:00',
        DeliveryDate: '01/01/0001 00:00',
        EstimatedDeliveryDate: '0001-01-01',
      },
      {
        ...tracking,
        EstimatedDeliveryDate: '10/12/2026',
        RequestedDeliveryDate: '10/09/2026',
      },
    );

    try {
      const session = await adapter.openSession(options);

      expect(await session.read(reference, signal)).toMatchObject({
        outcome: 'found',
        snapshot: {
          carrierStatus: 'PICKED UP',
          carrierStatusDetail: null,
          pickedUpOn: '2026-10-08',
          estimatedDeliveryOn: '2026-10-12',
          deliveredOn: null,
        },
        sourceData: { trackingEvent: null },
      });
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it.each([
    [{ ...status, ShipmentId: 1 }, tracking, 1],
    [{ ...status, ShipmentStatus: '   ' }, tracking, 1],
    [{ ...status, ResponseStatus: { ErrorCode: 'PRIVATE' } }, tracking, 1],
    [{ ...status, PickUpDate: '02/30/2026 18:03' }, tracking, 1],
    [status, { ...tracking, ShipmentId: 1 }, 2],
    [status, { ...tracking, ResponseStatus: { ErrorCode: 'PRIVATE' } }, 2],
    [status, { ...tracking, Activities: null }, 2],
    [
      status,
      { ...tracking, Activities: [{ Type: 'MOVING', TimeStamp: 'bad' }] },
      2,
    ],
  ] as const)(
    'rejects incomplete or conflicting evidence without partial data (#%#)',
    async (detail, events, count) => {
      const { adapter, requests } = fixture(detail, events);

      try {
        const session = await adapter.openSession(options);
        const result = await session.read(reference, signal);

        expect(result).toMatchObject({ outcome: 'failed', sourceData: null });
        expect(JSON.stringify(result)).not.toContain('PRIVATE');
        expect(requests).toHaveLength(count);
      } finally {
        await adapter.onModuleDestroy();
      }
    },
  );

  it('rejects invalid references and cancelled or closed reads without I/O', async () => {
    const { adapter, requests } = fixture();

    try {
      const session = await adapter.openSession(options);

      await expect(
        session.read(reference, AbortSignal.abort()),
      ).rejects.toBeDefined();
      expect(await session.read('../123', signal)).toMatchObject({
        reasonCode: 'ECHOSHIP_INVALID_REFERENCE',
      });
      expect(await session.read('123', signal)).toMatchObject({
        reasonCode: 'ECHOSHIP_INVALID_REFERENCE',
      });
      await session.close();
      expect(await session.read(reference, signal)).toMatchObject({
        reasonCode: 'ECHOSHIP_SESSION_CLOSED',
      });
      expect(requests).toHaveLength(0);
    } finally {
      await adapter.onModuleDestroy();
    }
  });

  it('paces both reads across runs and cancels queued reads', async () => {
    const times: number[] = [];
    const adapter = new EchoShipAdapter(
      new EchoShipConfiguration(credentials),
      async (config) => {
        times.push(Date.now());
        return {
          config,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          data: config.url!.endsWith('status') ? status : tracking,
        };
      },
    );
    const paced = { ...options, rateLimitPerMinute: 600 };

    try {
      for (let run = 0; run < 2; run++) {
        const session = await adapter.openSession(paced);

        expect(await session.read(reference, signal)).toMatchObject({
          outcome: 'found',
        });
        await session.close();
      }

      const session = await adapter.openSession(paced);
      const controller = new AbortController();
      const reading = session.read(reference, controller.signal);

      controller.abort();
      await expect(reading).rejects.toBeDefined();
      expect(times).toHaveLength(4);

      for (let index = 1; index < times.length; index++)
        expect(times[index]! - times[index - 1]!).toBeGreaterThanOrEqual(90);
    } finally {
      await adapter.onModuleDestroy();
    }
  });
});
