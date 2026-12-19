import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EchoSyncApiMode1797724800000 implements MigrationInterface {
  async up(query: QueryRunner): Promise<void> {
    await query.query(`
      ALTER TABLE carriers DROP CONSTRAINT ck_carriers_fetch_mode,
        ADD CONSTRAINT ck_carriers_fetch_mode CHECK (
          fetch_mode IN ('request', 'browser') OR (code = 'echoship' AND fetch_mode = 'api')
        );
      ALTER TABLE tracking_runs DROP CONSTRAINT ck_runs_fetch_mode,
        ADD CONSTRAINT ck_runs_fetch_mode CHECK (fetch_mode IN ('request', 'browser', 'api'));
    `);
  }

  async down(query: QueryRunner): Promise<void> {
    // The original checks must reject a downgrade that would mislabel API history.
    await query.query(`
      ALTER TABLE carriers DROP CONSTRAINT ck_carriers_fetch_mode,
        ADD CONSTRAINT ck_carriers_fetch_mode CHECK (fetch_mode IN ('request', 'browser'));
      ALTER TABLE tracking_runs DROP CONSTRAINT ck_runs_fetch_mode,
        ADD CONSTRAINT ck_runs_fetch_mode CHECK (fetch_mode IN ('request', 'browser'));
    `);
  }
}
