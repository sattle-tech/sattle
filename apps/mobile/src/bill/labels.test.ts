import { describe, expect, it } from 'vitest';

import { columnOf, kindOf, plain, type Kind } from './labels';

const kind = (text: string) => kindOf(text.split(' '));

describe('kindOf', () => {
  const says: Array<[Kind, string[]]> = [
    ['subtotal', ['Sub Total', 'SUBTOTAL:', 'Item Total', 'Gross Amt', 'Taxable Amount', 'Food Total']],
    ['total', ['Total', 'GRAND TOTAL', 'Net Payable', 'Amount Due', 'Bill Amount', 'G.Total', 'Net Amt']],
    ['gst', ['CGST', 'SGST 2.5%', 'GST @ 5%', 'Output CGST', 'C.G.S.T', 'IGST', 'UTGST']],
    ['vat', ['VAT 10%', 'Liquor VAT']],
    ['service', ['Service Charge 10%', 'S.Charge', 'Svc Chg', 'Serv. Chrg', 'Staff Contribution']],
    ['discount', ['Discount', 'Less: 10%', 'Coupon FLAT75', 'Disc.']],
    ['charge', ['Packing Charges', 'Delivery Fee', 'Parcel Charges']],
    ['round', ['Round Off', 'R/Off', 'Rounded Off', 'Rounding']],
    ['tip', ['Tip', 'Gratuity']],
    ['aside', ['Total Qty', 'Cash Tendered', 'Paid via UPI', 'Change', 'You have saved', 'No. of items', 'Rate/Ltr', 'Volume', 'Density']],
    ['paid', ['Paid', 'Amount Paid', 'Total paid amount']],
    ['about', ['Payment details', 'Price Summary', 'GSTIN', 'Bill No', 'Table', 'Date', 'Waiter Ravi', 'FSSAI', 'Tax Invoice', 'Thank You']],
  ];
  for (const [what, texts] of says) {
    it(`knows ${what}, in the ways bills put it`, () => {
      for (const text of texts) expect(kind(text), text).toBe(what);
    });
  }

  it('leaves what they had alone, whatever word is in it', () => {
    for (const dish of ['Cashew Chicken Bao', 'Captain’s Rum', 'Captain Morgan', 'Masala Dosa', 'Toast', 'Royal Falooda', 'Pound Cake', 'Grandma’s Pickle', 'Butter Naan', 'Taxco Mule', 'Village Chicken']) expect(kind(dish), dish).toBeNull();
  });

  it('knows a label with one letter wrong', () => {
    expect(kind('T0TAL')).toBe('total');
    expect(kind('Tota1')).toBe('total');
    expect(kind('lotal')).toBe('total');
    expect(kind('Kound Oft')).toBe('round');
    expect(kind('Loupon')).toBe('discount');
    expect(kind('CeST')).toBe('gst');
  });
});

describe('plain', () => {
  it('is only the letters, small, with what stands for one put right', () => {
    expect(plain(['SUB-T0TAL', ':'])).toBe('sub total');
    expect(plain(['C.G.S.T', '@2.5%'])).toBe('cgst');
  });
});

describe('columnOf', () => {
  it('knows a column by its heading', () => {
    expect(['S.No.', 'Sl', 'S1', 'Item', 'Particulars', 'HSN/SAC', 'Qty.', 'Qty/Kg', 'Rate', 'MRP', 'Amt(Rs)', 'Amount', 'Batch', 'Exp', 'Dosa'].map(columnOf)).toEqual([
      'number', 'number', 'number', 'name', 'name', 'code', 'quantity', 'quantity', 'rate', 'rate', 'amount', 'amount', 'batch', 'batch', null,
    ]);
  });
});
