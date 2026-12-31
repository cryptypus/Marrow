/** Dialog for setting the user's display name, Tailscale username and profile picture. */
import { Dialog } from "radix-ui";
import { type ChangeEvent, type FormEvent, useRef, useState } from "react";

import { messageOf } from "../host/bridge";
import { confirmDone } from "../stores/notifications";
import { ProfileAvatar } from "./Faces";
import {
  closeProfile,
  EMPTY_PROFILE,
  encodeAvatarFile,
  normalizeUsername,
  saveProfile,
  useProfile,
  USERNAME_MAX,
  validateDisplayName,
  validateUsername,
} from "./profile";
import { useLive } from "./store";

export function ProfileDialog() {
  const open = useProfile((state) => state.open);
  const profile = useProfile((state) => state.profile);
  if (!open) return null;
  return (
    <ProfileForm
      key={`${profile.displayName}\0${profile.username}\0${profile.avatar.length}`}
    />
  );
}

function ProfileForm() {
  const current = useProfile((state) => state.profile);
  const network = useLive((state) => state.network);
  const [displayName, setDisplayName] = useState(current.displayName);
  const [username, setUsername] = useState(current.username);
  const [avatar, setAvatar] = useState(current.avatar);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const selfIdentity = network?.selfIdentity;
  const tailscaleIdentity = selfIdentity
    ? `${selfIdentity.login || selfIdentity.displayName} on ${selfIdentity.deviceName}`
    : undefined;
  const fallbackName = selfIdentity?.displayName || "";
  const previewName = displayName.trim() || normalizeUsername(username) || fallbackName;
  const hasCustom = displayName.trim() !== "" || username.trim() !== "" || avatar !== "";

  const onPickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(undefined);
    try {
      const encoded = await encodeAvatarFile(file);
      setAvatar(encoded);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const nameErr = validateDisplayName(displayName);
    if (nameErr) {
      setError(nameErr);
      return;
    }
    const userErr = validateUsername(username);
    if (userErr) {
      setError(userErr);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await saveProfile({ displayName, username, avatar });
      confirmDone("Profile saved");
      closeProfile();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  const onReset = () => {
    setDisplayName(EMPTY_PROFILE.displayName);
    setUsername(EMPTY_PROFILE.username);
    setAvatar(EMPTY_PROFILE.avatar);
    setError(undefined);
  };

  return (
    <Dialog.Root open onOpenChange={(isOpen) => !isOpen && closeProfile()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="overlay fixed top-20 left-1/2 z-50 flex max-h-[calc(100vh-8rem)] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-4 overflow-y-auto p-5 outline-none"
        >
          <div>
            <Dialog.Title className="text-base font-semibold">Profile</Dialog.Title>
            <p className="mt-0.5 text-xs text-secondary">
              Shared with people on your Tailscale network in live projects.
            </p>
          </div>

          <form className="flex flex-col gap-4" onSubmit={(event) => void onSubmit(event)}>
            <div className="flex items-center gap-4">
              <ProfileAvatar avatar={avatar} name={previewName} size={56} />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    className="button"
                    onClick={() => fileRef.current?.click()}
                  >
                    {avatar ? "Change picture…" : "Choose picture…"}
                  </button>
                  {avatar && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => {
                        setAvatar("");
                        setError(undefined);
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
                <p className="text-xs text-secondary">
                  Resized to 96×96 PNG (up to 48 kB).
                </p>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  aria-label="Choose profile picture"
                  className="hidden"
                  onChange={(event) => void onPickFile(event)}
                />
              </div>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs text-secondary">Display name</span>
              <input
                type="text"
                aria-label="Display name"
                className="field w-full"
                value={displayName}
                placeholder={fallbackName || "How others see your name"}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  if (error) setError(undefined);
                }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-xs text-secondary">Username (across Tailscale)</span>
              <div className="flex items-center gap-1.5">
                <span aria-hidden className="text-secondary">
                  @
                </span>
                <input
                  type="text"
                  aria-label="Username"
                  className="field data min-w-0 flex-1"
                  maxLength={USERNAME_MAX}
                  spellCheck={false}
                  autoComplete="off"
                  value={username}
                  placeholder="handle"
                  onChange={(event) => {
                    setUsername(event.target.value);
                    if (error) setError(undefined);
                  }}
                />
              </div>
            </label>

            {tailscaleIdentity && (
              <p className="text-xs text-secondary wrap-anywhere">
                Tailscale identity: <span className="data">{tailscaleIdentity}</span>
              </p>
            )}

            {error && (
              <p role="alert" className="text-xs text-critical">
                {error}
              </p>
            )}

            <div className="flex items-center gap-2 pt-1">
              {hasCustom && (
                <button type="button" className="button mr-auto" onClick={onReset}>
                  Reset
                </button>
              )}
              <button
                type="button"
                className={`button ${hasCustom ? "" : "ml-auto"}`}
                onClick={closeProfile}
              >
                Cancel
              </button>
              <button type="submit" disabled={saving} className="button button-primary">
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
