import { ChevronRight, Copy, Ellipsis, type LucideIcon } from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { type MouseEvent, type ReactNode, Suspense, use, useState } from "react";

import { useShortcut } from "../commands/shortcuts";
import { copy, selectedText } from "../utils/copy";

export interface MenuAction {
  label: string;
  icon?: LucideIcon;
  run: () => void;
  /** Command whose shortcut is shown beside the label. */
  command?: string;
  /** Why it cannot be done just now. */
  why?: string | Promise<string | undefined>;
}

/** Entries behind one word. */
export interface SubMenu {
  label: string;
  items: MenuEntry[];
}

export type MenuEntry = MenuAction | SubMenu | "separator";

interface MenuProps {
  /** Entries for what was clicked. An empty list shows no menu. */
  entries: (target: Element, event: MouseEvent) => MenuEntry[];
  /** Highlighted text can be copied, unless the entries take care of that. */
  offersCopy?: boolean;
  children: ReactNode;
}

/** Adds a context menu to a single child element. */
export function Menu({ entries, offersCopy = true, children }: MenuProps) {
  const [shown, setShown] = useState<MenuEntry[]>([]);
  const prepare = (event: MouseEvent) => {
    // An inner menu has already opened.
    if (event.defaultPrevented) return;
    const target = event.target as Element;
    const next = entries(target, event);
    const text = offersCopy ? selectedText(target) : "";
    if (text) {
      if (next.length > 0) next.unshift("separator");
      next.unshift({ label: "Copy selection", icon: Copy, run: () => copy(text, "selection") });
    }
    setShown(next);
    if (next.length === 0) event.preventDefault();
  };
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild onContextMenu={prepare}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className={BOX}
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            // A command may already have focused a field that commits on blur.
            if (document.activeElement?.matches('[role="tree"] input')) event.preventDefault();
          }}
        >
          <Entries kit={ContextMenu} entries={shown} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** A button with the same entries, for whoever does not think of a right click. */
export function More({ entries, label }: { entries: () => MenuEntry[]; label: string }) {
  const [shown, setShown] = useState<MenuEntry[]>([]);
  return (
    <DropdownMenu.Root onOpenChange={(isOpen) => isOpen && setShown(entries())}>
      <DropdownMenu.Trigger
        aria-label={label}
        className="icon-button size-5 flex-none opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
      >
        <Ellipsis size={14} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" className={BOX} collisionPadding={8}>
          <Entries kit={DropdownMenu as unknown as typeof ContextMenu} entries={shown} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const BOX =
  "overlay z-50 max-h-(--radix-popper-available-height) max-w-96 min-w-44 overflow-y-auto p-1";
const ROW =
  "flex h-7 items-center gap-2.5 rounded-[3px] pr-3 pl-2 outline-none data-highlighted:bg-active";

/** Radix has the same parts for both kinds of menu. */
function Entries({ kit, entries }: { kit: typeof ContextMenu; entries: MenuEntry[] }) {
  return entries.map((entry, index) => {
    if (entry === "separator") {
      // oxlint-disable-next-line react/no-array-index-key -- separators have no identity
      return <kit.Separator key={index} className="mx-2 my-1 h-px bg-border" />;
    }
    if (!("items" in entry)) {
      const action = <Action key={entry.label} kit={kit} action={entry} />;
      return entry.why instanceof Promise ? (
        <Suspense key={entry.label} fallback={null}>
          {action}
        </Suspense>
      ) : (
        action
      );
    }
    return (
      <kit.Sub key={entry.label}>
        <kit.SubTrigger className={`${ROW} data-[state=open]:bg-active`}>
          <span className="w-3.5" />
          {entry.label}
          <ChevronRight size={14} className="ml-auto text-secondary" />
        </kit.SubTrigger>
        <kit.Portal>
          <kit.SubContent className={BOX} collisionPadding={8}>
            <Entries kit={kit} entries={entry.items} />
          </kit.SubContent>
        </kit.Portal>
      </kit.Sub>
    );
  });
}

function Action({ kit, action }: { kit: typeof ContextMenu; action: MenuAction }) {
  const shortcut = useShortcut(action.command ?? "");
  const { icon: Icon, label, run } = action;
  const why = action.why instanceof Promise ? use(action.why) : action.why;
  return (
    <kit.Item
      className={ROW}
      // Still reached by the keyboard, so that everyone learns why.
      aria-disabled={why !== undefined}
      onSelect={(event) => (why === undefined ? run() : event.preventDefault())}
    >
      {Icon ? <Icon size={14} className="flex-none text-secondary" /> : <span className="w-3.5" />}
      <span className={`truncate ${why === undefined ? "" : "opacity-50"}`}>{label}</span>
      {(why ?? shortcut) && (
        <span className="ml-auto flex-none pl-6 text-secondary">{why ?? shortcut}</span>
      )}
    </kit.Item>
  );
}
