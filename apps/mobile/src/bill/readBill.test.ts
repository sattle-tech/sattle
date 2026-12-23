import { describe, expect, it } from 'vitest';

import { readBill, readBills, type Bill } from './readBill';
import { typedBill } from './typedBill';

/** Bills as they're printed, and what should come of them. The businesses are made up, and so are their numbers. */
interface Sample {
  it: string;
  text: string;
  place: string | null;
  /** Name, how many, and what it comes to in paise. */
  items: Array<[string, number, number]>;
  charges: Array<[string, number]>;
  total: number;
  taxInside?: true;
}

const BILLS: Sample[] = [
  {
    it: 'how many, what one costs and the amount, with CGST, SGST and a round off',
    text: `
             THE BLUE TAMARIND
          12, Mill Road, Bengaluru 560001
           GSTIN: 29ABCDE1234F1Z5
          FSSAI No. 11200000000123
Bill No: 1042              Date: 12/10/2026
Table: 7                       Time: 20:41
------------------------------------------
Item              Qty     Rate      Amount
------------------------------------------
Masala Dosa         2    80.00      160.00
Filter Coffee       3    30.00       90.00
Paneer Butter       1   240.00      240.00
Masala
Butter Naan         4    45.00      180.00
------------------------------------------
Sub Total                           670.00
CGST @ 2.5%                          16.75
SGST @ 2.5%                          16.75
Round Off                             0.50
------------------------------------------
Grand Total                         704.00
        Thank You! Visit Again
`,
    place: 'The Blue Tamarind',
    items: [
      ['Masala Dosa', 2, 160_00],
      ['Filter Coffee', 3, 90_00],
      ['Paneer Butter Masala', 1, 240_00],
      ['Butter Naan', 4, 180_00],
    ],
    charges: [
      ['GST 5%', 33_50],
      ['Round off', 50],
    ],
    total: 704_00,
  },
  {
    it: 'places in the list in front, nothing for what one costs, and a service charge',
    text: `
           The Copper Ladle
     Shop 4, Quay Mall, Mumbai
          Ph: 022-40000000
 Invoice No : INV/2026/883
 Steward : Ramesh       Covers : 4
 Sr Item                  Qty    Amount
 1  Veg Manchow Soup       2     378.00
 2  Chilli Paneer Dry      1     385.00
 3  Hakka Noodles          2     690.00
 4  Fresh Lime Soda        4     520.00
 -------------------------------------
    Total Qty : 9
    Sub Total                   1973.00
    Service Charge 10%           197.30
    CGST 2.5%                     54.26
    SGST 2.5%                     54.26
    Round Off                      0.18
    Net Payable                 2279.00
`,
    place: 'The Copper Ladle',
    items: [
      ['Veg Manchow Soup', 2, 378_00],
      ['Chilli Paneer Dry', 1, 385_00],
      ['Hakka Noodles', 2, 690_00],
      ['Fresh Lime Soda', 4, 520_00],
    ],
    charges: [
      ['Service charge 10%', 197_30],
      ['GST 5%', 108_52],
      ['Round off', 18],
    ],
    total: 2279_00,
  },
  {
    it: 'how many in front of the name, and no names for the columns',
    text: `
        TWO KETTLES
     Fourth Block
    BILL NO 221  TOKEN 45
 2 IDLI VADA            120.00
 1 RAVA DOSA             95.00
 3 COFFEE                75.00
 TOTAL                  290.00
 CASH                   300.00
 CHANGE                  10.00
`,
    place: 'Two Kettles',
    items: [
      ['Idli Vada', 2, 120_00],
      ['Rava Dosa', 1, 95_00],
      ['Coffee', 3, 75_00],
    ],
    charges: [],
    total: 290_00,
  },
  {
    it: 'GST that’s shown, and in the prices already',
    text: `
           CLOVE CORNER
     Tax Invoice
 Particulars        Qty  Rate   Amount
 Ginger Chai          2  60.00  120.00
 Bun Maska            2  70.00  140.00
 Total                          260.00
 Taxable Value                  247.62
 CGST 2.5%                        6.19
 SGST 2.5%                        6.19
 (Prices inclusive of GST)
`,
    place: 'Clove Corner',
    items: [
      ['Ginger Chai', 2, 120_00],
      ['Bun Maska', 2, 140_00],
    ],
    charges: [],
    total: 260_00,
    taxInside: true,
  },
  {
    it: 'the figures on a row of their own under the name',
    text: `
         MARIGOLD MESS
      King’s Lane, Mumbai
 --------------------------------
 Rasam Idli
        2 x 90.00          180.00
 Ghee Podi Dosa
        1 x 150.00         150.00
 Neer Dosa
        3 x 80.00          240.00
 --------------------------------
 Subtotal                  570.00
 GST 5%                     28.50
 Rounded                    -0.50
 Total                     598.00
`,
    place: 'Marigold Mess',
    items: [
      ['Rasam Idli', 2, 180_00],
      ['Ghee Podi Dosa', 1, 150_00],
      ['Neer Dosa', 3, 240_00],
    ],
    charges: [
      ['GST 5%', 28_50],
      ['Round off', -50],
    ],
    total: 598_00,
  },
  {
    it: 'GST on the food and VAT on the drink, each with its own total',
    text: `
            ROOFTOP NINE
     Lake View, Bangalore 560038
 Bill No.: 88121        Pax: 5
 Item             Qty   Rate    Amt
 FOOD
 Chicken 65         1  345.00  345.00
 Cheese Nachos      2  295.00  590.00
 Food Total                    935.00
 LIQUOR
 House Lager Pint   4  310.00 1240.00
 Dark Rum 60ml      2  180.00  360.00
 Vat 69 30ml        1  240.00  240.00
 Liquor Total                 1840.00
 CGST @2.5% on 935              23.38
 SGST @2.5% on 935              23.38
 VAT 10% on 1840               184.00
 Round Off                       0.24
 GRAND TOTAL                  3006.00
`,
    place: 'Rooftop Nine',
    items: [
      ['Chicken 65', 1, 345_00],
      ['Cheese Nachos', 2, 590_00],
      ['House Lager Pint', 4, 1240_00],
      ['Dark Rum 60ml', 2, 360_00],
      ['Vat 69 30ml', 1, 240_00],
    ],
    charges: [
      ['GST 5%', 46_76],
      ['VAT 10%', 184_00],
      ['Round off', 24],
    ],
    total: 3006_00,
  },
  {
    it: 'a discount, packing and delivery, with the rupee sign on everything',
    text: `
         Saffron Pot
 Order No: 5521-ZM
 Item Name             Qty   Price
 Dum Gosht Biryani      1   ₹449.00
 Murgh Koobideh         2   ₹598.00
 Gulab Jamun (2 pc)     1   ₹99.00
 Item Total                ₹1146.00
 Discount (20%)           -₹229.20
 Packing Charges             ₹30.00
 Delivery Fee                ₹45.00
 GST                         ₹47.34
 Total                     ₹1039.14
 Paid via UPI              ₹1039.14
`,
    place: 'Saffron Pot',
    items: [
      ['Dum Gosht Biryani', 1, 449_00],
      ['Murgh Koobideh', 2, 598_00],
      ['Gulab Jamun (2 pc)', 1, 99_00],
    ],
    charges: [
      ['Discount 20%', -229_20],
      ['Packing Charges', 30_00],
      ['Delivery Fee', 45_00],
      ['GST', 47_34],
    ],
    total: 1039_14,
  },
  {
    it: 'whole rupees and no tax',
    text: `
        Lantern Dhaba
 Dal Makhani        1     180
 Tandoori Roti      8      96
 Shahi Paneer       1     220
 Raita              2      80
 Total                    576
`,
    place: 'Lantern Dhaba',
    items: [
      ['Dal Makhani', 1, 180_00],
      ['Tandoori Roti', 8, 96_00],
      ['Shahi Paneer', 1, 220_00],
      ['Raita', 2, 80_00],
    ],
    charges: [],
    total: 576_00,
  },
  {
    it: 'a column of codes, what one costs before how many, and a taxable amount',
    text: `
           SMOKE & SLATE
 GSTIN 29ABCDE1234F1Z5
 Description     HSN     Rate   Qty    Amount
 Veg Buffet     996331   799.00   3   2397.00
 Non Veg Buffet 996331   949.00   2   1898.00
 Cola 300ml     996331    95.00   4    380.00
 Gross Amount                         4675.00
 Less: Discount 10%                    467.50
 Taxable Amount                       4207.50
 CGST 2.50% 105.19
 SGST 2.50% 105.19
 Bill Amount                          4417.88
 Round Off                               0.12
 Net Amount                           4418.00
 Rupees Four Thousand Four Hundred Eighteen Only
`,
    place: 'Smoke & Slate',
    items: [
      ['Veg Buffet', 3, 2397_00],
      ['Non Veg Buffet', 2, 1898_00],
      ['Cola 300ml', 4, 380_00],
    ],
    charges: [
      ['Discount 10%', -467_50],
      ['GST 5%', 210_38],
      ['Round off', 12],
    ],
    total: 4418_00,
  },
  {
    it: 'names that go on under the row with their figures',
    text: `
             THE IRON TAWA
 Item                  Qty   Rate   Amount
 Murgh Malai Tikka       1  545.00  545.00
 (Half)
 Dal Iron Tawa           1  425.00  425.00
 Kulcha Paneer Pyaaz     3  125.00  375.00
 Stuffed
 Sub Total                         1345.00
 S.Charge 5%                         67.25
 CGST 2.5%                           35.31
 SGST 2.5%                           35.31
 Total                             1482.87
`,
    place: 'The Iron Tawa',
    items: [
      ['Murgh Malai Tikka (Half)', 1, 545_00],
      ['Dal Iron Tawa', 1, 425_00],
      ['Kulcha Paneer Pyaaz Stuffed', 3, 375_00],
    ],
    charges: [
      ['Service charge 5%', 67_25],
      ['GST 5%', 70_62],
    ],
    total: 1482_87,
  },
  {
    it: 'names that begin over the row with their figures',
    text: `
            BANYAN LEAF
Item              Qty   Rate   Amount
Special Onion
Rava Dosa           2  95.00   190.00
Coffee              2  35.00    70.00
Mini Tiffin Combo
With Kesari         1 180.00   180.00
Sub Total                      440.00
CGST 2.5%                       11.00
SGST 2.5%                       11.00
Total                          462.00
`,
    place: 'Banyan Leaf',
    items: [
      ['Special Onion Rava Dosa', 2, 190_00],
      ['Coffee', 2, 70_00],
      ['Mini Tiffin Combo With Kesari', 1, 180_00],
    ],
    charges: [['GST 5%', 22_00]],
    total: 462_00,
  },
  {
    it: 'thousands with commas, 18%, and a total before the tax that’s called one too',
    text: `
          THE HARBOUR ROOM
 Item                 Qty      Rate       Amount
 Set Menu               4  1,950.00     7,800.00
 Sparkling Water        2    650.00     1,300.00
 Total                                  9,100.00
 CGST 9%                                  819.00
 SGST 9%                                  819.00
 Grand Total                           10,738.00
`,
    place: 'The Harbour Room',
    items: [
      ['Set Menu', 4, 7800_00],
      ['Sparkling Water', 2, 1300_00],
    ],
    charges: [['GST 18%', 1638_00]],
    total: 10738_00,
  },
  {
    it: 'two things side by side on a row at the foot',
    text: `
          PEPPER & PLUM
 Date: 11/11/26 21:14   Dine In: 12
 Cashier: biller  Bill No.: 3391
 ----------------------------------------
 No.Item            Qty.   Price  Amount
 1  Amritsari Kulcha  2   155.00  310.00
 2  Sarson Da Saag    1   325.00  325.00
 3  Lassi             2    90.00  180.00
 ----------------------------------------
 Total Qty: 5      Sub Total      815.00
          SGST     2.5%            20.38
          CGST     2.5%            20.38
              Round off            +0.24
 ----------------------------------------
        Grand Total    Rs.856.00
 ----------------------------------------
   FSSAI Lic No. 12200000000123
       Thanks For Visiting
`,
    place: 'Pepper & Plum',
    items: [
      ['Amritsari Kulcha', 2, 310_00],
      ['Sarson Da Saag', 1, 325_00],
      ['Lassi', 2, 180_00],
    ],
    charges: [
      ['GST 5%', 40_76],
      ['Round off', 24],
    ],
    total: 856_00,
  },
  {
    it: 'only what one costs, and not what they come to',
    text: `
         Snack Shutter
 Item             Qty     Price
 Vada Pav           4     20.00
 Cutting Chai       4     15.00
 Misal Pav          1     70.00
 Total                   210.00
`,
    place: 'Snack Shutter',
    items: [
      ['Vada Pav', 4, 80_00],
      ['Cutting Chai', 4, 60_00],
      ['Misal Pav', 1, 70_00],
    ],
    charges: [],
    total: 210_00,
  },
  {
    it: 'GST added on each row, in the last column',
    text: `
          MITHAI JUNCTION
 Item          Qty   Rate   GST%    Total
 Raj Kachori     2  110.00   5    231.00
 Chole Bhature   1  180.00   5    189.00
 Net Total                        420.00
`,
    place: 'Mithai Junction',
    items: [
      ['Raj Kachori', 2, 231_00],
      ['Chole Bhature', 1, 189_00],
    ],
    charges: [],
    total: 420_00,
  },
  {
    it: 'GST as a percent, and no amount for it',
    text: `
          GREEN LADDER
 Veg Thali          2     500.00
 Buttermilk         2      80.00
 Sub Total                580.00
 GST @ 5%
 Grand Total              609.00
`,
    place: 'Green Ladder',
    items: [
      ['Veg Thali', 2, 500_00],
      ['Buttermilk', 2, 80_00],
    ],
    charges: [['GST 5%', 29_00]],
    total: 609_00,
  },
  {
    it: 'whole rupees, with what one costs before how many, and a name that ends in a number',
    text: `
          NINE MILE KITCHEN
 ITEM            RATE   QTY    AMT
 NAAN              45     4    180
 DAL MAKHANI      240     1    240
 CHICKEN 65       310     2    620
 TOTAL                        1040
 GST 5%                         52
 NET AMOUNT                   1092
`,
    place: 'Nine Mile Kitchen',
    items: [
      ['Naan', 4, 180_00],
      ['Dal Makhani', 1, 240_00],
      ['Chicken 65', 2, 620_00],
    ],
    charges: [['GST 5%', 52_00]],
    total: 1092_00,
  },
  {
    it: 'things sold by weight',
    text: `
          JAGGERY & CO
 Item             Qty      Rate   Amount
 Kaju Katli     0.500   1100.00   550.00
 Samosa         4.000     25.00   100.00
 Total                            650.00
`,
    place: 'Jaggery & Co',
    items: [
      ['Kaju Katli', 0.5, 550_00],
      ['Samosa', 4, 100_00],
    ],
    charges: [],
    total: 650_00,
  },
  {
    it: 'things with cash, a captain or a welcome in their names',
    text: `
          PAPER BOAT BAO
 Item                  Qty   Rate   Amount
 Cashew Chicken Bao      1  320.00  320.00
 Captain’s Rum 30ml      2  250.00  500.00
 Welcome Drink           2   90.00  180.00
 Total                             1000.00
`,
    place: 'Paper Boat Bao',
    items: [
      ['Cashew Chicken Bao', 1, 320_00],
      ['Captain’s Rum 30ml', 2, 500_00],
      ['Welcome Drink', 2, 180_00],
    ],
    charges: [],
    total: 1000_00,
  },
  {
    it: 'a delivery app’s, with its fees and what it took off',
    text: `
 Ember Burgers
 ORDER #18821321312
 1 x Peri Peri Burger          ₹229
 2 x Fries Large               ₹258
 Item Total                    ₹487.00
 Delivery Fee | 3.2 kms         ₹38.00
 Platform Fee                    ₹6.00
 GST and Restaurant Charges     ₹47.21
 Discount Applied              -₹100.00
 Bill Total                    ₹478.21
`,
    place: 'Ember Burgers',
    items: [
      ['Peri Peri Burger', 1, 229_00],
      ['Fries Large', 2, 258_00],
    ],
    charges: [
      ['Delivery Fee', 38_00],
      ['Platform Fee', 6_00],
      ['GST and Restaurant Charges', 47_21],
      ['Discount', -100_00],
    ],
    total: 478_21,
  },
  {
    it: 'a chemist’s, with the batch and when it expires beside each name',
    text: `
          TWIN PALM MEDICALS
 Product           Batch    Exp    HSN   Qty    MRP   Amount
 COUGH SYRUP       CS2041   08/28  3004    1  95.00    95.00
 ORS ORANGE        OR118    03/27  3004    3  35.00   105.00
 BAND AID          BA77     11/29  3005    5   5.00    25.00
 Total                                               225.00
`,
    place: 'Twin Palm Medicals',
    items: [
      ['Cough Syrup', 1, 95_00],
      ['Ors Orange', 3, 105_00],
      ['Band Aid', 5, 25_00],
    ],
    charges: [],
    total: 225_00,
  },
  {
    it: 'an invoice with a discount and GST worked out along each row',
    text: `
          Tin Roof Kitchen
 Sr Particulars     Qty   Rate   Gross   Disc     Net   CGST   SGST    Total
 1  Paneer Masala     1  279.00  279.00  27.90  251.10   6.28   6.28   263.66
 2  Butter Naan       4   45.00  180.00  18.00  162.00   4.05   4.05   170.10
 Items Total                     459.00  45.90  413.10  10.33  10.33   433.76
`,
    place: 'Tin Roof Kitchen',
    items: [
      ['Paneer Masala', 1, 263_66],
      ['Butter Naan', 4, 170_10],
    ],
    charges: [],
    total: 433_76,
  },
  {
    it: 'the shop’s code under each name with the figures, and tax that’s in the prices',
    text: `
          GATE NINE SNACKS
 Receipt No.: 110002P124
------------------------------------------
 ITEM NAME         QTY     PRICE      Total
------------------------------------------
 GINGER TEA
 ZQ417             1.00    160.00     160.00
 SAMOSA (2PCS)
 LBFM330           2.00    130.00     260.00
 WATER (500ML)
 LBFM745           1.00     70.00      70.00
------------------------------------------
 Tax Summary
 Type Taxable value    Tax %  Tax Amount
 CGST        466.67     2.50       11.67
 SGST        466.67     2.50       11.67
------------------------------------------
 Subtotal                            466.67
 Total tax                            23.33
 Total                               490.00
 Card                                490.00
`,
    place: 'Gate Nine Snacks',
    items: [
      ['Ginger Tea', 1, 160_00],
      ['Samosa (2Pcs)', 2, 260_00],
      ['Water (500Ml)', 1, 70_00],
    ],
    charges: [],
    total: 490_00,
    taxInside: true,
  },
  {
    it: 'what was chosen with each thing under its name, as on an app’s screen',
    text: `
 Clay Oven House
 Your Order

 Chicken Burger Extra Large Meal
 Choose Your Beverage: Coke [Large]; Upgrade to
 Shake Fries: Piri Piri
 1 x ₹285.05                      ₹285.05

 Aloo Burger Value Meal
 Choose Your Beverage: Ice Tea [Small]
 1 x ₹109                            ₹109

 Item Total                       ₹394.05
 Taxes & charges                   ₹56.45
 Delivery Charge                   ₹30.00

 Grand Total                      ₹480.50
`,
    place: 'Clay Oven House',
    items: [
      ['Chicken Burger Extra Large Meal', 1, 285_05],
      ['Aloo Burger Value Meal', 1, 109_00],
    ],
    charges: [
      ['Taxes & charges', 56_45],
      ['Delivery Charge', 30_00],
    ],
    total: 480_50,
  },
  {
    it: 'fees by names of their own under what the items come to, and a tip',
    text: `
 Bill Summary
 Veg Dum Biryani
 1 x ₹480                              ₹480
 Paneer Kathi Roll
 2 x ₹185                              ₹370
 Item total                            ₹850
 Restaurant packaging charges           ₹51
 Delivery partner fee              ₹34 FREE
 Platform fee                        ₹14.99
 Gold membership                        ₹30
 GST                                 ₹51.53
 Tip for your delivery partner          ₹20
 Grand Total                      ₹1,017.52
 Cash round off                       ₹0.48
 To pay                              ₹1,018
`,
    place: null,
    items: [
      ['Veg Dum Biryani', 1, 480_00],
      ['Paneer Kathi Roll', 2, 370_00],
    ],
    charges: [
      ['Restaurant packaging charges', 51_00],
      ['Platform fee', 14_99],
      ['Gold membership', 30_00],
      ['GST', 51_53],
      ['Tip', 20_00],
      ['Round off', 48],
    ],
    total: 1018_00,
  },
  {
    it: 'GST whole and then the CGST and SGST it’s made of',
    text: `
          CAFE CROSSROADS
 Item Name         Rate  Qty   Amount
 VADA PAV         60.00    1    60.00
 CUTTING CHAI     40.00    2    80.00
 Sub Total:                    140.00
 Roundoff:                      -0.20
 GST 18%                        25.20
 SGST 9% :                      12.60
 CGST 9%:                       12.60
 Tot Amount:                   165.00
            (06:56 AM)
`,
    place: 'Cafe Crossroads',
    items: [
      ['Vada Pav', 1, 60_00],
      ['Cutting Chai', 2, 80_00],
    ],
    charges: [
      ['GST 18%', 25_20],
      ['Round off', -20],
    ],
    total: 165_00,
  },
  {
    it: 'CGST and SGST side by side under their names, and only a second total that’s rounded',
    text: `
         YAMUNA SWEETS
 Description        Qty    Rate    Amount
 LIVE MASALA TEA      1   71.00     71.00
 MASALA DOSA          2  261.00    522.00
 Masala Chaas         1   80.95     80.95
 SubTotal                          673.95
 GST %(Base Amt.)       CGST         SGST
 5%(673.95)            16.85        16.85
 Amount Including GST:             707.65
 Rounded Amount Recd.:             708.00
 Cash                              708.00
`,
    place: 'Yamuna Sweets',
    items: [
      ['Live Masala Tea', 1, 71_00],
      ['Masala Dosa', 2, 522_00],
      ['Masala Chaas', 1, 80_95],
    ],
    charges: [
      ['GST 5%', 33_70],
      ['Round off', 35],
    ],
    total: 708_00,
  },
  {
    it: 'a price for one after how many, under the name, and VAT on the drinks',
    text: `
               THE HOP YARD
 DRUMS OF HEAVEN
   2 @ 549/ea                    1,098.00
 PACKAGED WATER
   2 @ 40/ea                        80.00
 LAGER TOWER
   1 @ 3,500/ea                  3,500.00
 Sub Total                       4,678.00
 Service Charge 10%                467.80
 CGST2.5 2.5%                       29.45
 SGST2.5 2.5%                       29.45
 VAT 10%                           350.00
 Bill Total                      5,554.70
 Bill Total (rounded)            5,555.00
`,
    place: 'The Hop Yard',
    items: [
      ['Drums Of Heaven', 2, 1098_00],
      ['Packaged Water', 2, 80_00],
      ['Lager Tower', 1, 3500_00],
    ],
    charges: [
      ['Service charge 10%', 467_80],
      ['GST 5%', 58_90],
      ['VAT 10%', 350_00],
      ['Round off', 30],
    ],
    total: 5555_00,
  },
  {
    it: 'a total for the food and one for the bar, and whole rupees among the paise',
    text: `
          HOTEL MANGROVE
 Description            Qty    Rate    Amount
 Food Sale
 VEG THALI                1     140       140
               Sub Total :             140.00
        Food Total (Rs.) :             140.00
 M WATER 1LTR             2      20        40
               Sub Total :              40.00
         Bar Total (Rs.) :              40.00
 T ITM : 2         T QTY : 3
 Rounding Amount                         0.00
 TOTAL Rs.                             180.00
`,
    place: 'Hotel Mangrove',
    items: [
      ['Veg Thali', 1, 140_00],
      ['M Water 1Ltr', 2, 40_00],
    ],
    charges: [],
    total: 180_00,
  },
  {
    it: 'nothing called a total, only how many items and what they come to',
    text: `
                  PENNYWISE MART
 HSN    Particulars         Qty/Kg N/Rate   Value
    1) CGST @ 2.50%, SGST @ 2.50%
 190531 MARIE BISCUIT-956g       2 115.00  230.00
 040510 TABLE BUTTER-500g        1 285.00  285.00
    2) CGST @ 0.00%, SGST @ 0.00%
 071360 TOOR DAL LOOSE       1.250 144.00  180.00
 Items: 3       Qty:     4.25              695.00
 GST   Taxable    CGST    SGST    CESS    Total
 1      490.48   12.26   12.26    ....   515.00
 2      180.00    0.00    0.00    ....   180.00
`,
    place: 'Pennywise Mart',
    items: [
      ['Marie Biscuit-956G', 2, 230_00],
      ['Table Butter-500G', 1, 285_00],
      ['Toor Dal Loose', 1.25, 180_00],
    ],
    charges: [],
    total: 695_00,
  },
  {
    it: 'an advance that was paid, which isn’t a discount',
    text: `
          PALM GROVE BANQUETS
 Sr  Particulars                  Qty       Rate       Amount
 1   VEG BUFFET DINNER            250     500.00  1,25,000.00
 2   MINERAL WATER 500ML          300      10.00     3,000.00
 Total                                            1,28,000.00
 CGST 9%                                            11,520.00
 SGST 9%                                            11,520.00
 Grand Total                                  Rs. 1,51,040.00
 Less : Advance Received                            50,000.00
 Balance Due                                      1,01,040.00
`,
    place: 'Palm Grove Banquets',
    items: [
      ['Veg Buffet Dinner', 250, 125000_00],
      ['Mineral Water 500Ml', 300, 3000_00],
    ],
    charges: [['GST 18%', 23040_00]],
    total: 151040_00,
  },
  {
    it: 'numbers down the side, names under themselves, and what the kitchen was told',
    text: `
         THE BRICK TANDOOR
 No.Item          Qty.  Price Amount
 1 Drinking          1  20.00  20.00
   Water
 2 Chicken           1 220.00 220.00
   Lollipop
   Tossed [10
   Pcs]
 3 Chilli Chicken    1 190.00 190.00
   [8 Pcs]
   * less spicy
 4 CHicken           1 170.00 170.00
   Chaap
 5 Vegetable Fried   2  85.00 170.00
   Rice
 Total                        770.00
`,
    place: 'The Brick Tandoor',
    items: [
      ['Drinking Water', 1, 20_00],
      ['Chicken Lollipop Tossed [10 Pcs]', 1, 220_00],
      ['Chilli Chicken [8 Pcs]', 1, 190_00],
      ['CHicken Chaap', 1, 170_00],
      ['Vegetable Fried Rice', 2, 170_00],
    ],
    charges: [],
    total: 770_00,
  },
  {
    it: 'dishes with a word in their names that means something else on a bill',
    text: `
          MIDNIGHT DINER
 Item                    Qty   Rate   Amount
 Date Shake                2    120      240
 Tender Coconut            1     60       60
 Special Offer Thali       1    199      199
 Grand Thali               1    250      250
 Captain Morgan 60ml       1    300      300
 Total                                  1049
`,
    place: 'Midnight Diner',
    items: [
      ['Date Shake', 2, 240_00],
      ['Tender Coconut', 1, 60_00],
      ['Special Offer Thali', 1, 199_00],
      ['Grand Thali', 1, 250_00],
      ['Captain Morgan 60ml', 1, 300_00],
    ],
    charges: [],
    total: 1049_00,
  },
];

