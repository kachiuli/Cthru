import { linkHorizontal } from 'd3-shape';

interface Point {
  x: number;
  y: number;
}
interface Connection {
  source: Point;
  target: Point;
}

const rowHeight = 69;
const top = 17;
const cardHeight = 56;
const curve = linkHorizontal<Connection, Point>()
  .x((point) => point.x)
  .y((point) => point.y);

/** Arrange a single level, keeping visible source and target labels clear of each other. */
export function layoutMap(width: number, count: number) {
  const canvasWidth = Math.max(450, width);
  const height = Math.max(300, top * 2 + count * rowHeight);
  const cardWidth = Math.min(212, Math.floor(canvasWidth * 0.348));
  const left = Math.max(18, Math.round((canvasWidth - cardWidth * 2) * 0.23));
  const right = canvasWidth - left - cardWidth;
  const center = height / 2;
  const parent = { x: left, y: center - cardHeight / 2 };
  const children = Array.from({ length: count }, (_, index) => {
    const y = center + (index - (count - 1) / 2) * rowHeight;
    const source = { x: left + cardWidth, y: center };
    const target = { x: right, y };
    const path = curve({ source, target }) ?? '';
    return { x: right, y: y - cardHeight / 2, path };
  });
  return { width: canvasWidth, height, cardWidth, parent, children };
}
