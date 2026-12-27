import { useLayoutEffect, useState, type RefObject } from "react";

// Source cards grow with concurrent requests and wrapped names. Measure the
// rendered centers so each connection follows its card, including on resize.
export function useMapLayout(
  board: RefObject<HTMLDivElement | null>,
  sourceOrder: string,
) {
  const [layout, setLayout] = useState({ height: 1, centers: [] as number[] });
  useLayoutEffect(() => {
    const graph = board.current;
    if (!graph) return;
    const cards = graph.querySelectorAll<HTMLElement>(".map-source");
    function measure() {
      if (!graph?.offsetHeight) return;
      const centers = [];
      for (const card of cards) {
        centers.push(card.offsetTop + card.offsetHeight / 2);
      }
      setLayout({ height: graph.offsetHeight, centers });
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(graph);
    for (const card of cards) observer.observe(card);
    return () => observer.disconnect();
  }, [board, sourceOrder]);
  return layout;
}