const billOf = ({ place, items, charges, total, taxInside }: Sample): Bill => ({
  place,
  items: items.map(([name, quantity, price]) => ({ name, quantity, price })),
  charges: charges.map(([label, amount]) => ({ label, amount })),
  total,
  taxInside: taxInside ?? false,
});

const read = (text: string, how?: Parameters<typeof typedBill>[1]) => readBill([typedBill(text, how)]);
/** Only what can be wrong in the tests of one thing going wrong. */
const said = (bill: Bill) => ({ items: bill.items.map((i) => [i.name, i.quantity, i.price]), charges: bill.charges.map((c) => [c.label, c.amount]), total: bill.total });

describe('a bill with', () => {
  for (const sample of BILLS) it(sample.it, () => expect(read(sample.text)).toEqual(billOf(sample)));
});

describe('the same bills', () => {
  const ways: Array<[string, Parameters<typeof typedBill>[1]]> = [
    ['when the reader gives whole rows', { gap: 99 }],
    ['when it gives single words', { gap: 1 }],
    ['when the picture leans to the right', { lean: 0.03 }],
    ['when it leans to the left', { lean: -0.05 }],
    ['when it was taken from above', { lean: 0.03, fan: 0.05 }],
    ['when it was taken from below', { lean: 0.03, fan: -0.05 }],
    ['when it was taken from close by', { fan: 0.15 }],
    ['when the paper sags in the middle', { curl: 20 }],
    ['when it bulges', { curl: -16 }],
    ['when it does both, and isn’t straight', { lean: -0.02, fan: 0.04, curl: 12 }],
  ];
  for (const [way, how] of ways) {
    it(way, () => {
      for (const sample of BILLS) expect(read(sample.text, how), sample.it).toEqual(billOf(sample));
    });
  }

  it('when it leans too far both ways to be made level, and each row has to be followed across it', () => {
    const sample = BILLS[5]!;
    for (const fan of [0.25, -0.25]) expect(read(sample.text, { fan }), `${sample.it}, ${fan}`).toEqual(billOf(sample));
  });
});

