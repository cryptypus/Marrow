import { CircleUserRound } from "lucide-react";
import { useMemo } from "react";

import type { Person } from "../host/bridge";
import { colorOf } from "./cursors";
import { initialsOf, type Visitor, visitors as findVisitors } from "./people";
import { isSafeAvatarDataUrl } from "./profile";
import { sharedPath, useLive } from "./store";

interface FaceProps {
  person: Person;
  size?: number;
  /** Filled for someone who changes something, and only a ring for someone who looks. */
  outlined?: boolean;
  title?: string;
}

/** One person: their profile picture if set, otherwise letters of their name in their colour. */
export function Face({ person, size = 16, outlined = false, title }: FaceProps) {
  const color = colorOf(person);
  const avatar = person.avatar && isSafeAvatarDataUrl(person.avatar) ? person.avatar : "";
  const label =
    title ?? (person.username ? `${person.name} (@${person.username})` : person.name);
  return (
    <span
      title={label}
      className={`grid flex-none place-items-center overflow-hidden rounded-full font-semibold ${person.isAway ? "opacity-45" : ""}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(8, Math.round(size * 0.5)),
        lineHeight: 1,
        ...(avatar
          ? { boxShadow: `0 0 0 1.5px ${color}` }
          : outlined
            ? { color, boxShadow: `inset 0 0 0 1.5px ${color}` }
            : { background: color, color: "var(--background)" }),
      }}
    >
      {avatar ? (
        <img src={avatar} alt="" className="h-full w-full object-cover" />
      ) : (
        initialsOf(person.name)
      )}
    </span>
  );
}

/** Local user's own avatar preview for the Activity Bar and Profile dialog. */
export function ProfileAvatar({
  avatar,
  name,
  size = 22,
}: {
  avatar: string;
  name: string;
  size?: number;
}) {
  const safeAvatar = avatar && isSafeAvatarDataUrl(avatar) ? avatar : "";
  if (safeAvatar) {
    return (
      <span
        className="grid flex-none place-items-center overflow-hidden rounded-full border border-control"
        style={{ width: size, height: size }}
      >
        <img src={safeAvatar} alt="" className="h-full w-full object-cover" />
      </span>
    );
  }
  if (name.trim() !== "") {
    return (
      <span
        className="grid flex-none place-items-center rounded-full bg-active font-semibold text-primary"
        style={{
          width: size,
          height: size,
          fontSize: Math.max(9, Math.round(size * 0.44)),
          lineHeight: 1,
        }}
      >
        {initialsOf(name)}
      </span>
    );
  }
  return <CircleUserRound size={size} strokeWidth={1.5} className="flex-none text-secondary" />;
}

/** Who is somewhere. More than fit become a number. */
export function Faces({ visitors, most = 3 }: { visitors: Visitor[]; most?: number }) {
  if (visitors.length === 0) return null;
  const shown = visitors.length > most ? visitors.slice(0, most - 1) : visitors;
  const rest = visitors.length - shown.length;
  const words = visitors
    .map(({ person, isEditing }) => `${person.name} ${isEditing ? "edits" : "looks at"} this`)
    .join("\n");
  return (
    <span
      title={words}
      aria-label={words}
      role="img"
      className="flex flex-none items-center gap-0.5"
    >
      {shown.map(({ person, isEditing }) => (
        <Face key={person.id} person={person} size={14} outlined={!isEditing} title={words} />
      ))}
      {rest > 0 && <span className="text-[10px] text-secondary">+{rest}</span>}
    </span>
  );
}

const NOBODY: Visitor[] = [];

/** Who is in one file. */
export function useVisitors(path: string | undefined): Visitor[] {
  const presences = useLive((state) => state.presences);
  const paths = useLive((state) => state.paths);
  const edited = useLive((state) => state.edited);
  const projects = useLive((state) => state.projects);
  const current = useLive((state) => state.current);
  return useMemo(() => {
    if (path === undefined || current === undefined) return NOBODY;
    const shared = sharedPath(path, projects[current]);
    if (shared === undefined) return NOBODY;
    return findVisitors({ presences, paths, edited, projects, current }).get(shared) ?? NOBODY;
  }, [path, presences, paths, edited, projects, current]);
}
