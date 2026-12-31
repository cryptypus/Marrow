/** The ActivityBar profile icon, ProfileDialog, and Face avatar rendering in headless Edge. */
import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/jetbrains-mono";
import "../../src/themes/theme.css";

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { Tooltip } from "radix-ui";
import { createRoot } from "react-dom/client";

import "../../src/commands/all";
import { ActivityBar } from "../../src/components/ActivityBar";
import type { Person, Profile } from "../../src/host/bridge";
import { Face } from "../../src/live/Faces";
import { ProfileDialog } from "../../src/live/ProfileDialog";
import { useProfile } from "../../src/live/profile";

let stored: Profile = { username: "", displayName: "", avatar: "" };

mockWindows("window-1");
mockIPC((command, args) => {
  if (command === "get_profile") return stored;
  if (command === "set_profile") {
    stored = (args as { profile: Profile }).profile;
    return stored;
  }
  return undefined;
});

declare global {
  interface Window {
    profileLook: {
      stored: () => Profile;
    };
  }
}

window.profileLook = {
  stored: () => stored,
};

function Harness() {
  const profile = useProfile((state) => state.profile);
  const person: Person = {
    id: 1,
    login: "aditya@example.com",
    name: profile.displayName || "Aditya",
    ...(profile.username ? { username: profile.username } : {}),
    ...(profile.avatar ? { avatar: profile.avatar } : {}),
    device: "laptop",
    role: "editor",
    isHost: true,
    color: 0,
    isAway: false,
  };
  return (
    <Tooltip.Provider delayDuration={500}>
      <div className="flex h-screen w-screen bg-sidebar">
        <ActivityBar />
        <main className="flex flex-1 items-center justify-center gap-4 bg-editor p-6">
          <div data-testid="peer-face">
            <Face person={person} size={32} />
          </div>
          <span>{person.name}</span>
          {person.username && <span>@{person.username}</span>}
        </main>
        <ProfileDialog />
      </div>
    </Tooltip.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
