import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Module,
  Param,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { AuthPolicy } from '@modules/auth/auth.policy.js';
import { AirtableModule } from '@modules/airtable/airtable.module.js';
import { AirtableSamplesSource } from './airtable-samples.source.js';
import { parseSampleNumber, MAX_LABELS } from './batch.js';
import { generatePdf, type LabelAssets } from './pdf.js';

const sampleNumber = z
  .string()
  .trim()
  .regex(/^\d+$/)
  .refine((value) => Number.isSafeInteger(Number(value)) && Number(value) > 0);
const input = z.object({
  batch: z
    .array(
      z.object({
        sampleNumber,
        ingredientId: z.string().min(1),
        ingredient: z.string().trim().min(1).max(1024),
        quantity: z.int().min(1).max(MAX_LABELS),
      }),
    )
    .min(1)
    .max(MAX_LABELS),
  layout: z.union([
    z.int().min(1).max(10),
    z
      .array(
        z.object({
          page: z.int().min(0).max(999),
          slot: z.int().min(1).max(10),
        }),
      )
      .max(MAX_LABELS),
  ]),
  sheetCount: z.int().min(1).max(1000),
});

async function loadAssets(): Promise<LabelAssets> {
  const load = (name: string) =>
    readFile(new URL('./assets/' + name, import.meta.url));
  const [font, logo, codepoints] = await Promise.all([
    load('LiberationSans-Regular.ttf'),
    load('grd-logo.jpg'),
    load('codepoints.json'),
  ]);
  return { font, logo, supportedCodePoints: JSON.parse(codepoints.toString()) };
}

@Controller('admin/sample-labels')
@AuthPolicy('admin')
export class SampleLabelsController {
  private assets?: Promise<LabelAssets>;
  constructor(
    @Inject(AirtableSamplesSource)
    private readonly samples: AirtableSamplesSource,
  ) {}

  @Get('samples/:number')
  @Header('Cache-Control', 'no-store')
  lookup(@Param('number') value: string) {
    if (!sampleNumber.safeParse(value).success)
      throw new BadRequestException('Enter a positive whole sample number.');
    return this.samples.lookup(parseSampleNumber(value));
  }

  @Post('pdf')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async pdf(@Body() body: unknown) {
    const parsed = input.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException(
        'Check sample numbers, quantities, text, and sheet positions.',
      );
    this.assets ??= loadAssets().catch((error) => {
      this.assets = undefined;
      throw error;
    });
    const assets = await this.assets;
    const { batch, layout, sheetCount } = parsed.data;
    try {
      const bytes = await generatePdf(batch, layout, assets, sheetCount);
      return new StreamableFile(bytes, {
        type: 'application/pdf',
        disposition: 'inline; filename="grd-sample-labels.pdf"',
      });
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Invalid label layout.',
      );
    }
  }
}

@Module({
  imports: [AirtableModule],
  controllers: [SampleLabelsController],
  providers: [AirtableSamplesSource],
})
export class SampleLabelsModule {}