const DINNER = `
          THE BLUE TAMARIND
 Item             Qty    Rate   Amount
 Veg Pulao          1  180.00   180.00
 Dal Fry            2  140.00   280.00
 Roti               6   15.00    90.00
 Sub Total                      550.00
 CGST 2.5%                       13.75
 SGST 2.5%                       13.75
 Total                          577.50
`;
const RIGHT = {
  items: [
    ['Veg Pulao', 1, 180_00],
    ['Dal Fry', 2, 280_00],
    ['Roti', 6, 90_00],
  ],
  charges: [['GST 5%', 27_50]],
  total: 577_50,
};

describe('a figure that was read wrong', () => {
  it('is put right by the others on its row', () => {
    expect(said(read(DINNER.replace('280.00', '230.00')))).toEqual(RIGHT);
  });

  it('is put right when what comes back is no number at all', () => {
    expect(said(read(DINNER.replace('280.00', '2:80.0')))).toEqual(RIGHT);
  });

  it('is the other half’s, when it’s the last digit of CGST or SGST', () => {
    const text = '\n  TWO KETTLES\n Misal Pav       455.00\n Kokum Soda      490.00\n Sub Total       945.00\n CGST             23.63\n SGST             23.6Šś\n Total           992.26\n';
    expect(said(read(text))).toMatchObject({ charges: [['GST 5%', 47_26]], total: 992_26 });
  });

  it('is read through what a slashed zero comes back as', () => {
    expect(said(read(DINNER.replace('280.00', '280.0Šś').replace('90.00', '90.00v').replace('577.50', '577.5îŚ')))).toEqual(RIGHT);
  });

  it('is put right when the rupee sign was taken for a digit', () => {
    const text = `
          TWO KETTLES
 Misal Pav         ₹120.00
 Kokum Soda        7180.00
 Total             ₹300.00
`;
    expect(said(read(text))).toEqual({
      items: [
        ['Misal Pav', 1, 120_00],
        ['Kokum Soda', 1, 180_00],
      ],
      charges: [],
      total: 300_00,
    });
  });
});

