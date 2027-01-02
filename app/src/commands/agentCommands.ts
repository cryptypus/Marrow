/** Commands for agents and models. All but the first are there only while AI is on. */
import { controlTalk, newTalk, openChat, useChat } from "../agents/chat";
import { pickNotificationPreferences } from "../agents/chatNotifications";
import { setDismissed, useFolded } from "../agents/boardView";
import { type ProgramId, PROGRAMS, newTask, startProgram, stopAllAgents } from "../agents/actions";
import { useAiPage } from "../agents/AiEditor";
import { editHere, registerActions } from "../agents/doAction";
import { acceptAiEdit, discardAiEdit, isEditingWithAi } from "../agents/inline";
import { pickAgentToFollow, stopFollowingAgent, useFollowed } from "../agents/follow";
import { openGroupChat } from "../agents/groupChat";
import { reviewBranch, reviewUncommitted } from "../agents/codeReview";
import { summariseBranch } from "../agents/doAction";
import { addJob } from "../agents/jobs";
import { addFact } from "../agents/memory";
import { useGit } from "../git/store";
import { startTeam } from "../agents/team";
import { isAiOn, review, toReview, trustChanged, useAgents } from "../agents/store";
import { registerLocalModelCommands } from "../agents/localModels";
import { setUpPrompt } from "../agents/setUpPrompt";
import { openDocument } from "../documents/documents";
import { activeCodeEditor } from "../editors/active";
import { useEditors } from "../stores/editors";
import { terminalText, useTerminals } from "../terminals/terminals";
import type { SentAlong } from "../host/agents";
import { LONGEST } from "../agents/context";
import { confirmDone, inform } from "../stores/notifications";
import { pick, useOverlay } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { isTrusted, rememberTrust } from "../stores/session";
import { changeSetting, setting } from "../stores/settings";
import { useShell } from "../stores/shell";
import { relativeTo } from "../utils/paths";
import { registerCommand, registerCommands } from "./registry";

const isOn = () => isAiOn() && useAgents.getState().isOn;
const openPalette = (text: string) => () => useOverlay.getState().show({ kind: "palette", text });
const openPage = (part?: string) => {
  useAiPage.setState({ part });
  useEditors.getState().open({ type: "ai" });
};

