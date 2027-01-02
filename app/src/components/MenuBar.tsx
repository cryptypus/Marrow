import { Check, ChevronRight, Menu as MenuIcon } from "lucide-react";
import { Menubar } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";

import { type MenuItem, MENUS } from "../app/menus";
import { commandById, isEnabled, runCommand } from "../commands/registry";
import { useShortcut } from "../commands/shortcuts";
import { useSettings } from "../stores/settings";

const CONTENT = "overlay z-50 min-w-64 p-1 outline-none";
const ITEM =
  "flex h-[26px] items-center gap-6 rounded-[3px] px-3 outline-none data-disabled:opacity-45 data-highlighted:bg-active";

/** The menus at the left of the title bar. A narrow window keeps them behind one button. */
export function MenuBar({ narrow }: { narrow: boolean }) {
  const [open, setOpen] = useState("");
  /** What had the focus before the menu, because commands act on it. */
  const before = useRef<HTMLElement>(null);

  const remember = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest("[data-menubar]")) before.current = active;
  }, []);

  useEffect(() => {
    // Alt alone opens the menus, as everywhere on Windows and Linux.
    let alone = false;
    const onKeyDown = (event: KeyboardEvent) => (alone = event.key === "Alt" && !event.repeat);
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Alt" || !alone) return;
      event.preventDefault();
      remember();
      document.querySelector<HTMLElement>("[data-menubar] button")?.focus();
    };
    const cancel = () => (alone = false);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", cancel, true);
    window.addEventListener("wheel", cancel, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("wheel", cancel, true);
    };
  }, [remember]);

  const run = (id: string) => {
    before.current?.focus();
    // After the menu is gone, so that it does not take the focus back.
    setTimeout(() => runCommand(id));
  };

  const menus = narrow ? [{ title: "Menu", items: MENUS as MenuItem[] }] : MENUS;
  return (
    <Menubar.Root
      data-menubar
      value={open}
      onValueChange={setOpen}
      className="flex items-center"
      onPointerDownCapture={remember}
    >
      {menus.map(({ title, items }) => (
        <Menubar.Menu key={title} value={title}>
          <Menubar.Trigger
            aria-label={title}
            className="h-6 rounded-[3px] px-2 text-secondary outline-none hover:bg-hover hover:text-primary focus-visible:bg-active focus-visible:text-primary data-[state=open]:bg-active data-[state=open]:text-primary"
          >
            {narrow ? <MenuIcon size={15} /> : title}
          </Menubar.Trigger>
          <Menubar.Portal>
            <Menubar.Content
              align="start"
              sideOffset={3}
              className={CONTENT}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onEscapeKeyDown={() => before.current?.focus()}
            >
              <Items items={items} run={run} />
            </Menubar.Content>
          </Menubar.Portal>
        </Menubar.Menu>
      ))}
    </Menubar.Root>
  );
}

function Items({ items, run }: { items: MenuItem[]; run: (id: string) => void }) {
  return items.map((item, index) => {
    // oxlint-disable-next-line react/no-array-index-key -- separators have no identity
    if (item === "-") return <Menubar.Separator key={index} className="mx-2 my-1 h-px bg-border" />;
    if (typeof item === "string") return <Item key={item} id={item} run={run} />;
    return (
      <Menubar.Sub key={item.title}>
        <Menubar.SubTrigger className={`${ITEM} data-[state=open]:bg-active`}>
          {item.title}
          <ChevronRight size={14} className="ml-auto text-secondary" />
        </Menubar.SubTrigger>
        <Menubar.Portal>
          <Menubar.SubContent sideOffset={4} alignOffset={-5} className={CONTENT}>
            <Items items={item.items} run={run} />
          </Menubar.SubContent>
        </Menubar.Portal>
      </Menubar.Sub>
    );
  });
}

function Item({ id, run }: { id: string; run: (id: string) => void }) {
  const shortcut = useShortcut(id);
  const command = commandById(id);
  // Subscribe to settings so toggle items (like Autosave) re-render with an up-to-date tick.
  useSettings((state) => (command?.checked ? state.values : null));
  if (!command) return null;
  if (command.checked) {
    const on = command.checked();
    return (
      <Menubar.CheckboxItem
        className={ITEM}
        checked={on}
        disabled={!isEnabled(id)}
        onSelect={() => run(id)}
      >
        <span className="flex items-center gap-2">
          <span className="inline-flex w-3.5 items-center justify-center text-accent">
            {on && <Check size={13} />}
          </span>
          {command.title}
        </span>
        {shortcut && <span className="ml-auto text-secondary">{shortcut}</span>}
      </Menubar.CheckboxItem>
    );
  }
  return (
    <Menubar.Item className={ITEM} disabled={!isEnabled(id)} onSelect={() => run(id)}>
      {command.title}
      {shortcut && <span className="ml-auto text-secondary">{shortcut}</span>}
    </Menubar.Item>
  );
}