describe('a rupee sign taken for the same digit all down the bill', () => {
  const marked = `
          CORNER ROASTERS
 2  Flat White           7440.00
 1  Avocado Toast        7365.00
 1  Poached Egg           770.00
 Subtotal                7875.00
 CGST (2.5%)              721.88
 SGST (2.5%)              721.88
 Total                   7918.76
`;

  it('is taken off all of them, when that makes it add up', () => {
    expect(said(read(marked))).toEqual({
      items: [
        ['Flat White', 2, 440_00],
        ['Avocado Toast', 1, 365_00],
        ['Poached Egg', 1, 70_00],
      ],
      charges: [['GST 5%', 43_76]],
      total: 918_76,
    });
  });

  it('is left where it is when that wouldn’t', () => {
    expect(read(marked.replace('7365', '7395')).items.map((i) => i.price)).toEqual([7440_00, 7395_00, 770_00]);
  });

  it('is left where it is when an item would be lost to it', () => {
    // Without the sevens, the last of them is what the others come to.
    const text = '\n  CLOVE CORNER\n 40 Lunch          7100.00\n 40 Dinner         7200.00\n Hall              7300.00\n';
    expect(read(text).items.map((i) => i.price)).toEqual([7100_00, 7200_00, 7300_00]);
  });
});

describe('a rupee sign taken for something else each time', () => {
  // As a reader that doesn't know the sign gives it back: a digit here, a stray mark there.
  const mixed = `
          CORNER ROASTERS
 Flat White              7280.00
 Bread Pudding           R160.00
 Poached Egg              290.00
 Avocado Toast           2450.00
 Banana Loaf             ·375.00
 Subtotal               X1,355.00
 CGST (2.5%)              233.88
 SGST (2.5%)              ₴33.88
 Total                  21,422.76
`;
  const right = {
    items: [
      ['Flat White', 1, 280_00],
      ['Bread Pudding', 1, 160_00],
      ['Poached Egg', 1, 90_00],
      ['Avocado Toast', 1, 450_00],
      ['Banana Loaf', 1, 375_00],
    ],
    charges: [['GST 5%', 67_76]],
    total: 1422_76,
  };

  it('is taken off all of them', () => {
    expect(said(read(mixed))).toEqual(right);
  });

  it('is taken off when a slashed zero hides the end of it', () => {
    const text = mixed.replace('CGST (2.5%)              233.88', 'CGST                    233.8îŚ').replace('SGST (2.5%)', 'SGST       ');
    expect(said(read(text))).toEqual(right);
  });

  it('is taken off though the bill doesn’t add up, as the marks say there’s a sign there', () => {
    expect(said(read(mixed.replace(/ Banana.*\n/, '')))).toEqual({ ...right, items: right.items.slice(0, 4) });
  });

  it('leaves a digit that is one, when that makes it add up', () => {
    // Two thousand four hundred and fifty, with nothing before it.
    const text = mixed.replace('R160.00', '7160.00').replace('X1,355.00', 'X3,355.00').replace('233.88', '283.88').replace('₴33.88', '₴83.88').replace('21,422.76', '·3,522.76');
    expect(read(text).items.map((i) => i.price)).toEqual([280_00, 160_00, 90_00, 2450_00, 375_00]);
    expect(read(text)).toMatchObject({ charges: [{ label: 'GST 5%', amount: 167_76 }], total: 3522_76 });
  });

  it('is left alone for one stray mark', () => {
    const text = '\n  TWO KETTLES\n Party Platter      2280.00\n Misal Pav          ·160.00\n Kokum Soda           90.00\n';
    expect(read(text).items.map((i) => i.price)).toEqual([2280_00, 160_00, 90_00]);
  });
});

