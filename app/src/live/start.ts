import { startCursors } from "./cursors";
import { startHistory } from "./history";
import { startPeople } from "./people";
import { startPresence } from "./presence";
import { startLive } from "./store";
import { startTerminals } from "./terminals";

/** Listeners first, so that nothing of the first moments is missed. */
export function startLiveProjects() {
  startCursors();
  startPresence();
  startPeople();
  startTerminals();
  startHistory();
  return startLive();
}
