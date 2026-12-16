import Airtable from 'airtable';
import Bottleneck from 'bottleneck';
import {
  Module,
  Injectable,
  Inject,
  ServiceUnavailableException,
  BadGatewayException,
  HttpException,
} from '@nestjs/common';
import {
  configuration,
  type RuntimeConfiguration,
} from '@config/configuration.js';
import { RuntimeConfigModule } from '@config/config.module.js';

@Injectable()
export class AirtableService {
  private readonly limiter = new Bottleneck({ minTime: 250 });
  private readonly client?: Airtable;

  constructor(@Inject(configuration.KEY) config: RuntimeConfiguration) {
    if (config.airtable.token)
      this.client = new Airtable({
        apiKey: config.airtable.token,
        requestTimeout: 15000,
        noRetryIfRateLimited: true,
      });
  }

  async read<T>(
    baseId: string,
    operation: (base: Airtable.Base) => Promise<T>,
  ): Promise<T> {
    if (!this.client)
      throw new ServiceUnavailableException(
        'Airtable access is not configured.',
      );
    const base = this.client.base(baseId);
    try {
      return await this.limiter.schedule(() => operation(base));
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'statusCode' in error
          ? error.statusCode
          : undefined;
      if (status === 429)
        throw new HttpException(
          'Airtable is busy. Wait 30 seconds and retry.',
          429,
        );
      if (status === 401 || status === 403)
        throw new BadGatewayException('Airtable denied the dashboard access.');
      throw new BadGatewayException(
        'The Airtable request failed. Retry or continue with your current batch.',
      );
    }
  }
}

@Module({
  imports: [RuntimeConfigModule],
  providers: [AirtableService],
  exports: [AirtableService],
})
export class AirtableModule {}
