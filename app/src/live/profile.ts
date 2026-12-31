/** Local user profile (display name, Tailscale username and picture), synced over live projects. */
import { create } from "zustand";

import { host, type Profile } from "../host/bridge";

export const EMPTY_PROFILE: Profile = { username: "", displayName: "", avatar: "" };
export const AVATAR_MAX_PX = 96;
export const AVATAR_MAX_BYTES = 48 * 1024;
export const USERNAME_MAX = 32;
export const DISPLAY_NAME_MAX = 64;

const PNG_PREFIX = "data:image/png;base64,";
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const USERNAME_ALLOWED = /^[A-Za-z0-9._-]+$/;

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

export function validateUsername(raw: string): string | undefined {
  const value = normalizeUsername(raw);
  if (value === "") return undefined;
  if (value.length > USERNAME_MAX) return `Use at most ${USERNAME_MAX} characters.`;
  if (!USERNAME_ALLOWED.test(value)) {
    return "Use letters, numbers, dots, underscores or dashes.";
  }
  return undefined;
}

export function validateDisplayName(raw: string): string | undefined {
  const value = raw.trim();
  if (value === "") return undefined;
  const characters = [...value];
  if (characters.length > DISPLAY_NAME_MAX) return `Use at most ${DISPLAY_NAME_MAX} characters.`;
  if (characters.some((char) => /\p{Cc}/u.test(char))) {
    return "Display name must be a single line.";
  }
  return undefined;
}

/** Checks that an avatar string is a bounded PNG data URL before rendering or sending it. */
export function isSafeAvatarDataUrl(value: string): boolean {
  if (value === "") return true;
  // Each group of three PNG bytes takes four base64 characters.
  const maxLength = PNG_PREFIX.length + 4 * Math.ceil(AVATAR_MAX_BYTES / 3);
  if (value.length > maxLength || !value.startsWith(PNG_PREFIX)) return false;
  const payload = value.slice(PNG_PREFIX.length);
  return payload.length > 0 && payload.length % 4 === 0 && BASE64.test(payload);
}

/** Center-crops and scales an image file to a PNG data URL within the 96x96 / 48 KiB limit. */
export async function encodeAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Choose an image file (PNG, JPEG, WebP or GIF).");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (width <= 0 || height <= 0) throw new Error("The picture could not be read.");
    const side = Math.min(width, height);
    const sx = Math.floor((width - side) / 2);
    const sy = Math.floor((height - side) / 2);

    for (const target of [AVATAR_MAX_PX, 80, 64, 48, 32]) {
      const size = Math.min(target, side);
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This window could not resize the picture.");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, sx, sy, side, side, 0, 0, size, size);
      const dataUrl = canvas.toDataURL("image/png");
      if (isSafeAvatarDataUrl(dataUrl)) return dataUrl;
    }
    throw new Error("This picture is still too large after resizing. Try a simpler image.");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The picture could not be read."));
    image.src = src;
  });
}

interface ProfileStore {
  profile: Profile;
  loaded: boolean;
  open: boolean;
}

export const useProfile = create<ProfileStore>()(() => ({
  profile: EMPTY_PROFILE,
  loaded: false,
  open: false,
}));

export async function loadProfile(): Promise<Profile> {
  try {
    const found = await host.getProfile();
    const profile: Profile = {
      username: found.username ?? "",
      displayName: found.displayName ?? "",
      avatar: isSafeAvatarDataUrl(found.avatar ?? "") ? (found.avatar ?? "") : "",
    };
    useProfile.setState({ profile, loaded: true });
    return profile;
  } catch {
    useProfile.setState({ loaded: true });
    return useProfile.getState().profile;
  }
}

export async function saveProfile(next: Profile): Promise<Profile> {
  const clean: Profile = {
    username: normalizeUsername(next.username),
    displayName: next.displayName.trim(),
    avatar: next.avatar.trim(),
  };
  const nameError = validateDisplayName(clean.displayName);
  if (nameError) throw new Error(nameError);
  const userError = validateUsername(clean.username);
  if (userError) throw new Error(userError);
  if (!isSafeAvatarDataUrl(clean.avatar)) {
    throw new Error("Profile picture must be a PNG up to 48 KiB.");
  }
  const saved = await host.setProfile(clean);
  const profile: Profile = {
    username: saved.username ?? "",
    displayName: saved.displayName ?? "",
    avatar: isSafeAvatarDataUrl(saved.avatar ?? "") ? (saved.avatar ?? "") : "",
  };
  useProfile.setState({ profile, loaded: true });
  return profile;
}

export function openProfile() {
  if (!useProfile.getState().loaded) void loadProfile();
  useProfile.setState({ open: true });
}

export function closeProfile() {
  useProfile.setState({ open: false });
}