export function registerAgentCommands(showView: (view: "agents") => void) {
  registerLocalModelCommands();
  registerCommands("AI", {
    "marrow.ai.turnOn": {
      title: "Turn On Agents and AI",
      enabled: () => !isAiOn(),
      run: async () => {
        await changeSetting("ai.enabled", true);
        if (projectRoot() === null) inform("Agents and chat work in a folder. Open one.");
        else showView("agents");
      },
    },
    "marrow.ai.turnOff": {
      title: "Turn Off Agents and AI",
      enabled: isAiOn,
      run: () => changeSetting("ai.enabled", undefined),
    },
    "marrow.ai.setUp": {
      title: "Models and Set-Up",
      enabled: isAiOn,
      run: () => openPage("models"),
    },
    "marrow.index.search": {
      title: "Search the Index…",
      enabled: isOn,
      run: openPalette("%"),
    },
    "marrow.index.meaning": {
      title: "Search by Meaning…",
      enabled: () => isOn() && setting("ai.model.meaning") !== "",
      run: openPalette("~"),
    },
    "marrow.review.uncommitted": {
      title: "Review My Changes",
      enabled: () => isOn() && useGit.getState().availability === "ready",
      run: reviewUncommitted,
    },
    "marrow.review.branch": {
      title: "Review This Branch…",
      enabled: () => isOn() && useGit.getState().status?.commit !== undefined,
      run: reviewBranch,
    },
    "marrow.git.summariseBranch": {
      title: "Summarise This Branch…",
      enabled: () => isOn() && useGit.getState().status?.commit !== undefined,
      run: summariseBranch,
    },
    "marrow.jobs.add": { title: "Give a Team a Task for Later…", enabled: isOn, run: addJob },
    "marrow.team.start": {
      title: "Give a Task to a Team…",
      enabled: isOn,
      run: () => startTeam(),
    },
    "marrow.team.roles": {
      title: "Roles and Workflows",
      enabled: isOn,
      run: () => openPage("roles"),
    },
    "marrow.memory.show": {
      title: "Project Memory",
      enabled: isOn,
      run: () => openPage("memory"),
    },
    "marrow.memory.add": { title: "Remember for This Project…", enabled: isOn, run: addFact },
    "marrow.ai.log": { title: "What Agents Did", enabled: isOn, run: () => openPage("log") },
    "workbench.action.chat.open": {
      title: "Toggle Chat",
      keys: "mod+alt+i",
      inTerminal: true,
      enabled: isOn,
      run: () => {
        const isShown = useShell.getState().layout.chat.visible;
        const hasFocus = document.activeElement?.closest('[data-region="chat"]') != null;
        if (isShown && hasFocus) useShell.getState().toggleChat();
        else openChat();
      },
    },
    "workbench.action.chat.toggle": {
      title: "Show or Hide Chat",
      enabled: isOn,
      run: () => {
        if (useShell.getState().layout.chat.visible) useShell.getState().toggleChat();
        else openChat();
      },
    },
    "workbench.action.chat.newChat": {
      title: "New Conversation",
      enabled: isOn,
      run: () => {
        newTalk("ask");
        openChat();
      },
    },
    "inlineChat.start": {
      title: "Edit with AI",
      keys: "mod+i",
      when: "editorFocus && !editorReadonly",
      enabled: () => isOn() && activeCodeEditor()?.getModel() != null,
      run: editHere,
    },
    "inlineChat.acceptChanges": {
      title: "Accept the AI's Edit",
      keys: "mod+enter",
      when: "editorFocus && aiEditOpen",
      enabled: isEditingWithAi,
      run: acceptAiEdit,
    },
    "inlineChat.discard": {
      title: "Discard the AI's Edit",
      enabled: isEditingWithAi,
      run: discardAiEdit,
    },
    "marrow.ai.trust": {
      title: "Trust This Project's Instructions",
      enabled: () => {
        const root = projectRoot();
        return isOn() && root !== null && !isTrusted(root);
      },
      run: async () => {
        await rememberTrust(projectRoot()!);
        await trustChanged();
      },
    },
  });
  registerActions();
  const addToChat = (added: SentAlong) => {
    useChat.setState((state) => ({
      added: [...state.added.filter(({ label }) => label !== added.label), added],
    }));
    openChat();
  };
  registerCommand("marrow.ai.addFile", {
    category: "AI",
    title: "Send a File to the Chat",
    hidden: true,
    enabled: isOn,
    run: async ({ path }) => {
      const model = await openDocument({ type: "file", path });
      const label = relativeTo(path, projectRoot()).replaceAll("\\", "/");
      if (model) addToChat({ label, path: label, text: model.getValue().slice(0, LONGEST) });
      else inform("Only text can be sent.");
    },
  });
  registerCommand("marrow.ai.addTerminal", {
    category: "AI",
    title: "Send a Terminal's Output to the Chat",
    hidden: true,
    enabled: isOn,
    run: ({ terminal, selected }) => {
      const name = useTerminals.getState().all[terminal]?.name ?? "";
      const text = selected || terminalText(terminal, 120).trim();
      addToChat({ label: `Terminal ${name}`, path: null, text });
    },
  });
  for (const section of [
    "tasks",
    "finished",
    "messages",
    "review",
    "kept",
    "directors",
    "agents",
  ]) {
    const part = "agents." + section;
    registerCommand("marrow.toggle." + part, {
      category: "Agents",
      title: "Toggle Section",
      hidden: true,
      enabled: isOn,
      run: () => useFolded.setState((state) => ({ [part]: !state[part] })),
    });
  }
  registerCommand("marrow.agents.dismiss", {
    category: "Agents",
    title: "Dismiss Finished Item",
    hidden: true,
    enabled: isOn,
    run: (key) => {
      if (key) setDismissed(projectRoot(), key);
    },
  });
  registerCommands("Agents", {
    "marrow.agents.restoreFinished": {
      title: "Restore Dismissed Tasks and Work",
      enabled: isOn,
      run: () => setDismissed(projectRoot()),
    },
    "marrow.view.agents": {
      title: "Agents",
      enabled: isOn,
      inTerminal: true,
      run: () => showView("agents"),
    },
    "marrow.agents.chat": { title: "Open Group Chat", enabled: isOn, run: openGroupChat },
    "marrow.agents.notifications": {
      title: "Notification Preferences…",
      enabled: isOn,
      run: pickNotificationPreferences,
    },
    "marrow.agents.new": {
      title: "New Agent",
      enabled: isOn,
      run: () => {
        newTalk("agent");
        openChat();
      },
    },
    "marrow.agents.connect": {
      title: "Connect an Agent…",
      enabled: isOn,
      run: () => openPage("programs"),
    },
    "marrow.agents.copyPrompt": {
      title: "Copy a Prompt That Connects an Agent",
      enabled: isOn,
      run: async () => {
        await navigator.clipboard.writeText(await setUpPrompt());
        confirmDone("Copied the prompt");
      },
    },
    "marrow.agents.newTask": { title: "New Task…", enabled: isOn, run: newTask },
    "marrow.agents.stopAll": {
      title: "Force Stop All My Agents",
      enabled: isOn,
      run: stopAllAgents,
    },
    "marrow.agents.forceStopChat": {
      title: "Force Stop the Current Chat",
      enabled: () => useChat.getState().talk?.isBusy === true,
      run: () => controlTalk("stop"),
    },
    "marrow.agents.follow": {
      title: "Follow an Agent…",
      enabled: () =>
        isOn() && (useAgents.getState().view?.agents.some(({ mood }) => mood !== "gone") ?? false),
      run: pickAgentToFollow,
    },
    "marrow.agents.stopFollowing": {
      title: "Stop Following the Agent",
      enabled: () => useFollowed.getState().id !== undefined,
      run: stopFollowingAgent,
    },
    "marrow.agents.pause": {
      title: "Pause the Agent in the Chat",
      enabled: () => useChat.getState().talk?.isBusy === true,
      run: () => controlTalk("pause"),
    },
    "marrow.agents.review": {
      title: "Review Work…",
      enabled: () => toReview(useAgents.getState().view).length > 0,
      run: () => {
        const works = toReview(useAgents.getState().view);
        const [first] = works;
        if (works.length === 1 && first) return review(first);
        pick(
          "Which work?",
          works.map((work) => ({
            label: work.intent,
            detail: work.name,
            run: () => review(work),
          })),
        );
      },
    },
    "marrow.agents.start": {
      title: "Start a Program Here…",
      enabled: isOn,
      run: () =>
        pick(
          "They reach Marrow once they are connected",
          (Object.keys(PROGRAMS) as ProgramId[]).flatMap((id) => [
            { label: `Start ${PROGRAMS[id].name}`, run: () => startProgram(id) },
            { label: `Continue ${PROGRAMS[id].name}`, run: () => startProgram(id, true) },
          ]),
        ),
    },
  });
}
