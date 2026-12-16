import { SampleLabelsModule } from '@modules/sample-labels/sample-labels.module.js';
import { UpcomingModule } from '@modules/upcoming-shipments/upcoming.module.js';
import { FrontendTelemetryModule } from '@modules/frontend-telemetry/frontend-telemetry.module.js';
import { QuoteModule } from '@modules/shipping-quotes/quote.module.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '@modules/auth/auth.module.js';
import { RuntimeConfigModule } from '@config/config.module.js';
import { ApplicationCacheModule } from '@infrastructure/cache/application-cache.module.js';
import { DatabaseModule } from '@infrastructure/database/database.module.js';
import { LoggingModule } from '@infrastructure/logging/logging.module.js';
import { HealthModule } from '@modules/health/health.module.js';
import { CarriersModule } from '@modules/carriers/carriers.module.js';
import { ShipmentsModule } from '@modules/shipments/shipments.module.js';
import { TrackingHttpModule } from '@modules/tracking/tracking-http.module.js';
import { EventsModule } from '@modules/events/events.module.js';
import { DashboardModule } from '@modules/dashboard/dashboard.module.js';
import { SalesRepsModule } from '@modules/sales-reps/sales-reps.module.js';
import { RuntimeFeaturesHttpModule } from '@runtime/runtime-features-http.module.js';

@Module({
  imports: [
    RuntimeConfigModule,
    RuntimeFeaturesHttpModule,
    LoggingModule.forRoot('api'),
    ApplicationCacheModule,
    DatabaseModule,
    AuthModule,
    HealthModule,
    CarriersModule,
    ShipmentsModule,
    TrackingHttpModule,
    EventsModule,
    DashboardModule,
    SalesRepsModule,
    QuoteModule,
    FrontendTelemetryModule,
    UpcomingModule,
    SampleLabelsModule,
  ],
})
export class AppModule {}
