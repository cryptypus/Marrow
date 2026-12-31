import type { LucideIcon } from "lucide-react";

import { runCommand } from "../commands/registry";
import { Hint } from "./Hint";

interface IconButtonProps {
  label: string;
  icon: LucideIcon;
  /** Runs when there is no `onClick`, and gives the shortcut in the hint. */
  command?: string;
  onClick?: () => void;
  pressed?: boolean;
  disabled?: boolean;
  size?: number;
}

/** A button with only an icon, named on hover. */
export function IconButton(props: IconButtonProps) {
  const { label, icon: Icon, command = "", onClick, pressed, disabled, size = 15 } = props;
  return (
    <Hint text={label} command={command}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        className={`icon-button disabled:opacity-35 ${pressed ? "bg-active text-primary" : ""}`}
        onClick={onClick ?? (() => runCommand(command))}
      >
        <Icon size={size} />
      </button>
    </Hint>
  );
}
