import { linkHorizontal } from "d3-shape";

export interface Point {
  x: number;
  y: number;
}
export interface EdgePathOptions {
  /** Separates parallel edges while preserving their shared endpoints. */
  offset?: number;
}
interface Connection {
  source: Point;
  target: Point;
}

const curve = linkHorizontal<Connection, Point>()
  .x((point) => point.x)
  .y((point) => point.y);

export function edgePath(
  source: Point,
  target: Point,
  { offset = 0 }: EdgePathOptions = {},
) {
  if (Math.abs(target.x - source.x) < 80) {
    const bend = Math.max(source.x, target.x) + 70 + Math.abs(offset);
    return `M${source.x},${source.y} C${bend},${source.y + offset * 0.3} ${bend},${target.y + offset * 0.3} ${target.x},${target.y}`;
  }
  if (offset) {
    const midpoint = (source.x + target.x) / 2;
    return `M${source.x},${source.y} C${midpoint},${source.y + offset} ${midpoint},${target.y + offset} ${target.x},${target.y}`;
  }
  return curve({ source, target }) ?? "";
}

export function edgeLabelPoint(
  source: Point,
  target: Point,
  offset = 0,
): Point {
  return {
    x: (source.x + target.x) / 2,
    y: (source.y + target.y) / 2 + offset * 0.75,
  };
}
