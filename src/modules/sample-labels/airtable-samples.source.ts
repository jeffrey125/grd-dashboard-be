import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AirtableService } from '@modules/airtable/airtable.module.js';
import { type Sample } from './batch.js';

const baseId = 'app3HHvN8APsfZzvw';

@Injectable()
export class AirtableSamplesSource {
  constructor(
    @Inject(AirtableService) private readonly airtable: AirtableService,
  ) {}

  async lookup(sampleNumber: string): Promise<Sample> {
    const records = await this.airtable.read(baseId, (base) =>
      base('tblG6K5eeQ71zpIl3')
        .select({
          filterByFormula: `{GRD SAMPLE#}=${sampleNumber}`,
          fields: ['GRD SAMPLE#', 'Ingredient'],
          maxRecords: 2,
        })
        .firstPage(),
    );
    const record = records[0];
    if (!record) throw new NotFoundException('Sample number was not found.');
    if (
      records.length !== 1 ||
      String(record.get('GRD SAMPLE#')) !== sampleNumber
    )
      throw new ConflictException(
        'Sample number is ambiguous. Check Airtable.',
      );
    const links = record.get('Ingredient') ?? [];
    if (!Array.isArray(links))
      throw new ConflictException('Invalid ingredient links.');
    const ids = [...new Set(links)];
    const names = new Map<string, string>();
    for (let start = 0; start < ids.length; start += 50) {
      const chunk = ids.slice(start, start + 50);
      const terms = chunk.map((id) => {
        if (typeof id !== 'string' || !/^rec[A-Za-z0-9]{14}$/.test(id))
          throw new ConflictException('Invalid ingredient link.');
        return `RECORD_ID()='${id}'`;
      });
      const linked = await this.airtable.read(baseId, (base) =>
        base('tbl0ex9bwHvYNEbbz')
          .select({
            fields: ['Name'],
            filterByFormula: `OR(${terms.join(',')})`,
            maxRecords: chunk.length,
          })
          .firstPage(),
      );
      for (const record of linked) {
        const value = record.get('Name');
        if (typeof value === 'string' && value.trim())
          names.set(record.id, value.trim());
      }
    }
    const ingredients = ids.map((id) => {
      const name = names.get(String(id));
      if (!name)
        throw new ConflictException(
          'A linked ingredient is missing or has no name in Airtable.',
        );
      return { id: String(id), name };
    });
    return { sampleNumber, ingredients };
  }
}
