import { describe, expect, it, vi } from 'vitest';
import { AirtableSamplesSource } from './airtable-samples.source.js';
import type { AirtableService } from '@modules/airtable/airtable.module.js';

const ginger = 'rec00000000000001';
const garlic = 'rec00000000000002';
function source(links: string[], names: Record<string, string>) {
  const record = (id: string, fields: Record<string, unknown>) => ({
    id,
    get: (key: string) => fields[key],
  });
  const read = vi
    .fn()
    .mockResolvedValueOnce([
      record('sample', { 'GRD SAMPLE#': 15483, Ingredient: links }),
    ])
    .mockResolvedValueOnce(
      Object.entries(names).map(([id, Name]) => record(id, { Name })),
    );
  return new AirtableSamplesSource({ read } as unknown as AirtableService);
}
describe('Sample lookup', () => {
  it('retains linked ingredient order when Airtable returns the names in another order', async () => {
    const samples = source([ginger, garlic, ginger], {
      [garlic]: 'Garlic',
      [ginger]: 'Ginger',
    });
    await expect(samples.lookup('15483')).resolves.toEqual({
      sampleNumber: '15483',
      ingredients: [
        { id: ginger, name: 'Ginger' },
        { id: garlic, name: 'Garlic' },
      ],
    });
  });
  it('reports a missing linked ingredient without returning a partial sample', async () => {
    await expect(
      source([ginger, garlic], { [ginger]: 'Ginger' }).lookup('15483'),
    ).rejects.toMatchObject({ status: 409 });
  });
});
