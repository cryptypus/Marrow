import { ArrowUp, Eye, LoaderCircle, MessageSquare, Square, X } from "lucide-react";
import { type CSSProperties, useEffect, useRef } from "react";

import { IconButton } from "../components/IconButton";
import type { TalkItem } from "../host/agents";
import { run } from "../stores/notifications";
import { useSetting } from "../stores/settings";
import {
  applyText,
  chooseBoxModel,
  closeBox,
  continueInChat,
  dropFromBox,
  sendBox,
  showSentByBox,
  stopBox,
  typeInBox,
  useAskBox,
} from "./askBox";
import { modelNamed } from "./chat";
import { Words } from "./Words";

const WIDTH = 440;
const GAP = 8;

/** Beside the click, and inside the window. In its lower half the box grows upwards. */
function placeOf({ x, y }: { x: number; y: number }): CSSProperties {
  const { innerWidth, innerHeight } = window;
  const width = Math.min(WIDTH, innerWidth - 2 * GAP);
  const left = Math.max(GAP, Math.min(x, innerWidth - width - GAP));
  const isLow = y > innerHeight / 2;
  const room = isLow ? y - GAP : innerHeight - y - GAP;
  return {
    left,
    width,
    maxHeight: Math.min(520, room),
    ...(isLow ? { bottom: Math.max(GAP, innerHeight - y) } : { top: Math.max(GAP, y) }),
  };
}

export function AskPanel() {
  const box = useAskBox((state) => state.box);
  const models = useSetting("ai.models");
  const field = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const number = box?.number;
  useEffect(() => {
    if (number === undefined) return undefined;
    // The menu gives the focus back first.
    const timer = setTimeout(() => field.current?.focus());
    return () => clearTimeout(timer);
  }, [number]);
  const { arriving, talk } = box ?? {};
  useEffect(() => {
    const element = end.current;
    if (element) element.scrollTop = element.scrollHeight;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- scrolls with each new text
  }, [arriving, talk]);
  if (!box) return null;

  const { about, way, state, text, use, problem } = box;
  const isBusy = state === "busy";
  const isWritten = way === "write" && state === "done" && !!arriving;
  const usual = modelNamed(box.model, way === "agent" ? "agent" : way === "ask" ? "chat" : "edit");
  // What the action itself says is no question of the user.
  const items = (talk?.items ?? []).slice(1);
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape, from anywhere in it
    <div
      role="dialog"
      aria-label={box.title}
      className="overlay fixed z-40 flex flex-col p-2"
      style={placeOf(box.at)}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closeBox();
      }}
    >
      <div className="flex flex-none items-center gap-1 pl-1">
        <span className="min-w-0 flex-1 truncate font-semibold">{box.title}</span>
        {talk && (
          <IconButton
            label="Go on in the chat"
            icon={MessageSquare}
            size={13}
            onClick={() => run(continueInChat)}
          />
        )}
        <IconButton label="What is sent" icon={Eye} size={13} onClick={() => run(showSentByBox)} />
        <IconButton label="Close" icon={X} size={13} onClick={closeBox} />
      </div>
      {!talk && about.context.length > 0 && (
        <div className="flex max-h-20 flex-none flex-wrap gap-1 overflow-y-auto px-1 pt-1">
          {about.context.map(({ label }) => (
            <span
              key={label}
              className="flex h-5 max-w-full items-center gap-1 rounded-[3px] border border-border pr-0.5 pl-1.5 text-xs text-secondary"
            >
              <span className="truncate" title={label}>
                {label}
              </span>
              <button
                type="button"
                aria-label={`Do not send ${label}`}
                className="hover:text-primary"
                disabled={isBusy}
                onClick={() => dropFromBox(label)}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      {about.left.length > 0 && (
        <p className="flex-none px-1 pt-1 text-xs text-secondary wrap-anywhere">
          Not sent: {about.left.join(", ")}
        </p>
      )}
      <div ref={end} className="min-h-0 flex-1 overflow-y-auto" role="log" aria-label="Answer">
        <div className="space-y-2 px-1 py-1.5 empty:hidden">
          {box.said && (
            <p className="font-semibold whitespace-pre-wrap wrap-anywhere">{box.said}</p>
          )}
          {items.map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- items are only added
            <Piece key={index} item={item} />
          ))}
          {way === "ask" && arriving && <Words text={arriving} />}
          {way === "write" && arriving && !(isWritten && use?.isList) && (
            <pre className="font-mono text-xs whitespace-pre-wrap select-text wrap-anywhere">
              {arriving}
            </pre>
          )}
          {isWritten && use && (
            <div className="flex flex-wrap gap-1.5">
              {(use.isList ? arriving.split("\n") : [arriving]).map((one, index) => (
                <button
                  key={one}
                  type="button"
                  className={`button ${index === 0 ? "button-primary" : ""}`}
                  onClick={() => run(async () => applyText(one))}
                >
                  {use.isList ? one : use.label}
                </button>
              ))}
            </div>
          )}
          {isBusy && (
            <p className="flex items-center gap-2 text-xs text-secondary" role="status">
              <LoaderCircle size={12} className="motion-safe:animate-spin" />
              Working
            </p>
          )}
          {problem && (
            <p className="text-xs text-critical wrap-anywhere" role="alert">
              {problem}
            </p>
          )}
        </div>
      </div>
      <div className="flex-none rounded-[3px] border border-border focus-within:border-control">
        <textarea
          ref={field}
          rows={1}
          aria-label="Message"
          placeholder={
            talk ? "Ask more" : box.isReady ? "Anything to add" : (box.hint ?? "What to do")
          }
          className="block max-h-32 w-full resize-none bg-transparent px-2 py-1.5 outline-none select-text placeholder:text-secondary"
          value={text}
          onChange={(event) => typeInBox(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            run(sendBox);
          }}
        />
        <div className="flex items-center gap-1 px-1 pb-1">
          <select
            aria-label="Model"
            className="h-6 min-w-0 flex-1 rounded-[3px] bg-sidebar px-1 text-xs"
            value={usual?.name ?? ""}
            onChange={(event) => chooseBoxModel(event.target.value)}
          >
            {!usual && <option value="">No model</option>}
            {Object.keys(models).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          {isBusy ? (
            <IconButton label="Stop" icon={Square} size={12} onClick={stopBox} />
          ) : (
            <IconButton
              label={isWritten ? "Again" : "Send"}
              icon={ArrowUp}
              disabled={text.trim() === "" && !(box.isReady && !talk)}
              onClick={() => run(sendBox)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function Piece({ item }: { item: TalkItem }) {
  switch (item.is) {
    case "user":
      return <p className="font-semibold whitespace-pre-wrap wrap-anywhere">{item.text}</p>;
    case "text":
      return <Words text={item.text} />;
    case "tool":
      return <p className="truncate text-xs text-secondary">{item.brief}</p>;
    case "notice":
      return (
        <p
          className={`text-xs wrap-anywhere ${item.isError ? "text-critical" : "text-secondary"}`}
          role={item.isError ? "alert" : undefined}
        >
          {item.text}
        </p>
      );
  }
}
