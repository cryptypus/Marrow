/** The findings of a review in the Agents view. */
import { Square, Trash2, Wrench, X } from "lucide-react";

import { IconButton } from "../components/IconButton";
import { Menu } from "../components/Menu";
import { Heading } from "../components/Section";
import { menuFor } from "../menus/registry";
import {
  closeReview,
  dismissFinding,
  fixFinding,
  showFinding,
  stopReview,
  useReview,
} from "./codeReview";
import { run } from "../stores/notifications";

export function Findings() {
  const { of, isBusy, left, findings } = useReview();
  if (of === undefined) return null;
  return (
    <section data-part="agents.review">
      <Heading
        tools={
          isBusy ? (
            <IconButton
              label="Stop the review"
              icon={Square}
              size={12}
              onClick={() => run(stopReview)}
            />
          ) : (
            <IconButton label="Close the review" icon={X} size={13} onClick={closeReview} />
          )
        }
      >
        {of}
      </Heading>
      {isBusy && <p className="text-secondary">Reviewing…</p>}
      {!isBusy && findings.length === 0 && <p className="text-secondary">Nothing is open</p>}
      {left.length > 0 && (
        <p className="text-xs text-secondary" title={left.join("\n")}>
          Not read, secret or too long: {left.length === 1 ? left[0] : `${left.length} files`}
        </p>
      )}
      <ul className="-mx-2">
        {findings.map((finding) => (
          <Menu key={finding.id} entries={() => menuFor("finding", finding)}>
            <li className="group flex items-start gap-1 rounded-[3px] px-2 py-1 hover:bg-hover">
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                title={finding.text}
                onClick={() => showFinding(finding)}
              >
                <span className="line-clamp-2 wrap-anywhere">{finding.text}</span>
                <span className="block truncate text-xs text-secondary">
                  {finding.isSerious ? "Serious, " : ""}
                  {finding.path}:{finding.line}
                </span>
              </button>
              <IconButton
                label={finding.fix ? "Fix" : "Fix with an agent"}
                icon={Wrench}
                size={13}
                onClick={() => run(() => fixFinding(finding))}
              />
              <IconButton
                label="Dismiss"
                icon={Trash2}
                size={13}
                onClick={() => dismissFinding(finding)}
              />
            </li>
          </Menu>
        ))}
      </ul>
    </section>
  );
}
