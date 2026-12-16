import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { generatePdf } from './pdf.js';

describe('Sample label PDF', () => {
  it('preserves all three Letter sheets including empty sheets before and after a label', async () => {
    const asset = (name: string) =>
      readFileSync('src/modules/sample-labels/assets/' + name);
    const bytes = await generatePdf(
      [
        {
          sampleNumber: '15483',
          ingredientId: 'ginger',
          ingredient: 'Ginger',
          quantity: 1,
        },
      ],
      [{ page: 1, slot: 10 }],
      {
        font: asset('LiberationSans-Regular.ttf'),
        logo: asset('grd-logo.jpg'),
        supportedCodePoints: JSON.parse(asset('codepoints.json').toString()),
      },
      3,
    );
    expect(bytes.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(3);
  });
});
