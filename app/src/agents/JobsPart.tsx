/** Tasks that wait for their time, in the Agents view. */
import { Pause, Play, Trash2 } from "lucide-react";

import { IconButton } from "../components/IconButton";
import { Menu } from "../components/Menu";
import { Heading } from "../components/Section";
import { menuFor } from "../menus/registry";
import { run } from "../stores/notifications";
import { deleteJob, turnJob, whenWords } from "./jobs";
import { useAgents } from "./store";

export function Jobs() {
  const jobs = useAgents((state) => state.view?.jobs);
  if (!jobs || jobs.length === 0) return null;
  return (
    <section data-part="agents.jobs">
      <Heading>Later</Heading>
      <ul className="-mx-2">
        {jobs.map((job) => (
          <Menu key={job.id} entries={() => menuFor("job", job)}>
            <li
              className="flex items-center gap-1 rounded-[3px] px-2 py-1 hover:bg-hover"
              title={job.goal}
            >
              <span className="min-w-0 flex-1">
                <span className={`block truncate leading-5 ${job.isOn ? "" : "text-secondary"}`}>
                  {job.goal}
                </span>
                <span className="block truncate text-xs leading-4 text-secondary">
                  {job.problem ?? `${whenWords(job.when)}${job.isOn ? "" : ", paused"}`}
                </span>
              </span>
              <IconButton
                label={job.isOn ? "Pause" : "Go on"}
                icon={job.isOn ? Pause : Play}
                size={13}
                onClick={() => run(() => turnJob(job))}
              />
              <IconButton
                label="Delete"
                icon={Trash2}
                size={13}
                onClick={() => run(() => deleteJob(job))}
              />
            </li>
          </Menu>
        ))}
      </ul>
    </section>
  );
}
