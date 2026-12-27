/** Base64 of any bytes. In pieces, because a call can take only so many arguments. */
export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let start = 0; start < bytes.length; start += 8192) text += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(text);
}
export const textToBase64 = (text: string): string => toBase64(new TextEncoder().encode(text));
