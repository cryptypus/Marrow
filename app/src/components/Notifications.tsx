import { Check, CircleAlert, Info, X } from "lucide-react";

import { useAgents } from "../agents/store";
import { useNotifications } from "../stores/notifications";
import { useShell } from "../stores/shell";

/** Problems and offers, shown until they are dismissed. */
export function Notifications() {
  const { items, dismiss } = useNotifications();
  const chat = useShell((state) => state.layout.chat);
  const hasAgents = useAgents((state) => state.isOn);
  return (
    <div
      className="fixed bottom-9 z-50 flex w-96 flex-col gap-2"
      // Beside the chat, where someone may be writing.
      style={{ right: chat.visible && hasAgents ? chat.width + 12 : 12 }}
    >
      {items
        .filter(({ kind }) => kind !== "success")
        .map(({ id, message, kind, code, actions = [] }) => {
          const Icon = kind === "error" ? CircleAlert : Info;
          return (
            <div
              key={id}
              role={kind === "error" ? "alert" : "status"}
              className="overlay flex items-start gap-2.5 py-2 pr-2 pl-3"
            >
              <Icon
                size={15}
                className={`mt-1 flex-none ${kind === "error" ? "text-critical" : "text-low"}`}
              />
              <div className="min-w-0 flex-1 py-0.5 select-text">
                <p className="wrap-anywhere">{message}</p>
                {code && <p className="data mt-1.5 rounded-[3px] bg-hover px-2 py-1">{code}</p>}
                {actions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {actions.map(({ label, run }) => (
                      <button
                        key={label}
                        type="button"
                        className="button"
                        onClick={() => {
                          dismiss(id);
                          run();
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss"
                className="icon-button"
                onClick={() => dismiss(id)}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
    </div>
  );
}

/** The latest confirmation, as a quiet part of the status bar. */
export function Confirmation() {
  const latest = useNotifications((state) =>
    state.items.findLast(({ kind }) => kind === "success"),
  );
  return (
    <output className="flex min-w-0 items-center gap-1.5 px-1.5">
      {latest && (
        <>
          <Check size={13} className="flex-none" />
          <span className="truncate">{latest.message}</span>
        </>
      )}
    </output>
  );
}