/** Google's reader doesn't know the sign, so on a screen of an app's order it's missing, or a digit, or a letter. */
describe('an app’s order, with its rupee signs read as other things', () => {
  const order = (...amounts: string[]) => {
    const names = ['Masala Dosa x 2', 'Paneer Butter Masala x 1', 'Butter Naan x 4', 'Item total', 'Delivery fee', 'Taxes', 'To pay'];
    return `\n${names.map((name, i) => name.padEnd(30) + amounts[i]).join('\n')}\n`;
  };
  const right = {
    items: [
      ['Masala Dosa', 2, 240_00],
      ['Paneer Butter Masala', 1, 265_00],
      ['Butter Naan', 4, 160_00],
    ],
    charges: [
      ['Delivery fee', 29_00],
      ['GST', 34_00],
    ],
    total: 728_00,
  };

  it('has them all back when the sums say which', () => {
    for (const text of [
      order('₹240', '₹265', '₹160', '₹665', '₹29', '₹34', '₹728'),
      order('240', '7265', '160', '7665', '29', '34', '7728'),
      order('7240', '265', '160', '665', '729', '34', '728'),
      order('T240', '265', 'Z160', 'T665', '29', '34', '728'),
      order('7240', '7265', '7160', '7665', '729', '734', '7728'),
    ]) {
      expect(said(read(text)), text).toEqual(right);
    }
  });

  it('leaves a 7 that’s a digit', () => {
    const { items, total } = read(order('₹240', '₹7265', '₹160', '₹7665', '₹29', '₹34', '₹7728'));
    expect([items.map((i) => i.price), total]).toEqual([[240_00, 7265_00, 160_00], 7728_00]);
  });

  it('leaves them as they were read when nothing adds up either way', () => {
    const { items, total } = read(order('7240', '265', '160', '905', '29', '34', '990'));
    expect([items.map((i) => i.price), total]).toEqual([[7240_00, 265_00, 160_00], 990_00]);
  });

  it('has how many from the row under each name, beside how much there is in one', () => {
    const text = `
Fresh Tomato
500 g x 2                    ₹60
Amul Taaza Milk
1 l x 3                      ₹210
Item total                   ₹270
Handling charge              ₹5
Grand total                  ₹275
`;
    expect(said(read(text))).toEqual({
      items: [
        ['Fresh Tomato', 2, 60_00],
        ['Amul Taaza Milk', 3, 210_00],
      ],
      charges: [['Handling charge', 5_00]],
      total: 275_00,
    });
  });
});

describe('GST that was read wrong', () => {
  const text = (gst: string, total: string) => `
          CLOVE CORNER
 Kathal Biryani            260.00
 Tandoori Roti             140.00
 Sub Total                 400.00
 Service Charge 10%         40.00
 CGST 2.5%                 ${gst}
 SGST 2.5%                 ${gst}
 Total                     ${total}
`;

  it('is what its percent comes to, on the items and the service charge', () => {
    expect(said(read(text('91.00', '462.00')))).toMatchObject({ charges: [['Service charge 10%', 40_00], ['GST 5%', 22_00]], total: 462_00 });
  });

  it('or on the items alone, when that’s what the total says', () => {
    expect(said(read(text('90.00', '460.00')))).toMatchObject({ charges: [['Service charge 10%', 40_00], ['GST 5%', 20_00]], total: 460_00 });
  });
});

describe('a total that was read wrong', () => {
  it('is what the rest comes to, when the items come to the subtotal and the tax is right', () => {
    for (const wrong of ['57.50', '877.50', '7577.50', '5771.50', '12.50']) expect(said(read(DINNER.replace('577.50', wrong))), wrong).toEqual(RIGHT);
  });

  it('is what was paid, when that’s what the rest comes to', () => {
    const text = DINNER.replace(/ Sub Total.*\n/, '').replace('577.50\n', '511.00\n Paid by UPI                    577.50\n');
    expect(said(read(text))).toEqual(RIGHT);
  });

  it('gets its first digit back', () => {
    const text = '\n  TWO KETTLES\n Irani Chai      3    90.00\n Mawa Cake       2    90.00\n Bun Maska       4   260.00\n Total                40.00\n';
    expect(read(text).total).toBe(440_00);
  });

  it('is put right when it’s less than the items alone, with nothing taken off them', () => {
    // Two kinds of tax, each on its own part of the bill, so what they come to doesn't say.
    const bar = '\n  CLOVE CORNER\n Fish Fingers          520.00\n Dark Rum              480.00\n Sub Total            1000.00\n CGST 2.5%              13.00\n SGST 2.5%              13.00\n VAT 10%                48.00\n Total Due             318.00\n';
    expect(read(bar).total).toBe(1074_00);
    // With a discount it could be so.
    expect(read(bar.replace(' CGST', ' Discount              700.00\n CGST')).total).toBe(318_00);
  });

  it('is told by what it comes to, when its name is cut off', () => {
    const cut = '\n  TWO KETTLES\n Misal Pav       120.00\n Kokum Soda      180.00\n Sub Total       300.00\n CGST              7.50\n SGST              7.50\n otl             315.00\n Uisa            315.00\n';
    expect(said(read(cut))).toEqual({
      items: [
        ['Misal Pav', 1, 120_00],
        ['Kokum Soda', 1, 180_00],
      ],
      charges: [['GST 5%', 15_00]],
      total: 315_00,
    });
    // One that comes to something else isn't, and it's too much to be a fee.
    expect(said(read(cut.replace(/315/g, '775')))).toMatchObject({ charges: [['GST 5%', 15_00]], total: null });
  });

  it('or a subtotal takes nothing with it when it can’t be read at all', () => {
    // "Item Total" is what two columns can be called, too.
    const text = (sum: string) => `\n  TWO KETTLES\n 2 x Misal Pav     ₹240\n 1 x Kokum Soda     ₹60\n Item Total       ${sum}\n GST             ₹15.00\n Bill Total     ₹315.00\n`;
    const bill = said(read(text('₹300')));
    expect(bill.items).toHaveLength(2);
    for (const sum of ['R30ął', 'I~~', '    ']) expect(said(read(text(sum))), sum).toEqual(bill);
  });

  it('isn’t the subtotal, when it’s there and can’t be read', () => {
    const upside = DINNER.replace('577.50', "09'LLG");
    expect(said(read(upside))).toEqual({ ...RIGHT, total: null });
    // Nor does the tax then have to be in the prices, for that to be what it comes to.
    const twoRates = `
          CLOVE CORNER
 Dal Tadka                       480.00
 Jeera Rice                      500.00
 Cold Drink                      500.00
 Sub Total                      1480.00
 CGST 2.5% on 980.00              24.50
 SGST 2.5% on 980.00              24.50
 CGST 20% on 500.00              100.00
 SGST 20% on 500.00              100.00
 Total                          09'LLG
`;
    expect(read(twoRates)).toMatchObject({ charges: [{ label: 'GST', amount: 249_00 }], total: null, taxInside: false });
  });

  it('is left alone when it’s a row that’s missing', () => {
    const missing = DINNER.replace(/ Veg Pulao.*\n/, '');
    expect(read(missing).total).toBe(577_50);
    expect(read(missing.replace(/ Sub Total.*\n/, '')).total).toBe(577_50);
  });
});

describe('a round off', () => {
  const text = (total: string) => `\n  TWO KETTLES\n Misal Pav       120.40\n Kokum Soda      180.00\n Total           ${total}\n`;

  it('is what’s left over, though the bill doesn’t say so', () => {
    expect(said(read(text('300.00')))).toMatchObject({ charges: [['Round off', -40]], total: 300_00 });
    expect(said(read(text('301.00')))).toMatchObject({ charges: [['Round off', 60]], total: 301_00 });
  });

  it('is to the rupee, so a total with paise in it was misread', () => {
    expect(said(read(text('300.90')))).toMatchObject({ charges: [], total: 300_90 });
  });

  it('is less than a rupee', () => {
    expect(said(read(text('302.00')))).toMatchObject({ charges: [], total: 302_00 });
  });
});

describe('figures run together', () => {
  it('are taken apart', () => {
    // How many and what one costs, and what one costs and the amount.
    const text = DINNER.replace('2  140.00   280.00', '  2140.00   280.00').replace('1  180.00   180.00', '1  180.00180.00   ');
    expect(said(read(text))).toEqual(RIGHT);
  });

  it('are put together when large print came in pieces', () => {
    expect(said(read(DINNER.replace('577.50', '577 . 50')))).toEqual(RIGHT);
    expect(said(read(DINNER.replace('90.00', '90 00')))).toEqual(RIGHT);
  });
});

