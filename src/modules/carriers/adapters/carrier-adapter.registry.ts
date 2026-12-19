import { Inject, Injectable } from '@nestjs/common';
import {
  safeErrorFields,
  type SafeErrorFields,
} from '@infrastructure/logging/safe-error-fields.js';
import { CARRIER_ADAPTERS, type CarrierAdapter } from './carrier-adapter.js';
import {
  supportsFetchMode,
  type FetchMode,
} from '@modules/carriers/carrier-fetch-mode.js';

export class AdapterConfigurationError extends Error {
  constructor(
    readonly carrierCode: string,
    readonly reasonCode: string,
    message: string,
    readonly diagnostics?: SafeErrorFields,
  ) {
    super(message);
    this.name = 'AdapterConfigurationError';
  }
}

@Injectable()
export class CarrierAdapterRegistry {
  private readonly adapters = new Map<string, CarrierAdapter>();

  constructor(@Inject(CARRIER_ADAPTERS) adapters: readonly CarrierAdapter[]) {
    for (const adapter of adapters) {
      if (this.adapters.has(adapter.code))
        throw new AdapterConfigurationError(
          adapter.code,
          'DUPLICATE_ADAPTER',
          'Duplicate Carrier adapter registration',
        );

      this.adapters.set(adapter.code, adapter);
    }
  }

  async retainSessions(activeCodes: readonly string[]) {
    for (const [code, adapter] of this.adapters)
      if (!activeCodes.includes(code)) await adapter.invalidateSession?.();
  }

  require(code: string): CarrierAdapter {
    const adapter = this.adapters.get(code);

    if (!adapter)
      throw new AdapterConfigurationError(
        code,
        'ADAPTER_MISSING',
        `Enabled Carrier has no registered adapter: ${code}`,
      );

    return adapter;
  }

  validate(code: string, fetchMode?: FetchMode): CarrierAdapter {
    const adapter = this.require(code);

    try {
      if (fetchMode && !supportsFetchMode(code, fetchMode))
        throw new Error('Unsupported Carrier fetch mode');

      if (
        !Number.isSafeInteger(adapter.minimumIntervalMinutes) ||
        adapter.minimumIntervalMinutes < 0
      )
        throw new Error('Invalid minimum interval');

      adapter.validateConfiguration(fetchMode);
    } catch (error) {
      // Never retain provider errors, configuration values or their causes.
      throw new AdapterConfigurationError(
        code,
        'ADAPTER_CONFIGURATION_INVALID',
        `Carrier adapter configuration is invalid: ${code}`,
        safeErrorFields(error),
      );
    }

    return adapter;
  }
}
