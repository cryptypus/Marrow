import { create } from "zustand";

import { host, isHostError } from "../host/bridge";
import { join } from "../utils/paths";

export interface LineComment {
  id: string;
  path: string;
  line: number;
  body: string;
  author: string;
  createdAt: number;
  resolved: boolean;
}

interface LineCommentsState {
  comments: LineComment[];
}

export const useLineComments = create<LineCommentsState>()(() => ({
  comments: [],
}));

const COMMENTS_FILE = ".marrow/review-comments.json";

export function addLineComment(
  path: string,
  line: number,
  body: string,
  author = "user",
): LineComment {
  const comment: LineComment = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    path,
    line,
    body: body.trim(),
    author,
    createdAt: Date.now(),
    resolved: false,
  };
  useLineComments.setState((state) => ({
    comments: [...state.comments, comment],
  }));
  return comment;
}

export function toggleLineCommentResolved(id: string): void {
  useLineComments.setState((state) => ({
    comments: state.comments.map((c) => (c.id === id ? { ...c, resolved: !c.resolved } : c)),
  }));
}

export function removeLineComment(id: string): void {
  useLineComments.setState((state) => ({
    comments: state.comments.filter((c) => c.id !== id),
  }));
}

export function commentsForFile(path: string): LineComment[] {
  return useLineComments.getState().comments.filter((c) => c.path === path);
}

export async function loadLineComments(projectRoot: string): Promise<LineComment[]> {
  try {
    const bytes = await host.read(join(projectRoot, COMMENTS_FILE));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!Array.isArray(parsed)) return [];
    const comments = parsed.filter(
      (item): item is LineComment =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as LineComment).id === "string" &&
        typeof (item as LineComment).path === "string" &&
        typeof (item as LineComment).line === "number" &&
        typeof (item as LineComment).body === "string",
    );
    useLineComments.setState({ comments });
    return comments;
  } catch (error) {
    if (isHostError(error) && error.code === "EntryNotFound") {
      useLineComments.setState({ comments: [] });
      return [];
    }
    throw error;
  }
}

export async function saveLineComments(projectRoot: string): Promise<void> {
  const { comments } = useLineComments.getState();
  const data = new TextEncoder().encode(JSON.stringify(comments, null, 2));
  await host.write(join(projectRoot, COMMENTS_FILE), data, { create: true, overwrite: true });
}
