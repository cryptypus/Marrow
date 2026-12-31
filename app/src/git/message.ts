import { create } from "zustand";

/** The message of the next commit, kept while other views are shown. */
export const useMessage = create<{ message: string }>()(() => ({ message: "" }));
