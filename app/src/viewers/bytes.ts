/** Laying out bytes in rows of sixteen, and very large files in parts. */
export const ROW = 16;
/** A list much taller than this is taller than web views can draw. */
export const PART = 16 * 1024 * 1024;

export const partCount = (size: number) => Math.max(1, Math.ceil(size / PART));

export const hex = (value: number, digits: number) =>
  value.toString(16).toUpperCase().padStart(digits, "0");

export interface ByteRow {
  address: string;
  bytes: string;
  text: string;
}

export function byteRow(bytes: Uint8Array, position: number, digits: number): ByteRow {
  const values = Array.from(bytes, (byte) => hex(byte, 2));
  // A gap in the middle helps the eye to count.
  const halves = [values.slice(0, ROW / 2).join(" "), values.slice(ROW / 2).join(" ")];
  return {
    address: hex(position, digits),
    bytes: halves.join("  ").padEnd(ROW * 3),
    text: Array.from(bytes, (byte) =>
      byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : ".",
    ).join(""),
  };
}
