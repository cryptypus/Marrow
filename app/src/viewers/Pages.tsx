import { ChevronLeft, ChevronRight } from "lucide-react";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";

interface PagesProps {
  page: number;
  pages: number;
  name: "page" | "part";
}

/** Going through the pages of a PDF or the parts of a large file. */
export function Pages({ page, pages, name }: PagesProps) {
  return (
    <>
      <IconButton
        label={`Previous ${name}`}
        icon={ChevronLeft}
        command="marrow.viewer.previous"
        disabled={page <= 1}
      />
      <button
        type="button"
        className="rounded-[3px] px-1.5 hover:bg-hover hover:text-primary"
        onClick={() => runCommand("marrow.viewer.goTo")}
      >
        {page} of {pages}
      </button>
      <IconButton
        label={`Next ${name}`}
        icon={ChevronRight}
        command="marrow.viewer.next"
        disabled={page >= pages}
      />
    </>
  );
}