describe('how many', () => {
  it('comes from the price of one, when the digit that says it was missed', () => {
    expect(said(read(DINNER.replace(' 2  140', '    140').replace(' 6   15', '     15')))).toEqual(RIGHT);
  });

  it('isn’t what the GST on a row goes into its amount', () => {
    // 151.20 is 42 times 3.60, as anything is with CGST at 2.5% on it. It's 160.00 that says it's four of them.
    const table = (roti: string) => `
          CLOVE CORNER
 Item             Qty     Rate    Gross     Disc  Taxable    CGST    SGST     Total
 Kathal Biryani     1   260.00   260.00    26.00   234.00    5.85    5.85    245.70
 Tandoori Roti   ${roti}
 Total                                                                       396.90
`;
    const items = (roti: string) => said(read(table(roti))).items;
    expect(items('        40.00   160.00    16.00   144.00    3.60    3.60    151.20')).toEqual([
      ['Kathal Biryani', 1, 245_70],
      ['Tandoori Roti', 4, 151_20],
    ]);
    expect(items('                                            3.60    3.60    151.20')).toEqual([
      ['Kathal Biryani', 1, 245_70],
      ['Tandoori Roti', 1, 151_20],
    ]);
  });

  it('is known with a mark before it that looks like a minus', () => {
    expect(said(read(DINNER.replace(' 1  180.00', '-1  180.00')))).toEqual(RIGHT);
    // Where what one costs could be how many there are, too.
    expect(said(read(DINNER.replace(' 6   15.00', '-6   15.00')))).toEqual(RIGHT);
  });

  it('isn’t the price of one, on a bill that doesn’t name its columns', () => {
    const { items } = said(read('\n  TWO KETTLES\n Chaas              25      75\n Lassi        3     40     120\n Total                    195\n'));
    expect(items).toEqual([
      ['Chaas', 3, 75_00],
      ['Lassi', 3, 120_00],
    ]);
  });

  it('isn’t a number that’s part of the name', () => {
    const { items } = said(read('\n  TWO KETTLES\n Item       Qty   Amount\n 7 Up         2    80.00\n Chicken 65   1   260.00\n Total             340.00\n'));
    expect(items).toEqual([
      ['7 Up', 2, 80_00],
      ['Chicken 65', 1, 260_00],
    ]);
  });
});

describe('a row that was missed', () => {
  it('leaves what’s there as it was read, with the bill’s own total and tax', () => {
    const missing = DINNER.replace(/ Dal Fry.*\n/, '');
    expect(said(read(missing))).toEqual({ ...RIGHT, items: [RIGHT.items[0], RIGHT.items[2]] });
  });

  it('is no reason to put prices beside the wrong names, on a page that leans', () => {
    // As the picture has it, every price is as far down as the name under its own. And nothing adds up, to say which is right.
    const text = '\n  TWO KETTLES\n Misal Pav                       120.00\n Kokum Soda                       60.00\n Sub Total                       260.00\n CGST                             13.00\n SGST                             13.00\n Total                           286.00\n';
    for (const lean of [-0.09, -0.17]) {
      expect(said(readBill([typedBill(text, { lean })])), String(lean)).toEqual({
        items: [
          ['Misal Pav', 1, 120_00],
          ['Kokum Soda', 1, 60_00],
        ],
        charges: [['GST', 26_00]],
        total: 286_00,
      });
    }
  });

  it('doesn’t put tax on top of prices that have it in them', () => {
    const text = `
          CLOVE CORNER
 Item             Qty    Rate   Amount
 Shawarma Roll      1  120.00   120.00
 Total                          300.00
 Taxable Value                  285.71
 CGST 2.5%                        7.14
 SGST 2.5%                        7.14
`;
    expect(read(text)).toMatchObject({ charges: [], total: 300_00, taxInside: true });
  });
});

describe('a row with a minus before its amount', () => {
  const text = (off: string, total: string) => `\n  TWO KETTLES\n Misal Pav        120\n Kokum Soda       181\n ${off}\n Total            ${total}\n`;
  const items = [
    ['Misal Pav', 1, 120_00],
    ['Kokum Soda', 1, 181_00],
  ];

  it('is taken off, whatever it’s called', () => {
    for (const minus of ['-50', '-₹50', '−50', '–50', '(50.00)']) {
      expect(said(read(text(`Happy Hour${minus.padStart(10)}`, '251'))), minus).toEqual({ items, charges: [['Happy Hour', -50_00]], total: 251_00 });
    }
    expect(said(read(text('Round Off         -1', '300')))).toEqual({ items, charges: [['Round off', -1_00]], total: 300_00 });
  });

  it('is taken off when nothing says what it comes to', () => {
    expect(said(read(text('Happy Hour       -50', '').replace(/ Total.*\n/, '')))).toEqual({ items, charges: [['Happy Hour', -50_00]], total: null });
  });

  it('is an item when it’s only a dash', () => {
    const three = [...items, ['Irani Chai', 1, 50_00]];
    // As the total says, or as they're all written.
    expect(said(read(text('Irani Chai       -50', '351')))).toEqual({ items: three, charges: [], total: 351_00 });
    expect(said(read(text('Irani Chai       -50', '').replace(/ Total.*\n/, '').replace('120', '-120').replace('181', '-181')))).toEqual({ items: three, charges: [], total: null });
  });
});

describe('labels with a letter wrong', () => {
  it('are known all the same', () => {
    const text = DINNER.replace('CGST', 'CeST').replace('\n Total', '\n Round Oft                         0.50\n lotal').replace('577.50', '578.00');
    expect(said(read(text))).toEqual({ ...RIGHT, charges: [...RIGHT.charges, ['Round off', 50]], total: 578_00 });
    expect(said(read(text.replace('Round Oft', 'Round ff ')))).toEqual({ ...RIGHT, charges: [...RIGHT.charges, ['Round off', 50]], total: 578_00 });
  });

  it('and one that came back in another alphabet', () => {
    expect(said(read(DINNER.replace('\n Total', '\n Тоtаl').replace('Roti', 'Rоti')))).toEqual(RIGHT);
  });

  it('and a figure with a letter of one that looks like a digit', () => {
    const text = '\n  TWO KETTLES\n Misal Pav       1З0.00\n Kokum Soda      200.00\n Total           З30.00\n';
    expect(said(read(text))).toEqual({
      items: [
        ['Misal Pav', 1, 130_00],
        ['Kokum Soda', 1, 200_00],
      ],
      charges: [],
      total: 330_00,
    });
  });
});

describe('a name', () => {
  const names = (text: string) => read(text).items.map((i) => [i.name, i.quantity]);

  it('can start with a number, or end in one', () => {
    const text = `
Item              Qty     Amount
7 Up               2       80.00
Chicken 65         1      240.00
8 PM Large         1      300.00
Total                     620.00
`;
    expect(names(text)).toEqual([['7 Up', 2], ['Chicken 65', 1], ['8 PM Large', 1]]);
  });

  it('keeps a half or a quarter, which is no date', () => {
    expect(names('\nTandoori Chicken 1/2       1      280.00\nMutton Handi 3/4           1      450.00\nTotal                              730.00\n')).toEqual([
      ['Tandoori Chicken 1/2', 1],
      ['Mutton Handi 3/4', 1],
    ]);
  });

  it('loses the date before it, and the veg mark that came back as a letter', () => {
    expect(names('\n12/10/2026 Room Service           450.00\n12/10/2026 Laundry                200.00\nTotal                             650.00\n')).toEqual([
      ['Room Service', 1],
      ['Laundry', 1],
    ]);
    expect(names('\nO Paneer Tikka             1      280.00\nO Dal Makhani              1      250.00\nTotal                              530.00\n')).toEqual([
      ['Paneer Tikka', 1],
      ['Dal Makhani', 1],
    ]);
  });

  it('is taken from how many, when they’re run together', () => {
    expect(names('\n4xldli                       ₹200\nFriesx2                      ₹180\nlx Cola                      ₹40\nTotal                        ₹420\n')).toEqual([
      ['Idli', 4],
      ['Fries', 2],
      ['Cola', 1],
    ]);
  });

  it('can have a word in it that means something else, when the bill adds up with it', () => {
    const text = '\nVeg Thali            1     200.00\nDate Shake           1     120.00\nWelcome Drink        1     160.00\nTotal                      480.00\n';
    expect(names(text)).toEqual([['Veg Thali', 1], ['Date Shake', 1], ['Welcome Drink', 1]]);
  });
});

