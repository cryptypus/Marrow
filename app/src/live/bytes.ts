/** Bytes as text, for messages to the Rust side. */

interface Modern {
  toBase64?: () => string;
}
interface ModernConstructor {
  fromBase64?: (text: string) => Uint8Array<ArrayBuffer>;
}

const PART = 0x80_00;

export function toBase64(bytes: Uint8Array): string {
  const modern = bytes as Modern;
  if (modern.toBase64) return modern.toBase64();
  let text = "";
  for (let start = 0; start < bytes.length; start += PART) {
    text += String.fromCharCode(...bytes.subarray(start, start + PART));
  }
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const modern = Uint8Array as ModernConstructor;
  if (modern.fromBase64) return modern.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
