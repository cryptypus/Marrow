import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

/** The name above a part of a view, and what can be done with the whole part. */
export const Heading = ({ children, tools }: { children: ReactNode; tools?: ReactNode }) => (
  <div className="mb-1 flex h-5 items-center">
    <h3 className="min-w-0 flex-1 truncate text-xs font-semibold text-secondary">{children}</h3>
    {tools}
  </div>
);

/** Something that needs attention, and what to do about it. */
export const Note = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="flex items-start gap-2 text-xs">
    <TriangleAlert size={13} className="mt-0.5 flex-none text-medium" />
    <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
      <p>{children}</p>
      {action}
    </div>
  </div>
);
