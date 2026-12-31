import { FolderInput } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import {
  allowWaking,
  continueAgent,
  dismissAgent,
  dropTask,
  freeFiles,
  goToAgent,
  heldBy,
  letDirect,
  mayDirect,
  messageAgent,
  MODES,
  noteOnTask,
  setStanding,
  stopAgent,
  stopDirecting,
  stopWaking,
  takeBack,
} from "../agents/actions";
import { isThere } from "../agents/AgentFace";
import { dismissFinding, fixFinding, showFinding } from "../agents/codeReview";
import { followAgent, stopFollowingAgent, useFollowed } from "../agents/follow";
import { answerTo, isFromBoard, isMine, whoAmI } from "../agents/groupChat";
import { deleteJob, turnJob } from "../agents/jobs";
import { approveFact, deleteFact, editFact, switchKind } from "../agents/memory";
import { review, seatOf } from "../agents/store";
import { isAtWork, reviewRun, startTeam, stopTeam } from "../agents/team";
import { inspectSnapshot, restoreWholeProject } from "../backups/store";
import { type AgentInfo, type AgentMode } from "../host/agents";
import { host, type LiveServer } from "../host/bridge";
import { isHidden } from "../live/cursors";
import {
  acceptResolution,
  canCompare,
  compareVersions,
  undoLabel,
  undoResolution,
} from "../live/history";
import { follow, invite, jumpTo, stopFollowing, toggleHidden } from "../live/people";
import { askToJoin, joinServer, localPath, useLive } from "../live/store";
import { openFile } from "../stores/files";
import type { Places } from "./places";
import { defineMenu, type MenuItem } from "./registry";

type AtPerson = Places["person"];
const isMe = ({ person, project }: AtPerson) => person.id === project.me.id;
const isOther = (at: AtPerson) => !isMe(at);
const isSomeoneElse = ({ person, project }: AtPerson) => person.login !== project.me.login;
/** Only the host decides about people, and not about their own other devices. */
const mayJudge = (at: AtPerson) =>
  isOther(at) && at.project.isHost && at.person.login !== at.project.me.login;
const isTrusted = ({ person, project }: AtPerson) =>
  project.members.find(({ login }) => login === person.login)?.isTrusted === true;

const hiding = (what: "pointer" | "label", show: string, hide: string): MenuItem<AtPerson> => ({
  command: `marrow.person.${what}`,
  submenu: "In my editor",
  label: ({ person }) => (isHidden(person.login, what) ? show : hide),
  when: isOther,
  run: ({ person }) => toggleHidden(person, what),
});

const isInside = ({ project }: LiveServer) => useLive.getState().projects[project] !== undefined;

const mode = (name: AgentMode): MenuItem<AgentInfo> => ({
  command: `marrow.agent.mode.${name}`,
  submenu: "What it may do",
  label: MODES[name].label,
  when: ({ id }) => seatOf(id)?.standing != null,
  unless: ({ id }) => (seatOf(id)?.standing?.mode === name ? "as it is now" : undefined),
  run: ({ id }) => {
    const standing = seatOf(id)?.standing;
    if (standing) setStanding(id, { ...standing, mode: name });
  },
});

