export interface Ingredient {
  id: string;
  name: string;
}
export interface Sample {
  sampleNumber: string;
  ingredients: Ingredient[];
}
export interface LabelItem {
  sampleNumber: string;
  ingredientId: string;
  ingredient: string;
  quantity: number;
}
export const MAX_LABELS = 1000;

export function parseSampleNumber(input: string): string {
  const value = input.trim();
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error('Enter a positive whole-number GRD Sample#.');
  }
  return String(number);
}

export function validateBatch(batch: readonly LabelItem[]): void {
  for (const item of batch) {
    parseSampleNumber(item.sampleNumber);
    if (!item.ingredientId || !item.ingredient.trim())
      throw new Error('Every label needs an ingredient.');
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1)
      throw new Error('Copies must be a positive whole number.');
  }
  if (totalLabels(batch) > MAX_LABELS)
    throw new Error(`A batch can contain at most ${MAX_LABELS} labels.`);
}

export function totalLabels(batch: readonly LabelItem[]): number {
  return batch.reduce((sum, item) => sum + item.quantity, 0);
}

export function findDuplicate(
  batch: readonly LabelItem[],
  item: Pick<LabelItem, 'sampleNumber' | 'ingredientId'>,
): number {
  return batch.findIndex(
    (entry) =>
      parseSampleNumber(entry.sampleNumber) ===
        parseSampleNumber(item.sampleNumber) &&
      entry.ingredientId === item.ingredientId,
  );
}

export function addToBatch(
  batch: readonly LabelItem[],
  item: LabelItem,
  merge = false,
): LabelItem[] {
  validateBatch([item]);
  const duplicate = findDuplicate(batch, item);
  if (duplicate >= 0 && !merge)
    throw new Error(
      'This sample and ingredient are already in the batch. Confirm before merging.',
    );
  const next = batch.map((entry) => ({ ...entry }));
  if (duplicate >= 0) next[duplicate]!.quantity += item.quantity;
  else
    next.push({ ...item, sampleNumber: parseSampleNumber(item.sampleNumber) });
  validateBatch(next);
  return next;
}

export function updateQuantity(
  batch: readonly LabelItem[],
  index: number,
  quantity: number,
): LabelItem[] {
  if (!batch[index]) throw new Error('Batch entry does not exist.');
  const next = batch.map((item, i) =>
    i === index ? { ...item, quantity } : { ...item },
  );
  validateBatch(next);
  return next;
}

export function removeFromBatch(
  batch: readonly LabelItem[],
  index: number,
): LabelItem[] {
  if (!batch[index]) throw new Error('Batch entry does not exist.');
  return batch.filter((_, i) => i !== index).map((item) => ({ ...item }));
}

/** Zero-based sheet index and one-based label slot. */
export interface LabelPosition {
  page: number;
  slot: number;
}
/** A starting slot, or one explicit position per copy in batch order. */
export type PlacementLayout = number | readonly LabelPosition[];
export interface Placement extends LabelPosition {
  item: LabelItem;
}
export function placeLabels(
  batch: readonly LabelItem[],
  layout: PlacementLayout = 1,
): Placement[] {
  validateBatch(batch);
  if (typeof layout === 'number') {
    if (!Number.isInteger(layout) || layout < 1 || layout > 10)
      throw new Error('Starting slot must be 1–10.');
  } else if (layout.length !== totalLabels(batch))
    throw new Error('Choose a position for every label copy.');
  const placements: Placement[] = [];
  const occupied = new Set<string>();
  let index = 0;
  for (const item of batch) {
    for (let copy = 0; copy < item.quantity; copy++, index++) {
      const offset = typeof layout === 'number' ? layout - 1 + index : 0;
      const position =
        typeof layout === 'number'
          ? { page: Math.floor(offset / 10), slot: (offset % 10) + 1 }
          : layout[index]!;
      if (
        !position ||
        !Number.isInteger(position.page) ||
        position.page < 0 ||
        position.page >= MAX_LABELS
      )
        throw new Error(`Sheet must be between 1 and ${MAX_LABELS}.`);
      if (
        !Number.isInteger(position.slot) ||
        position.slot < 1 ||
        position.slot > 10
      )
        throw new Error('Slot must be 1–10.');
      const key = `${position.page}:${position.slot}`;
      if (occupied.has(key))
        throw new Error(
          `Sheet ${position.page + 1}, slot ${position.slot} is already occupied.`,
        );
      occupied.add(key);
      placements.push({ ...position, item });
    }
  }
  return placements.sort((a, b) => a.page - b.page || a.slot - b.slot);
}
