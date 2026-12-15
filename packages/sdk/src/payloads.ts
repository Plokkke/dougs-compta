import { z } from 'zod';

import { assertCents, centsToEuros, type Cents } from './money';

/** The reasons Dougs accepts for a purchase booked without VAT; validation fails while an exempt expense has none. */
export const VAT_EXEMPTION_REASONS = [
  'exemption:outbound:insideEuropeanUnion',
  'exemption:outbound:outsideEuropeanUnion',
  'exemption:outbound:nonApplicable',
  'exemption:outbound:noAccountingDocument',
] as const;

export type VatExemptionReason = (typeof VAT_EXEMPTION_REASONS)[number];

/** Calendar dates travel as `YYYY-MM-DD` strings, never as instants: no timezone can shift a booking. */
export type IsoDate = string;

export type ExpenseInput = {
  date: IsoDate;
  memo?: string;
  amountCents: Cents;
  categoryId: number;
  partnerId: number;
  /** `true` for a plain exemption, or the reason Dougs expects. */
  vatExemption?: boolean | VatExemptionReason;
  /** VAT rate as a fraction (`0.2` for 20 %); left out, Dougs applies the default of the category. */
  vatRate?: number;
};

export type MileageInput = {
  date: IsoDate;
  memo?: string;
  distanceKm: number;
  carId?: number;
};

/** Dougs books the counterpart of a breakdown with this placeholder category. */
const COUNTERPART_CATEGORY_ID = -1;

const isoDate = z.iso.date();

export function assertIsoDate(date: string): IsoDate {
  if (!isoDate.safeParse(date).success) {
    throw new RangeError(`date must be a calendar date formatted YYYY-MM-DD, got "${date}"`);
  }
  return date;
}

export function expensePayload(expense: ExpenseInput) {
  const amountCents = assertCents(expense.amountCents, 'amountCents');
  const amount = centsToEuros(amountCents);
  return {
    type: 'expense',
    date: assertIsoDate(expense.date),
    memo: expense.memo,
    amount,
    attachments: [],
    breakdowns: [
      { amount, categoryId: expense.categoryId, ...expenseVatFields(amountCents, expense) },
      {
        amount: 0,
        categoryId: COUNTERPART_CATEGORY_ID,
        isCounterpart: true,
        associationData: { partnerId: expense.partnerId },
      },
    ],
  };
}

function expenseVatFields(amountCents: Cents, expense: ExpenseInput) {
  if (expense.vatRate === undefined) {
    return vatExemptionFields(centsToEuros(amountCents), expense.vatExemption);
  }
  if (expense.vatExemption) {
    throw new RangeError('an expense is either exempt from VAT or has a VAT rate, not both');
  }
  return vatRateFields(amountCents, assertVatRate(expense.vatRate));
}

function assertVatRate(rate: number): number {
  if (!Number.isFinite(rate) || rate < 0 || rate >= 1) {
    throw new RangeError(`vatRate must be a fraction between 0 and 1 (0.2 for 20 %), got ${rate}`);
  }
  return rate;
}

/** Splits a VAT-inclusive amount the way Dougs stores it: the net amount is rounded, the VAT is the rest. */
function vatRateFields(amountCents: Cents, vatRate: number) {
  const netCents = Math.round(amountCents / (1 + vatRate));
  return {
    vatRate,
    vatAmount: centsToEuros(amountCents - netCents),
    amountExcludingTaxesWithRecoverageRate: centsToEuros(netCents),
  };
}

function vatExemptionFields(amount: number, exemption: ExpenseInput['vatExemption']) {
  if (!exemption) {
    return {};
  }
  return {
    amountExcludingTaxesWithRecoverageRate: amount,
    vatRate: null,
    vatAmount: 0,
    manualVatAmount: 0,
    ...(typeof exemption === 'string' && { associationData: { vatExemptionReason: exemption } }),
  };
}

export function mileagePayload(mileage: MileageInput) {
  if (!Number.isInteger(mileage.distanceKm) || mileage.distanceKm <= 0) {
    throw new RangeError(`distanceKm must be a positive integer, got ${mileage.distanceKm}`);
  }
  return {
    type: 'kilometricIndemnity',
    date: assertIsoDate(mileage.date),
    memo: mileage.memo,
    breakdowns: [
      {
        amount: 0,
        categoryId: COUNTERPART_CATEGORY_ID,
        associationData: { kilometers: mileage.distanceKm, ...(mileage.carId && { carId: mileage.carId }) },
      },
    ],
  };
}

type Plain = Record<string, unknown>;

/**
 * The changes that give a single-category expense a new total, keeping its VAT treatment: the category line and the
 * partner counterpart both take the new amount, and the VAT split is computed again from the rate already booked.
 */
export function expenseAmountChanges(operation: { type: string; breakdowns: Plain[] }, amountCents: Cents) {
  if (operation.type !== 'expense') {
    throw new RangeError(`only an expense can change amount, got an operation of type "${operation.type}"`);
  }
  const lines = operation.breakdowns.filter((breakdown) => !breakdown.isCounterpart);
  if (lines.length !== 1) {
    throw new RangeError(`only an expense booked on a single category can change amount, got ${lines.length}`);
  }
  const amount = centsToEuros(assertCents(amountCents, 'amountCents'));
  return {
    amount,
    breakdowns: operation.breakdowns.map((breakdown) =>
      breakdown.isCounterpart
        ? { ...breakdown, amount }
        : { ...breakdown, amount, ...lineVatFields(amountCents, breakdown) },
    ),
  };
}

function lineVatFields(amountCents: Cents, line: Plain) {
  return typeof line.vatRate === 'number' && line.vatRate > 0
    ? vatRateFields(amountCents, line.vatRate)
    : { vatAmount: 0, amountExcludingTaxesWithRecoverageRate: centsToEuros(amountCents) };
}

const isPlain = (value: unknown): value is Plain =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Deep merge for plain objects; arrays and scalars in `patch` replace the original value. */
export function mergeDeep(original: Plain, patch: Plain): Plain {
  return Object.entries(patch).reduce<Plain>(
    (merged, [key, value]) => {
      const current = merged[key];
      merged[key] = isPlain(current) && isPlain(value) ? mergeDeep(current, value) : value;
      return merged;
    },
    { ...original },
  );
}

const UPLOAD_MIME_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
};

export function uploadMimeType(fileName: string): string {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const mimeType = UPLOAD_MIME_TYPES[extension];
  if (!mimeType) {
    throw new RangeError(
      `Unsupported invoice file "${fileName}": expected one of ${Object.keys(UPLOAD_MIME_TYPES).join(', ')}`,
    );
  }
  return mimeType;
}
