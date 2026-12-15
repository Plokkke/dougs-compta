import { describe, expect, it } from 'vitest';

import { expenseAmountChanges, expensePayload, mergeDeep, mileagePayload, uploadMimeType } from '../src/payloads';

const expense = { date: '2026-03-31', memo: 'Train', amountCents: 1250, categoryId: 77, partnerId: 5 };

describe('expensePayload', () => {
  it('converts cents to the euro amounts Dougs expects and books the partner as counterpart', () => {
    expect(expensePayload(expense)).toEqual({
      type: 'expense',
      date: '2026-03-31',
      memo: 'Train',
      amount: 12.5,
      attachments: [],
      breakdowns: [
        { amount: 12.5, categoryId: 77 },
        { amount: 0, categoryId: -1, isCounterpart: true, associationData: { partnerId: 5 } },
      ],
    });
  });

  it('zeroes VAT on an exempt expense and passes the exemption reason', () => {
    const [breakdown] = expensePayload({
      ...expense,
      vatExemption: 'exemption:outbound:outsideEuropeanUnion',
    }).breakdowns;
    expect(breakdown).toMatchObject({
      vatRate: null,
      vatAmount: 0,
      amountExcludingTaxesWithRecoverageRate: 12.5,
      associationData: { vatExemptionReason: 'exemption:outbound:outsideEuropeanUnion' },
    });
  });

  it('splits a VAT-inclusive amount into net and VAT the way Dougs rounds it', () => {
    const [breakdown] = expensePayload({ ...expense, amountCents: 343, vatRate: 0.2 }).breakdowns;
    expect(breakdown).toMatchObject({ vatRate: 0.2, vatAmount: 0.57, amountExcludingTaxesWithRecoverageRate: 2.86 });
  });

  it('rejects a VAT rate that is not a fraction, or one combined with an exemption', () => {
    expect(() => expensePayload({ ...expense, vatRate: 20 })).toThrow(/fraction/);
    expect(() => expensePayload({ ...expense, vatRate: 0.2, vatExemption: true })).toThrow(/not both/);
  });

  it('rejects fractional cents and non calendar dates before anything is sent', () => {
    expect(() => expensePayload({ ...expense, amountCents: 12.5 })).toThrow(/integer number of cents/);
    expect(() => expensePayload({ ...expense, date: '2026-03-31T22:00:00Z' })).toThrow(/YYYY-MM-DD/);
    expect(() => expensePayload({ ...expense, date: '2026-02-30' })).toThrow(/YYYY-MM-DD/);
  });
});

describe('expenseAmountChanges', () => {
  const counterpart = { id: 2, amount: 20, categoryId: 4, isCounterpart: true, vatRate: null };

  it('sets the new total on the category line and the counterpart of an expense without VAT', () => {
    const line = { id: 1, amount: 20, categoryId: 77, vatRate: null, vatAmount: 0 };
    expect(expenseAmountChanges({ type: 'expense', breakdowns: [line, counterpart] }, 1842)).toEqual({
      amount: 18.42,
      breakdowns: [
        { ...line, amount: 18.42, vatAmount: 0, amountExcludingTaxesWithRecoverageRate: 18.42 },
        { ...counterpart, amount: 18.42 },
      ],
    });
  });

  it('recomputes the VAT split from the rate already booked', () => {
    const line = { id: 1, amount: 12, categoryId: 77, vatRate: 0.2, vatAmount: 2 };
    const [changed] = expenseAmountChanges({ type: 'expense', breakdowns: [counterpart, line] }, 343).breakdowns;
    expect(changed).toEqual({ ...counterpart, amount: 3.43 });
    expect(expenseAmountChanges({ type: 'expense', breakdowns: [line] }, 343).breakdowns[0]).toMatchObject({
      vatAmount: 0.57,
      amountExcludingTaxesWithRecoverageRate: 2.86,
    });
  });

  it('refuses anything but an expense booked on a single category', () => {
    const line = { amount: 10, categoryId: 77 };
    expect(() => expenseAmountChanges({ type: 'bank', breakdowns: [line] }, 100)).toThrow(/only an expense/);
    expect(() => expenseAmountChanges({ type: 'expense', breakdowns: [line, line] }, 100)).toThrow(/single category/);
  });
});

describe('mileagePayload', () => {
  it('records the distance and optional car', () => {
    expect(mileagePayload({ date: '2026-03-31', distanceKm: 38, carId: 3 }).breakdowns[0]?.associationData).toEqual({
      kilometers: 38,
      carId: 3,
    });
  });

  it('rejects a non positive or fractional distance', () => {
    expect(() => mileagePayload({ date: '2026-03-31', distanceKm: 0 })).toThrow(RangeError);
    expect(() => mileagePayload({ date: '2026-03-31', distanceKm: 1.5 })).toThrow(RangeError);
  });
});

describe('mergeDeep', () => {
  it('merges nested objects, replaces arrays and leaves the original untouched', () => {
    const original = { validated: false, meta: { a: 1, b: 2 }, tags: [1, 2] };
    const merged = mergeDeep(original, { validated: true, meta: { b: 3 }, tags: [9] });

    expect(merged).toEqual({ validated: true, meta: { a: 1, b: 3 }, tags: [9] });
    expect(original.meta.b).toBe(2);
  });
});

describe('uploadMimeType', () => {
  it('accepts the document types Dougs stores, whatever the extension case', () => {
    expect(uploadMimeType('scan.JPG')).toBe('image/jpeg');
    expect(uploadMimeType('invoice.pdf')).toBe('application/pdf');
  });

  it('rejects anything else', () => {
    expect(() => uploadMimeType('invoice.docx')).toThrow(/Unsupported invoice file/);
    expect(() => uploadMimeType('README')).toThrow(RangeError);
  });
});
