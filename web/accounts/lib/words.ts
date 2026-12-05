// Amount in words, the Indian way (lakh, crore), as on the paper vouchers (the server writes the same when it saves)
const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const words = (n: number): string =>
  n < 20
    ? ONES[n]
    : n < 100
      ? TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '')
      : n < 1000
        ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + words(n % 100) : '')
        : n < 1e5
          ? words(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + words(n % 1000) : '')
          : n < 1e7
            ? words(Math.floor(n / 1e5)) + ' Lakh' + (n % 1e5 ? ' ' + words(n % 1e5) : '')
            : words(Math.floor(n / 1e7)) + ' Crore' + (n % 1e7 ? ' ' + words(n % 1e7) : '');
export const inWords = (amount: unknown) => {
  const a = Math.round(Number(amount || 0) * 100) / 100;
  if (!(a > 0)) return '';
  const rs = Math.floor(a),
    ps = Math.round((a - rs) * 100);
  return `${rs ? words(rs) + ' Rupees' : ''}${rs && ps ? ' and ' : ''}${ps ? words(ps) + ' Paise' : ''} Only`.trim();
};
