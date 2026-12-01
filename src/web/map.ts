import { linkHorizontal } from 'd3-shape';

export interface Point {
  x: number;
  y: number;
}
interface Connection {
  source: Point;
  target: Point;
}

const curve = linkHorizontal<Connection, Point>()
  .x((point) => point.x)
  .y((point) => point.y);

export function edgePath(source: Point, target: Point) {
  if (Math.abs(target.x - source.x) < 80) {
    const bend = Math.max(source.x, target.x) + 70;
    return `M${source.x},${source.y} C${bend},${source.y} ${bend},${target.y} ${target.x},${target.y}`;
  }
  return curve({ source, target }) ?? '';
}
