"use client";

import { type ComponentProps, useEffect, useRef } from "react";

const SETTLE_MS = 700;

/**
 * Around a list whose rows leave when their button was pressed. The next row then slides under the pointer, so for a moment
 * after a row left, or moved, presses in the list do nothing: a second click must not decide about somebody else.
 */
export function SteadyList(props: Omit<ComponentProps<"div">, "ref" | "onClickCapture">) {
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef(-Infinity);
  useEffect(() => {
    if (!list.current) return;
    const watch = new MutationObserver((changes) => {
      if (changes.some((change) => [...change.removedNodes].some((node) => node instanceof Element && (node.matches("li, tr") || node.querySelector("li, tr"))))) moved.current = performance.now();
    });
    watch.observe(list.current, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return (
    <div
      {...props}
      ref={list}
      onClickCapture={(event) => {
        if (performance.now() - moved.current > SETTLE_MS) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