export function definePeopleMenus() {
  defineMenu(
    "person",
    [
      {
        command: "marrow.person.goTo",
        label: ({ person }) => `Go to ${person.name}`,
        when: isOther,
        unless: ({ person }) => (person.isAway ? "not here now" : undefined),
        run: ({ person }) => jumpTo(person),
      },
      {
        command: "marrow.person.follow",
        label: "Follow",
        when: (at) => isOther(at) && useLive.getState().following !== at.person.id,
        unless: ({ person }) => (person.isAway ? "not here now" : undefined),
        run: ({ person }) => follow(person),
      },
      {
        command: "marrow.person.stopFollowing",
        label: "Stop following",
        when: ({ person }) => useLive.getState().following === person.id,
        run: stopFollowing,
      },
      {
        command: "marrow.person.invite",
        label: "Ask them to come to me",
        when: isOther,
        unless: ({ person }) => (person.isAway ? "not here now" : undefined),
        run: ({ person }) => invite(person),
      },
      { command: "marrow.live.invite", label: "Ask everyone to come to me" },
      hiding("pointer", "Show their mouse", "Hide their mouse"),
      hiding("label", "Show their name in files", "Hide their name in files"),
    ],
    [
      {
        command: "marrow.person.letDirect",
        label: "Let them direct my agents…",
        when: (at) => isSomeoneElse(at) && mayDirect(at.person.login) === false,
        run: ({ person }) => letDirect(person),
      },
      {
        command: "marrow.person.stopDirecting",
        label: "Do not let them direct my agents",
        when: (at) => isSomeoneElse(at) && mayDirect(at.person.login) === true,
        run: ({ person }) => stopDirecting(person),
      },
      {
        command: "marrow.person.onlyLook",
        label: "Only let them look",
        when: (at) => mayJudge(at) && at.person.role === "editor",
        run: ({ person, project }) => host.liveRole(project.id, person.login, "viewer"),
      },
      {
        command: "marrow.person.letEdit",
        label: "Let them edit",
        when: (at) => mayJudge(at) && at.person.role !== "editor",
        run: ({ person, project }) => host.liveRole(project.id, person.login, "editor"),
      },
      {
        command: "marrow.person.trust",
        label: (at) => (isTrusted(at) ? "Ask me the next time" : "Always let them in"),
        when: mayJudge,
        run: (at) => host.liveTrust(at.project.id, at.person.login, !isTrusted(at)),
      },
      {
        command: "marrow.person.offerHost",
        label: "Ask them to host",
        when: (at) => isOther(at) && at.project.isHost && at.person.role === "editor",
        unless: ({ person }) => (person.isAway ? "not here now" : undefined),
        run: ({ person, project }) => host.liveOffer(project.id, person.id),
      },
      {
        command: "marrow.person.remove",
        label: "Remove from the project",
        when: (at) => isOther(at) && at.project.isHost,
        run: ({ person, project }) => host.liveRemove(project.id, person.login),
      },
    ],
  );
  defineMenu("server", [
    {
      command: "marrow.server.join",
      label: (server) => (isInside(server) ? "Show" : "Join"),
      run: askToJoin,
    },
    {
      command: "marrow.server.joinInFolder",
      label: "Join in a folder I have…",
      icon: FolderInput,
      when: (server) => !isInside(server),
      run: async (server) => {
        const title = `Join ${server.name} in a folder`;
        const folder = await openDialog({ directory: true, title });
        if (folder !== null) await joinServer(server, folder);
      },
    },
  ]);
  defineMenu(
    "conflict",
    [
      {
        command: "marrow.conflict.compare",
        label: "Compare the versions",
        when: canCompare,
        run: compareVersions,
      },
      {
        command: "marrow.conflict.open",
        label: "Open the file",
        run: ({ path }) => openFile(localPath(path)),
      },
    ],
    [
      {
        command: "marrow.conflict.keep",
        label: "Keep it as it is",
        when: ({ standing, event }) => standing === "open" && event !== "versions",
        run: acceptResolution,
      },
      {
        command: "marrow.conflict.undo",
        label: (entry) => undoLabel(entry) ?? "",
        when: (entry) => undoLabel(entry) !== undefined,
        run: undoResolution,
      },
    ],
  );
  defineMenu("backup", [
    {
      command: "marrow.backup.look",
      label: "Look into it",
      run: ({ id }) => inspectSnapshot(id),
    },
    {
      command: "marrow.backup.restore",
      label: "Restore the whole project…",
      run: ({ id }) => restoreWholeProject(id),
    },
  ]);

  defineMenu(
    "agent",
    [
      {
        command: "marrow.agent.goTo",
        label: ({ name }) => `Go to ${name}`,
        when: ({ spot }) => spot !== null,
        run: goToAgent,
      },
      {
        command: "marrow.agent.follow",
        label: "Follow",
        when: (agent) => isThere(agent) && useFollowed.getState().id !== agent.id,
        run: followAgent,
      },
      {
        command: "marrow.agent.stopFollowing",
        label: "Stop following",
        when: ({ id }) => useFollowed.getState().id === id,
        run: stopFollowingAgent,
      },
      {
        command: "marrow.agent.message",
        label: "Send a message…",
        when: isThere,
        run: messageAgent,
      },
    ],
    [
      {
        command: "marrow.agent.stop",
        label: "Force Stop",
        when: ({ id }) => seatOf(id)?.stopped === null,
        run: ({ id }) => stopAgent(id),
      },
      {
        command: "marrow.agent.continue",
        label: "Let it go on",
        when: ({ id }) => seatOf(id) !== undefined && seatOf(id)?.stopped !== null,
        run: ({ id }) => continueAgent(id),
      },
      mode("read"),
      mode("ask"),
      mode("free"),
      {
        command: "marrow.agent.live",
        submenu: "What it may do",
        label: ({ id }) =>
          seatOf(id)?.standing?.mayEditLive
            ? "Only edit its own copy"
            : "Edit the project directly",
        when: ({ id }) => seatOf(id)?.standing != null,
        run: ({ id }) => {
          const standing = seatOf(id)?.standing;
          if (standing) setStanding(id, { ...standing, mayEditLive: !standing.mayEditLive });
        },
      },
      {
        command: "marrow.agent.runAny",
        submenu: "What it may do",
        label: ({ id }) =>
          seatOf(id)?.standing?.mayRunAny
            ? "Ask before unknown commands"
            : "Run any command without asking",
        when: ({ id }) => {
          const standing = seatOf(id)?.standing;
          return standing != null && standing.mode !== "read";
        },
        run: ({ id }) => {
          const standing = seatOf(id)?.standing;
          if (standing) setStanding(id, { ...standing, mayRunAny: !standing.mayRunAny });
        },
      },
      {
        command: "marrow.agent.wake",
        label: "Wake it when there is news…",
        when: ({ id }) => seatOf(id)?.wake?.isAllowed === false,
        run: allowWaking,
      },
      {
        command: "marrow.agent.dontWake",
        label: "Do not wake it any more",
        when: ({ id }) => seatOf(id)?.wake?.isAllowed === true,
        run: stopWaking,
      },
      {
        command: "marrow.agent.free",
        label: "Free its files…",
        when: ({ id }) => heldBy(id).length > 0,
        run: freeFiles,
      },
      {
        command: "marrow.agent.dismiss",
        label: "Dismiss…",
        when: ({ id }) => seatOf(id) !== undefined,
        run: dismissAgent,
      },
    ],
  );
  defineMenu("finding", [
    { command: "marrow.review.show", label: "Go to the line", run: showFinding },
    {
      command: "marrow.review.fix",
      label: ({ fix }) => (fix ? "Fix" : "Fix with an agent"),
      run: fixFinding,
    },
    { command: "marrow.review.dismiss", label: "Dismiss", run: dismissFinding },
  ]);
  defineMenu("job", [
    {
      command: "marrow.jobs.turn",
      label: ({ isOn }) => (isOn ? "Pause" : "Go on"),
      run: turnJob,
    },
    { command: "marrow.jobs.delete", label: "Delete", run: deleteJob },
  ]);
  defineMenu("team", [
    {
      command: "marrow.team.review",
      label: "Show the result",
      when: ({ work }) => work !== null,
      run: reviewRun,
    },
    { command: "marrow.team.stop", label: "Stop", when: isAtWork, run: stopTeam },
    {
      command: "marrow.team.again",
      label: "Start again…",
      when: (team) => !isAtWork(team),
      run: ({ goal }) => startTeam(goal),
    },
  ]);
  defineMenu("memory", [
    {
      command: "marrow.memory.approve",
      label: "Approve",
      when: ({ isApproved }) => !isApproved,
      run: approveFact,
    },
    { command: "marrow.memory.edit", label: "Change…", run: editFact },
    {
      command: "marrow.memory.kind",
      label: ({ kind }) => (kind === "decision" ? "Make it a convention" : "Make it a decision"),
      when: ({ isApproved }) => isApproved,
      run: switchKind,
    },
    { command: "marrow.memory.delete", label: "Delete", run: deleteFact },
  ]);
  defineMenu("task", [
    { command: "marrow.task.note", label: "Add a note…", run: noteOnTask },
    {
      command: "marrow.task.drop",
      label: "Drop this task",
      when: ({ stage }) => stage !== "done" && stage !== "dropped",
      run: dropTask,
    },
  ]);
  defineMenu("message", [
    {
      command: "marrow.message.answer",
      label: "Answer",
      when: (message) => !isMine(message, whoAmI()) && !isFromBoard(message, whoAmI()),
      run: ({ agent, from }) => answerTo(agent ?? from),
    },
    {
      command: "marrow.message.copy",
      label: "Copy",
      run: ({ text }) => navigator.clipboard.writeText(text),
    },
  ]);
  defineMenu("work", [
    {
      command: "marrow.work.review",
      label: ({ verdict }) => (verdict === "waiting" ? "Review" : "Show"),
      when: ({ agent }) => seatOf(agent) !== undefined,
      run: review,
    },
    {
      command: "marrow.work.undo",
      label: "Undo what it did",
      when: ({ agent, verdict }) =>
        seatOf(agent) !== undefined && (verdict === "accepted" || verdict === "partly"),
      run: takeBack,
    },
  ]);
}