describe('what’s at the end of a row', () => {
  it('is passed over when it’s only which tax it’s in', () => {
    const text = '\nShampoo                           180.00 A\nBread                              45.00 B\nTotal                             225.00\n';
    expect(said(read(text))).toEqual({ items: [['Shampoo', 1, 180_00], ['Bread', 1, 45_00]], charges: [], total: 225_00 });
    expect(read(text.replace(/ [AB]\n/g, ' Dr\n')).items.map((i) => i.price)).toEqual([180_00, 45_00]);
  });

  it('is what it comes to with its own GST, when that’s named on it', () => {
    const text = `
Item       Qty   Rate     Amount
Kettle      1   846.61  9% CGST 76.19  9% SGST 76.20   999.00
Mug         2   100.00  6% CGST 12.00  6% SGST 12.00   224.00
Total                                      1223.00
`;
    expect(said(read(text))).toEqual({ items: [['Kettle', 1, 999_00], ['Mug', 2, 224_00]], charges: [], total: 1223_00 });
  });
});

describe('what’s taken off', () => {
  it('is known by what the bill comes to, when its name doesn’t say', () => {
    const beer = '\nBeer                 4    1400.00\nPeanuts              1     150.00\nSub Total                 1550.00\nHappy Hours                700.00\nTotal                      850.00\n';
    expect(said(read(beer))).toMatchObject({ charges: [['Happy Hours', -700_00]], total: 850_00 });
    const shirt = '\nShirt                1    1400.00\nSub Total                 1400.00\nGift card                  250.00\nTotal                     1150.00\n';
    expect(said(read(shirt))).toMatchObject({ charges: [['Gift card', -250_00]], total: 1150_00 });
  });

  it('is taken off once, when it’s summed up under itself', () => {
    const text = '\nShirt                     1000.00\nJeans                     2000.00\nDiscount                   100.00\nDiscount                   200.00\nTotal discount             300.00\nTotal                     2700.00\n';
    expect(said(read(text))).toMatchObject({ charges: [['Discount', -100_00], ['Discount', -200_00]], total: 2700_00 });
  });
});

describe('what isn’t a bill of items', () => {
  it('is only a total, on a card slip', () => {
    const slip = '\n  LAKESIDE FUELS\n Station Road, Bengaluru\n Date: 12/10/2026   Time: 08:15\n TOTAL                 1000.00\n';
    expect(read(slip)).toEqual({ place: 'Lakeside Fuels', items: [], charges: [], total: 1000_00, taxInside: false });
  });

  it('is nothing, for a page with nothing on it', () => {
    expect(readBill([{ lines: [] }])).toEqual({ place: null, items: [], charges: [], total: null, taxInside: false });
    expect(readBill([])).toEqual({ place: null, items: [], charges: [], total: null, taxInside: false });
  });

  // Any picture can be shared with the app. These have rows that end in a number too.
  it('is nothing, for a chat, a visiting card or a boarding pass', () => {
    const chat = '\n  Goa Trip 2026\n Asha: reached hotel?            9:41 PM\n Bob: 1200 i think               9:44 PM\n Carl: i owe 300 then            9:45 PM\n';
    const card = '\n  LAMP AND WIRE\n Shop No. 14, Mill Road\n Sector 21, Pune 411044\n Mob: 90000 00001\n 90000 00002\n';
    const pass = '\n  BOARDING PASS\n BLR  to  GOI\n Flight 6E 0000   Date 24DEC   Seq 0043\n Gate 14   Boarding Time 0535   Seat 12C\n';
    for (const text of [chat, card, pass]) expect(read(text), text).toEqual({ place: null, items: [], charges: [], total: null, taxInside: false });
  });

  it('is what was paid, for a payment that went through', () => {
    const sent = '\n Transaction Successful\n 01:42 PM on 22 Dec 2026\n Paid to\n Lakeside Mess              ₹1,250\n Transaction ID\n T0000000000000000001\n Debited from\n XXXXXX0001                 ₹1,250\n';
    const large = '\n     To Lakeside Mess\n     +91 90000 00001\n         ₹450\n    Lunch today\n State Bank 0001\n UPI transaction ID\n 000000000001\n';
    expect(read(sent)).toEqual({ place: null, items: [], charges: [], total: 1250_00, taxInside: false });
    expect(read(large)).toEqual({ place: null, items: [], charges: [], total: 450_00, taxInside: false });
  });

  it('is what’s on it all the same, for a menu, or a bill whose total couldn’t be read', () => {
    const menu = '\n  TWO KETTLES\n Idli (2 pcs)               40\n Vada (2 pcs)               50\n Masala Dosa                90\n Onion Uttapam             100\n';
    expect(read(menu).items.map((i) => [i.name, i.price])).toEqual([
      ['Idli (2 pcs)', 40_00],
      ['Vada (2 pcs)', 50_00],
      ['Masala Dosa', 90_00],
      ['Onion Uttapam', 100_00],
    ]);
    expect(said(read('\n  TWO KETTLES\n Mawa Cake      90\n Total         ДДГ\n'))).toEqual({ items: [['Mawa Cake', 1, 90_00]], charges: [], total: null });
    expect(said(read('\n  TWO KETTLES\n Mawa Cake   2   45   90\n'))).toEqual({ items: [['Mawa Cake', 2, 90_00]], charges: [], total: null });
  });

  it('doesn’t take the address for something they had', () => {
    const { items } = read('\n  TWO KETTLES\n Lake View, New Delhi 110016\n Coffee       35.00\n Tea          20.00\n Total        55.00\n');
    expect(items.map((i) => i.name)).toEqual(['Coffee', 'Tea']);
  });

  it('or what’s said of the order over it', () => {
    const { items } = read('\n  TWO KETTLES\n Order: Second Floor    19\n Coffee              35.00\n Tea                 20.00\n Total               55.00\n');
    expect(items.map((i) => i.name)).toEqual(['Coffee', 'Tea']);
  });
});

