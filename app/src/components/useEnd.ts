import { type RefObject, useEffect, useRef } from "react";

/** Stays at the end while something is added, unless the user has scrolled up. */
export function useEnd(box: RefObject<HTMLDivElement | null>) {
  const isAtEnd = useRef(true);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onScroll = () => {
      isAtEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
    };
    const follow = () => {
      if (isAtEnd.current) element.scrollTop = element.scrollHeight;
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(follow);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [box]);
}
