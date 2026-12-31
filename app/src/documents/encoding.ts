/** Turning a file's bytes into text and back without losing any of them. */
export type Encoding = "utf8" | "utf8bom" | "utf16le" | "utf16be" | "windows1252";

export const ENCODING_NAMES: Record<Encoding, string> = {
  utf8: "UTF-8",
  utf8bom: "UTF-8 with BOM",
  utf16le: "UTF-16 LE",
  utf16be: "UTF-16 BE",
  windows1252: "Windows 1252",
};

export interface Decoded {
  text: string;
  encoding: Encoding;
}

const startsWith = (bytes: Uint8Array, ...start: number[]) =>
  start.every((byte, index) => bytes[index] === byte);

/** `undefined` for a file that is not text. */
export function decode(bytes: Uint8Array): Decoded | undefined {
  if (startsWith(bytes, 0xef, 0xbb, 0xbf)) {
    return { text: new TextDecoder().decode(bytes), encoding: "utf8bom" };
  }
  if (startsWith(bytes, 0xff, 0xfe)) {
    return { text: new TextDecoder("utf-16le").decode(bytes), encoding: "utf16le" };
  }
  if (startsWith(bytes, 0xfe, 0xff)) {
    return { text: new TextDecoder("utf-16be").decode(bytes), encoding: "utf16be" };
  }
  if (bytes.subarray(0, 8000).includes(0)) return undefined;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows1252" };
  }
}

/** Every character of Windows 1252 and its byte. */
const singleBytes = new Map(
  Array.from({ length: 256 }, (_, byte) => [
    new TextDecoder("windows-1252").decode(new Uint8Array([byte])),
    byte,
  ]),
);

export function encode(text: string, encoding: Encoding): Uint8Array {
  switch (encoding) {
    case "utf8":
      return new TextEncoder().encode(text);
    case "utf8bom":
      return new TextEncoder().encode(`\uFEFF${text}`);
    case "utf16le":
    case "utf16be": {
      const view = new DataView(new ArrayBuffer(text.length * 2 + 2));
      const little = encoding === "utf16le";
      view.setUint16(0, 0xfeff, little);
      for (let index = 0; index < text.length; index += 1) {
        view.setUint16(index * 2 + 2, text.charCodeAt(index), little);
      }
      return new Uint8Array(view.buffer);
    }
    case "windows1252": {
      const bytes = new Uint8Array(text.length);
      for (let index = 0; index < text.length; index += 1) {
        const byte = singleBytes.get(text.charAt(index));
        if (byte === undefined) {
          throw new Error(
            `“${text.charAt(index)}” cannot be saved in Windows 1252. Change the encoding to UTF-8 in the status bar.`,
          );
        }
        bytes[index] = byte;
      }
      return bytes;
    }
  }
}
