import { createServer, type Server } from 'node:http';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EchoShipAdapter } from '@modules/carriers/adapters/echoship/echoship.adapter.js';
import { EchoShipConfiguration } from '@modules/carriers/adapters/echoship/echoship.config.js';

describe('EchoSync over native HTTP fixtures', () => {
  const signal = new AbortController().signal;
  const options = {
    signal,
    rateLimitPerMinute: null,
    fetchMode: 'api' as const,
  };
  let server: Server;
  let adapter: EchoShipAdapter;
  let calls: Array<{ path: string; auth?: string; cookie?: string }>;
  let mode: number | 'html' | 'large' | 'malformed' | 'trickle';

  beforeEach(async () => {
    calls = [];
    mode = 200;
    server = createServer((req, res) => {
      calls.push({
        path: req.url!,
        auth: req.headers.authorization,
        cookie: req.headers.cookie,
      });
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('set-cookie', 'Portal=unused; Path=/');

      if (mode === 'trickle') {
        res.write(' ');
        const timer = setInterval(() => res.write(' '), 50);

        res.on('close', () => clearInterval(timer));
        return;
      }

      if (mode === 'html') {
        res.setHeader('content-type', 'text/html');
        res.end('<title>PRIVATE</title>');
      } else if (mode === 'large') {
        res.end(' '.repeat(4 * 1024 * 1024 + 1));
      } else if (mode === 'malformed') {
        res.end('PRIVATE');
      } else if (mode !== 200) {
        res.writeHead(mode, { location: '/private' });
        res.end('PRIVATE');
      } else {
        res.end(
          JSON.stringify(
            req.url!.endsWith('/status')
              ? { ShipmentId: 80000001, ShipmentStatus: 'PICKED UP' }
              : { ShipmentId: 80000001, Activities: [] },
          ),
        );
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );

    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing fixture address');

    const transport = axios.getAdapter('http');
    adapter = new EchoShipAdapter(
      new EchoShipConfiguration({
        ECHOSYNC_USERNAME: 'E12345',
        ECHOSYNC_API_KEY: 'PRIVATE',
      }),
      (config) =>
        transport({ ...config, baseURL: `http://127.0.0.1:${address.port}` }),
    );
  });

  afterEach(async () => {
    await adapter.onModuleDestroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('sends Basic on each endpoint without cookies or login', async () => {
    const session = await adapter.openSession(options);

    expect(await session.read('80000001', signal)).toMatchObject({
      outcome: 'found',
    });
    expect(calls).toEqual(
      ['status', 'tracking'].map((endpoint) => ({
        path: `/v2/shipments/80000001/${endpoint}`,
        auth: `Basic ${Buffer.from('E12345:PRIVATE').toString('base64')}`,
        cookie: undefined,
      })),
    );
  });

  it.each([401, 403])(
    'stops the run on HTTP %i and recovers only next run',
    async (code) => {
      const session = await adapter.openSession(options);
      mode = code;

      for (const id of ['80000001', '80000002'])
        expect(await session.read(id, signal)).toMatchObject({
          outcome: 'failed',
          reasonCode: 'ECHOSHIP_AUTHENTICATION_FAILED',
          sourceData: null,
        });

      expect(calls).toHaveLength(1);
      await session.close();
      mode = 200;
      const next = await adapter.openSession(options);

      expect(await next.read('80000001', signal)).toMatchObject({
        outcome: 'found',
      });
    },
  );

  it.each([302, 400, 404, 429, 500, 'html', 'large', 'malformed'] as const)(
    'fails safely for %s without retrying or marking absent',
    async (failure) => {
      mode = failure;
      const session = await adapter.openSession(options);
      const result = await session.read('80000001', signal);

      expect(result).toMatchObject({ outcome: 'failed', sourceData: null });
      expect(JSON.stringify(result)).not.toContain('PRIVATE');
      expect(calls).toHaveLength(1);
    },
  );

  it('enforces an absolute deadline during a streaming response', async () => {
    mode = 'trickle';
    const session = await adapter.openSession(options);
    const started = Date.now();

    expect(await session.read('80000001', signal)).toMatchObject({
      outcome: 'failed',
      reasonCode: 'ECHOSHIP_TIMEOUT',
    });
    expect(Date.now() - started).toBeLessThan(35000);
    expect(calls).toHaveLength(1);
  }, 40000);
});
