/** A 90 s English talking-head script for the layered explainer asset-request tests (hand-written test fixture, modelled on the owner's reference topic: spotting an online shopping scam). */
const SCRIPT = `Last month I almost lost five thousand rupees to an online shop. I found a dress on Instagram and the page looked completely real.
I sent them a message asking about delivery and they replied in two minutes. They said the offer was only for today and I had to pay right now.
That was the first red flag. A real seller does not create fake urgency at nine at night.
Then they sent me a QR code for the payment. The QR said the business name, but when I scanned it in my bank app it showed a personal account.
That was red flag number two. Always check the name on the payment screen before you transfer anything.
So I asked for their phone number from the website. I called it three times and it was switched off every time.
Red flag number three. A business that cannot be reached is not a business.
I checked their reviews on Google and found other customers posting screenshots of orders that never arrived.
One person had paid twelve thousand rupees and the page blocked them right after the payment.
Before this, I trusted every page with nice photos. After this, I check three things every single time.
Check if they are rushing you. Check the name when you scan the QR. Check if their phone actually works.
Please share this with someone who shops online, because these pages are getting smarter every day.`;
export function script90sWords(): Array<{text: string; start: number; end: number}> {
  const tokens = SCRIPT.split(/\s+/).filter(Boolean);
  const step = 90 / tokens.length;
  return tokens.map((text, i) => ({text, start: +(i * step).toFixed(3), end: +((i + 1) * step - 0.04).toFixed(3)}));
}
