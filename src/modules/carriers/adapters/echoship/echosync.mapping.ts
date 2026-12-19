import { z } from 'zod';
import { trackingResultSchema } from '../carrier-result.js';
import { EchoShipFailure } from './echoship.failure.js';
import { normalize, eventOrder } from './echoship.mapping.js';

const shipment = z.object({
  ShipmentId: z
    .union([z.int().positive(), z.string().regex(/^\d+$/)])
    .transform(String),
  ResponseStatus: z
    .object({
      ErrorCode: z.literal('').nullish(),
      Errors: z.array(z.unknown()).max(0).nullish(),
    })
    .nullish(),
});

const dateField = z
  .string()
  .max(64)
  .nullish()
  .transform((raw) => ({
    raw: raw ?? null,
    date: calendarDate(raw),
  }));
const statusSchema = shipment.extend({
  ShipmentStatus: z
    .string()
    .max(255)
    .refine((value) => !!value.trim()),
  PickUpDate: dateField,
  DeliveryDate: dateField,
  EstimatedDeliveryDate: dateField,
});

// EchoSync timestamps can have seven fractional digits. Date.parse accounts
// for offsets but truncates to milliseconds, so retain the remaining digits.
function compareTimestamps(left: string, right: string) {
  const milliseconds = eventOrder(left) - eventOrder(right);

  if (milliseconds) return milliseconds;

  const fraction = (value: string) =>
    (value.match(/\.(\d+)/)?.[1] ?? '').replace(/0+$/, '');
  const a = fraction(left);
  const b = fraction(right);

  return a === b ? 0 : a > b ? 1 : -1;
}

const trackingSchema = shipment.extend({
  EstimatedDeliveryDate: dateField,
  Activities: z
    .array(
      z.object({
        Type: z
          .string()
          .max(255)
          .refine((value) => !!value.trim()),
        Note: z.string().max(16_384).nullish(),
        TimeStamp: z.iso
          .datetime({ offset: true, local: true })
          .refine(
            (value) =>
              !value.startsWith('0001-') && Number.isFinite(eventOrder(value)),
          ),
      }),
    )
    .max(10_000),
});

// EchoSync can publish multiple activities at the same instant. Prefer the
// one matching the shipment status. Never guess between conflicting details.
function selectActivity(
  activities: z.infer<typeof trackingSchema>['Activities'],
  status: string | null,
) {
  const latest = activities.sort((a, b) =>
    compareTimestamps(b.TimeStamp, a.TimeStamp),
  )[0];

  if (!latest) return null;

  const tied = activities.filter(
    (event) => compareTimestamps(event.TimeStamp, latest.TimeStamp) === 0,
  );

  if (tied.length === 1) return latest;

  const matching = tied.filter(
    (event) => normalize(event.Type)?.toUpperCase() === status?.toUpperCase(),
  );
  const candidates = matching.length ? matching : tied;
  const selected = candidates[0]!;

  return candidates.every(
    (event) =>
      normalize(event.Type)?.toUpperCase() ===
        normalize(selected.Type)?.toUpperCase() &&
      normalize(event.Note) === normalize(selected.Note),
  )
    ? selected
    : null;
}

// EchoSync sends US calendar strings with optional wall time, or ISO values.
// Validate the calendar without converting local dates through the host timezone.
function calendarDate(raw: string | null | undefined) {
  if (!raw?.trim()) return null;

  const iso = raw
    .trim()
    .replace(
      /^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}:\d{2}(?::\d{2})?))?$/,
      (_, month, day, year, time) =>
        `${year}-${month}-${day}${time ? 'T' + time : ''}`,
    );
  const value = z
    .union([z.iso.date(), z.iso.datetime({ offset: true, local: true })])
    .parse(iso)
    .slice(0, 10);

  return value === '0001-01-01' ? null : value;
}

export function echoSyncStatus(reference: string, raw: unknown) {
  const status = statusSchema.parse(raw);

  if (status.ShipmentId !== reference)
    throw new EchoShipFailure('ECHOSHIP_REFERENCE_MISMATCH');

  return status;
}

export function mapEchoSync(
  reference: string,
  status: z.infer<typeof statusSchema>,
  raw: unknown,
) {
  const tracking = trackingSchema.parse(raw);

  if (tracking.ShipmentId !== reference)
    throw new EchoShipFailure('ECHOSHIP_REFERENCE_MISMATCH');

  const carrierStatus = normalize(status.ShipmentStatus);
  const latest = selectActivity(tracking.Activities, carrierStatus);
  const deliveredOn = status.DeliveryDate.date;
  const estimate = status.EstimatedDeliveryDate.date
    ? status.EstimatedDeliveryDate
    : tracking.EstimatedDeliveryDate;

  return trackingResultSchema.parse({
    outcome: 'found',
    snapshot: {
      carrierStatus,
      carrierStatusDetail: normalize(latest?.Note),
      pickedUpOn: status.PickUpDate.date,
      estimatedDeliveryOn: deliveredOn ? null : estimate.date,
      deliveredOn,
    },
    sourceData: {
      load: {
        id: reference,
        status: status.ShipmentStatus,
        pickupDate: status.PickUpDate.raw,
        deliveryDate: status.DeliveryDate.raw,
        deliveryByDate: estimate.raw,
        deliveryAppointmentStart: null,
      },
      trackingEvent: latest
        ? {
            id: reference,
            typeName: latest.Type,
            notes: latest.Note ?? null,
            timeStamp: latest.TimeStamp,
          }
        : null,
    },
  });
}
