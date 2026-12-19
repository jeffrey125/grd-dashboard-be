import axios, { type AxiosAdapter } from 'axios';
import type { EchoShipConfiguration } from './echoship.config.js';
import { EchoShipFailure } from './echoship.failure.js';
import { MAX_BODY_BYTES, TIMEOUT_MS } from './echoship.mapping.js';
import { echoSyncStatus, mapEchoSync } from './echosync.mapping.js';
import type { EchoShipLimiter } from './echoship.limiter.js';

export class EchoSyncApi {
  private readonly closed = new AbortController();
  private readonly http;

  constructor(
    auth: ReturnType<EchoShipConfiguration['readApi']>,
    transport: AxiosAdapter,
    private readonly limiter: EchoShipLimiter,
    private readonly rpm: number | null,
    private readonly runSignal: AbortSignal,
  ) {
    this.http = axios.create({
      baseURL: 'https://restapi.echo.com',
      auth,
      headers: { Accept: 'application/json' },
      timeout: TIMEOUT_MS,
      maxRedirects: 0,
      maxContentLength: MAX_BODY_BYTES,
      responseType: 'text',
      proxy: false,
      adapter: transport,
    });
  }

  private async request(path: string, signal: AbortSignal) {
    const combined = AbortSignal.any([
      signal,
      this.runSignal,
      this.closed.signal,
    ]);

    return this.limiter.run(this.rpm, combined, async () => {
      const deadline = AbortSignal.timeout(TIMEOUT_MS);

      try {
        const response = await this.http.get<unknown>(path, {
          signal: AbortSignal.any([combined, deadline]),
        });

        if (
          response.status !== 200 ||
          !/^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(
            String(response.headers['content-type'] ?? ''),
          )
        )
          throw new EchoShipFailure(
            'ECHOSHIP_INVALID_RESPONSE',
            true,
            response.status,
          );

        return typeof response.data === 'string'
          ? (JSON.parse(response.data) as unknown)
          : response.data;
      } catch (error) {
        if (deadline.aborted && !combined.aborted)
          throw new EchoShipFailure('ECHOSHIP_TIMEOUT');

        if (error instanceof SyntaxError)
          throw new EchoShipFailure('ECHOSHIP_INVALID_RESPONSE');

        throw error;
      }
    });
  }

  async read(reference: string, signal: AbortSignal) {
    const path = `/v2/shipments/${reference}`;
    const status = echoSyncStatus(
      reference,
      await this.request(`${path}/status`, signal),
    );
    const tracking = await this.request(`${path}/tracking`, signal);

    return mapEchoSync(reference, status, tracking);
  }

  close() {
    this.closed.abort();
  }
}
