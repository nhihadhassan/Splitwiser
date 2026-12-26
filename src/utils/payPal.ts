const NAME = /^[A-Za-z0-9]{1,20}$/;

export const isPayPalName = (value: unknown): value is string => typeof value === "string" && NAME.test(value);

/** Takes a name or a pasted paypal.me address. null when it is neither, never a guess: a near miss is somebody else. */
export function payPalName(text: string): string | null {
  const link = /^(?:https?:\/\/)?(?:www\.)?(?:paypal\.me|paypal\.com\/paypalme)\/([^/?#]+)/i.exec(text.trim());
  const name = link ? link[1] : text.trim().replace(/^@/, "");
  return isPayPalName(name) ? name : null;
}

/** Opens PayPal with the amount filled in. Checked again here: what is stored could come from anywhere. */
export function payPalLink(name: string | undefined, cents: number, currency: string): string | null {
  if (!isPayPalName(name) || !Number.isSafeInteger(cents) || cents <= 0 || !/^[A-Z]{3}$/.test(currency)) return null;
  return `https://www.paypal.com/paypalme/${name}/${(cents / 100).toFixed(2)}${currency}`;
}
