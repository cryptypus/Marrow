/** The outline of the file being edited, for the breadcrumbs and Go to Symbol. */
import { useEffect, useState } from "react";

import { useActiveEditor } from "./active";
import { type Symbol, symbolsOf } from "./internals";

const DELAY_MS = 400;

/** Refreshed shortly after typing stops. */
export function useSymbols(id: string): Symbol[] {
  const editor = useActiveEditor((state) => state.editor);
  const [found, setFound] = useState<{ id: string; symbols: Symbol[] }>();
  useEffect(() => {
    const model = editor?.getModel();
    if (!model) return;
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const refresh = async () => {
      const symbols = await symbolsOf(model).catch(() => []);
      if (current && !model.isDisposed()) setFound({ id, symbols });
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), DELAY_MS);
    };
    later();
    const listener = model.onDidChangeContent(later);
    return () => {
      current = false;
      clearTimeout(timer);
      listener.dispose();
    };
  }, [editor, id]);
  return found?.id === id ? found.symbols : [];
}

/** The symbols around a line, from the outside in. */
export function symbolsAt(symbols: Symbol[], line: number): Symbol[] {
  const around = symbols.find(
    ({ range }) => range.startLineNumber <= line && line <= range.endLineNumber,
  );
  return around ? [around, ...symbolsAt(around.children ?? [], line)] : [];
}

/** All symbols with how deep they are nested. */
export function flatSymbols(symbols: Symbol[], depth = 0): { symbol: Symbol; depth: number }[] {
  return symbols.flatMap((symbol) => [
    { symbol, depth },
    ...flatSymbols(symbol.children ?? [], depth + 1),
  ]);
}
