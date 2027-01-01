const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim());
function words(n: number): string {
  const parts: string[] = [];
  if (n >= 10000000) { parts.push(`${words(Math.floor(n / 10000000))} Crore`); n %= 10000000; }
  if (n >= 100000) { parts.push(`${two(Math.floor(n / 100000))} Lakh`); n %= 100000; }
  if (n >= 1000) { parts.push(`${two(Math.floor(n / 1000))} Thousand`); n %= 1000; }
  if (n >= 100) { parts.push(`${ONES[Math.floor(n / 100)]} Hundred`); n %= 100; }
  if (n) parts.push(two(n));
  return parts.join(' ');
}
export function amountInWords(amount: number) {
  const paise = Math.round(amount * 100);
  const r = Math.floor(paise / 100), p = paise % 100;
  return `Rupees ${words(r) || 'Zero'}${p ? ` and ${two(p)} Paise` : ''} Only`;
}