describe('a bill in more than one picture', () => {
  const rows = DINNER.split('\n');
  const pages = (...parts: string[][]) => parts.map((part) => typedBill(part.join('\n')));
  const LONG = `
          CLOVE CORNER
 Item             Qty    Rate   Amount
 Shawarma Roll      1  120.00   120.00
 Falafel Plate      2  180.00   360.00
 Hummus             1  150.00   150.00
 Pita Basket        3   40.00   120.00
 Mint Lemonade      4   60.00   240.00
 Baklava            2   95.00   190.00
 Sub Total                     1180.00
 CGST 2.5%                       29.50
 SGST 2.5%                       29.50
 Total                         1239.00
`.split('\n');
  const whole = said(readBill(pages(LONG)));

  it('is read as one', () => {
    expect(said(readBill(pages(rows.slice(0, 5), rows.slice(5))))).toEqual(RIGHT);
  });

  it('isn’t counted twice when both have the whole of it', () => {
    expect(readBills(pages(rows, rows)).map(said)).toEqual([RIGHT]);
    // Or when it's the shop's copy and theirs on the one paper.
    expect(said(readBill(pages([...rows, ...rows])))).toEqual(RIGHT);
  });

  it('has the rows that are on two of them once', () => {
    expect(whole.items).toHaveLength(6);
    for (const shared of [1, 2, 3]) expect(readBills(pages(LONG.slice(0, 7), LONG.slice(7 - shared))).map(said), String(shared)).toEqual([whole]);
  });

  it('can have them in any order', () => {
    const [top, middle, foot] = [LONG.slice(0, 5), LONG.slice(5, 8), LONG.slice(8)];
    for (const order of [[top, middle, foot], [middle, top, foot], [foot, middle, top], [foot, top, middle]]) expect(said(readBill(pages(...order))), JSON.stringify(order)).toEqual(whole);
  });

  it('or they’re a bill each, whichever of them is in two', () => {
    expect(readBills(pages(LONG, rows)).map(said)).toEqual([whole, RIGHT]);
    expect(readBills(pages(LONG.slice(0, 6), LONG.slice(6), rows)).map(said)).toEqual([whole, RIGHT]);
    expect(readBills(pages(rows, LONG.slice(0, 6), LONG.slice(6))).map(said)).toEqual([RIGHT, whole]);
    // The last picture of a long one has only its sums.
    expect(readBills(pages(rows, LONG.slice(0, 9), LONG.slice(9))).map(said)).toEqual([RIGHT, whole]);
  });

  it('or one that adds up, and one with a row that was missed', () => {
    const missed = LONG.filter((r) => !/Hummus/.test(r));
    const both = readBills(pages(rows, missed));
    expect(both.map((b) => b.items.length)).toEqual([RIGHT.items.length, 5]);
    expect(both[1]!.total).toBe(1239_00);
  });

  it('or a bill each, in whichever order they come, with one put right on the way', () => {
    // It comes to 20 paise more than its items do, and nothing on it says why.
    const near = ['', '   TWO KETTLES', ' Coffee       35.00', ' Bun Maska    45.40', ' Vada Pav     25.40', ' Total       106.00'];
    const want = said(readBill(pages(near)));
    expect(want).toEqual({ items: [['Coffee', 1, 35_00], ['Bun Maska', 1, 45_40], ['Vada Pav', 1, 25_40]], charges: [['Round off', 20]], total: 106_00 });
    expect(readBills(pages(near, rows)).map(said)).toEqual([want, RIGHT]);
    expect(readBills(pages(rows, near)).map(said)).toEqual([RIGHT, want]);
    expect(readBills(pages(LONG, near, rows)).map(said)).toEqual([whole, want, RIGHT]);
    // Both of them like that, too.
    const other = ['', '   LAKE CAFE', ' Lassi        60.30', ' Poha         41.50', ' Total       102.00'];
    expect(readBills(pages(near, other)).map((b) => b.total)).toEqual([106_00, 102_00]);
    expect(readBills(pages(other, near)).map((b) => b.total)).toEqual([102_00, 106_00]);
  });

  it('or a bill each, the second with a digit of its total lost', () => {
    const first = ['', '   KADHAI CORNER', ' Item             Qty.   Price   Amount', ' Dal Makhani        1   285.00   285.00', ' Garlic Naan        3    75.00   225.00', ' Sweet Lassi        2    95.50   191.00', ' Sub Total                       701.00', ' CGST 2.5%                        17.53', ' SGST 2.5%                        17.53', ' Round off                        -0.06', ' Grand Total                     736.00'];
    const lost = ['', '   LAKE CAFE', ' Item          Qty   Rate     Amt', ' Idli Vada       2  60.00  120.00', ' Masala Dosa     2  85.00  170.00', ' Rava Dosa       1  95.00   95.00', ' Kesari Bath     1  45.00   45.00', ' Sub Total :             430.00', ' CGST 2.5% :              10.75', ' SGST 2.5% :              10.75', ' TOTAL: 41.50'];
    const [one, other] = [first, lost].map((b) => said(readBill(pages(b))));
    expect([one!.total, other!.total]).toEqual([736_00, 451_50]);
    expect(readBills(pages(first, lost)).map(said)).toEqual([one, other]);
    expect(readBills(pages(lost, first)).map(said)).toEqual([other, one]);
    // Or with the total cut off.
    expect(readBills(pages(first, lost.slice(0, 7))).map((b) => [b.items.length, b.total])).toEqual([[3, 736_00], [4, null]]);
  });

  it('or a bill each, all of them long', () => {
    const long = (place: string, each: number) => ['', `   ${place}`, ...Array.from({ length: 95 }, (_, n) => ` Item ${String.fromCharCode(65 + (n % 26), 97 + ((n * 7) % 26), 97 + ((n * 3) % 26))}`.padEnd(24) + `${each + n}.00`.padStart(10)), ` Total`.padEnd(24) + `${95 * each + (95 * 94) / 2}.00`.padStart(10)];
    const three = [long('LAKE STORES', 20), long('HILL STORES', 150), long('TOWN STORES', 400)];
    expect(readBills(pages(...three)).map((b) => [b.items.length, b.total])).toEqual([20, 150, 400].map((each) => [95, (95 * each + (95 * 94) / 2) * 100]));
    // The sums under the first can close it, so that the pages add up as that one alone.
    const closed = [[...three[0]!.slice(0, -1), ' Sub Total'.padEnd(24) + '6365.00'.padStart(10), ' Round off'.padEnd(24) + '-0.06'.padStart(10), ' Grand Total'.padEnd(24) + '6364.94'.padStart(10)], three[1]!, three[2]!];
    expect(readBills(pages(...closed)).map((b) => b.total)).toEqual([6364_94, 18715_00, 42465_00]);
  });

  it('or a long one, with another between its two halves', () => {
    const near = ['', '   TWO KETTLES', ' Coffee       35.00', ' Bun Maska    45.00', ' Vada Pav     26.00', ' Total       106.00'];
    const other = said(readBill(pages(near)));
    const [top, foot] = [LONG.slice(0, 6), LONG.slice(6)];
    expect(readBills(pages(top, rows, foot)).map(said)).toEqual([whole, RIGHT]);
    expect(readBills(pages(foot, rows, top)).map(said)).toEqual([whole, RIGHT]);
    expect(readBills(pages(rows, foot, near, top)).map(said)).toEqual([RIGHT, whole, other]);
    // One row, and its sums in the next.
    const short = [['', '   LAKE CAFE', ' 2 Veg Club Sandwich     420.00'], [' Sub Total               420.00', ' Service Charge 10%       42.00', ' TOTAL                   462.00']];
    expect(readBills(pages(rows, ...short)).map((b) => [b.items.length, b.total])).toEqual([[RIGHT.items.length, RIGHT.total], [1, 462_00]]);
  });

  it('or two for the same things, or that come to the same', () => {
    const slip = (...prices: number[]) => ['', '   TWO KETTLES', ...['Coffee', 'Bun Maska', 'Vada Pav'].map((n, i) => ` ${n.padEnd(12)} ${prices[i]}.00`), ` Total        ${prices.reduce((a, b) => a + b)}.00`];
    expect(readBills(pages(slip(35, 45, 25), slip(70, 45, 25))).map((b) => b.total)).toEqual([105_00, 140_00]);
    const same = ['', '   LAKE CAFE', ' Lassi        60.00', ' Poha         45.00', ' Total       105.00'];
    expect(readBills(pages(slip(35, 45, 25), same)).map((b) => b.items.length)).toEqual([3, 2]);
  });

  it('or one that adds up, and one with its total cut off', () => {
    const cut = LONG.slice(0, 9);
    for (const order of [[rows, cut], [cut, rows]]) {
      const both = readBills(pages(...order));
      expect(both.map((b) => b.items.length).sort()).toEqual([RIGHT.items.length, 6].sort());
      expect(both.map((b) => b.total)).toContain(null);
    }
  });

  it('or the bill, and what the card said', () => {
    const slip = ['', 'HDFC BANK', 'SALE', 'TID 1234567', 'TOTAL   1239.00', 'THANK YOU'];
    expect(readBills(pages(LONG, slip)).map(said)).toEqual([whole]);
    expect(readBills(pages(slip, LONG)).map(said)).toEqual([whole]);
  });
});

it('has an answer for anything', () => {
  let seed = 7;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const words = ['Total', 'GST', '5%', '%', '2', '80.00', '₹', '7', 'x', 'Qty', 'Amount', 'Item', 'S.No.', 'Rate', '-', '0', '1:20', '996331', 'Round', 'off', 'Dosa', '((', '1,2,3', '0.00', '99999999999999999999', 'ąłŚ', 'Batch'];
  for (let n = 0; n < 150; n++) {
    const text = Array.from({ length: 1 + next(12) }, () => Array.from({ length: next(7) }, () => ' '.repeat(1 + next(9)) + words[next(words.length)]).join('')).join('\n');
    const bill = read(text);
    for (const amount of [...bill.items.map((i) => i.price), ...bill.charges.map((c) => c.amount), bill.total ?? 0]) expect(Number.isSafeInteger(amount), text).toBe(true);
    for (const item of bill.items) expect(item.quantity, text).toBeGreaterThan(0);
  }
});

/**
 * A bank's statement or a price list can be shared with the app as well. The phone can do nothing else while one
 * is read, so nothing here may try every way that hundreds of rows could be put right.
 */
it('is done in a moment with a page of hundreds of rows that doesn’t add up', () => {
  const row = (label: string, n: number) => label.padEnd(40) + `${((n * 7919) % 900) + 100}.00`.padStart(12);
  const rows = [
    ...Array.from({ length: 500 }, (_, n) => row(`Transfer ${'ABCDEFGHIJ'[n % 10]}`, n)),
    ...Array.from({ length: 20 }, (_, n) => row(n % 2 === 0 ? 'CGST 2.5%' : 'Service Charge', n)),
    ...Array.from({ length: 16 }, (_, n) => row(n % 2 === 0 ? 'Sub Total' : 'Total', n)),
  ];
  const text = rows.join('\n');
  const at = performance.now();
  expect(read(text).items).toHaveLength(500);
  expect(performance.now() - at).toBeLessThan(2_000);
});

it('is done in a moment with a few such pages too, in whichever order they are', () => {
  const page = (p: number) =>
    typedBill(Array.from({ length: 100 }, (_, n) => ['Steel pipe', 'Taxable Value', 'IGST 18%', 'Discount 10%', 'Total'][(n * 7 + p) % 5]!.padEnd(40) + `${((n * 7919 + p * 31) % 9000) + 100}.00`.padStart(12)).join('\n'));
  const at = performance.now();
  readBills([0, 1, 2, 3, 4].map(page));
  expect(performance.now() - at).toBeLessThan(4_000);
});
