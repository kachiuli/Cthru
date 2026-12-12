export interface Point {
  x: number;
  y: number;
}
export interface EdgePathOptions {
  /** Separates parallel edges while preserving their shared endpoints. */
  offset?: number;
}
const rounded = (n: number) => Math.round(n * 1000) / 1000;

export function edgePath(
  source: Point,
  target: Point,
  { offset = 0 }: EdgePathOptions = {},
) {
  if (Math.abs(target.x - source.x) < 80) {
    const bend = Math.max(source.x, target.x) + 70 + Math.abs(offset);
    return `M${source.x},${source.y} C${bend},${source.y + offset * 0.3} ${bend},${target.y + offset * 0.3} ${target.x},${target.y}`;
  }
  const midpoint = (source.x + target.x) / 2;
  if (offset)
    return `M${source.x},${source.y} C${midpoint},${source.y + offset} ${midpoint},${target.y + offset} ${target.x},${target.y}`;
  const x = rounded(midpoint);
  const y1 = rounded(source.y), y2 = rounded(target.y);
  return `M${rounded(source.x)},${y1}C${x},${y1},${x},${y2},${rounded(target.x)},${y2}`;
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
