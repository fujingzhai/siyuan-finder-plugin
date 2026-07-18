import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum
} from "d3-force";
import type { GraphLink, GraphNode } from "./api";

interface SimNode extends SimulationNodeDatum {
  id: string;
  label: string;
  size: number;
  degree: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  current: boolean;
}

type SimLink = SimulationLinkDatum<SimNode>;

const MAX_NODES = 120;
const OBSIDIAN_PURPLE = "#7c3aed";
const OBSIDIAN_PURPLE_DARK = "#6d28d9";
const OBSIDIAN_PURPLE_SOFT = "#a78bfa";
const OBSIDIAN_PURPLE_LINE = "#c4b5fd";

/** 同一画布重复绘制时先解绑旧监听，避免叠加。 */
const cleanups = new WeakMap<HTMLCanvasElement, () => void>();

/** 画布移除前主动释放模拟器、ResizeObserver 与交互监听。 */
export function destroyLocalGraph(canvas: HTMLCanvasElement): void {
  cleanups.get(canvas)?.();
  cleanups.delete(canvas);
}

/** 当前文档关系图：持续力导向、标签避让、平滑缩放与节点拖动再平衡。 */
export function drawLocalGraph(
  canvas: HTMLCanvasElement,
  nodes: GraphNode[],
  links: GraphLink[],
  currentId: string,
  onOpen: (id: string) => void,
  minHeight = 180
): void {
  destroyLocalGraph(canvas);

  let kept = nodes;
  if (nodes.length > MAX_NODES) {
    kept = [...nodes]
      .sort((a, b) =>
        (b.id === currentId ? 1 : 0) - (a.id === currentId ? 1 : 0) || b.size - a.size)
      .slice(0, MAX_NODES);
  }
  const idSet = new Set(kept.map((node) => node.id));
  const edges = links.filter((link) =>
    link.from !== link.to && idSet.has(link.from) && idSet.has(link.to));
  const degree = new Map<string, number>();
  for (const edge of edges) {
    degree.set(edge.from, (degree.get(edge.from) || 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) || 0) + 1);
  }

  const holder = canvas.parentElement;
  const count = kept.length;
  const dense = count > 36;
  const measureWidth = (): number => Math.max(
    Math.round(canvas.getBoundingClientRect().width || holder?.clientWidth || 320),
    240
  );
  const measureHeight = (width: number): number => {
    const byCount = count <= 10 ? 176 : count <= 24 ? 210 : count <= 48 ? 246 : 286;
    const wideBonus = width >= 420 && count > 10 ? 18 : 0;
    return Math.max(minHeight, byCount + wideBonus);
  };

  let width = measureWidth();
  let height = measureHeight(width);
  const dpr = window.devicePixelRatio || 1;
  const resizeCanvas = (): void => {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.height = `${height}px`;
  };
  resizeCanvas();
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const maxSize = Math.max(...kept.map((node) => node.size), 1);
  const orbit = Math.min(width, height) * (dense ? 0.34 : 0.29);
  const simNodes: SimNode[] = kept.map((node, index) => {
    const angle = index * Math.PI * (3 - Math.sqrt(5));
    const distance = node.id === currentId
      ? 0
      : orbit * (0.45 + 0.55 * Math.sqrt(index / Math.max(count - 1, 1)));
    const scaled = Math.sqrt(Math.max(node.size, 1) / maxSize);
    return {
      id: node.id,
      label: node.label,
      size: node.size,
      degree: degree.get(node.id) || 0,
      x: width / 2 + Math.cos(angle) * distance,
      y: height / 2 + Math.sin(angle) * distance,
      vx: 0,
      vy: 0,
      r: node.id === currentId ? 4.8 : (dense ? 1.8 : 2.1) + scaled * (dense ? 1.25 : 1.6),
      current: node.id === currentId
    };
  });
  const nodeIndex = new Map(simNodes.map((node) => [node.id, node]));
  const simLinks: SimLink[] = edges.map((edge) => ({ source: edge.from, target: edge.to }));

  const neighbors = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (!neighbors.has(edge.from)) neighbors.set(edge.from, new Set());
    if (!neighbors.has(edge.to)) neighbors.set(edge.to, new Set());
    neighbors.get(edge.from)!.add(edge.to);
    neighbors.get(edge.to)!.add(edge.from);
  }

  const linkDistance = count <= 12 ? 68 : count <= 30 ? 58 : dense ? 42 : 50;
  const xForce = forceX<SimNode>(width / 2).strength(dense ? 0.028 : 0.02);
  const yForce = forceY<SimNode>(height / 2).strength(dense ? 0.034 : 0.024);
  const simulation = forceSimulation<SimNode>(simNodes)
    .alphaDecay(0.035)
    .velocityDecay(0.38)
    .force("link", forceLink<SimNode, SimLink>(simLinks)
      .id((node) => node.id)
      .distance(linkDistance)
      .strength(dense ? 0.22 : 0.28))
    .force("charge", forceManyBody<SimNode>()
      .strength(dense ? -58 : count <= 12 ? -115 : -82)
      .distanceMin(10)
      .distanceMax(dense ? 210 : 260))
    .force("collide", forceCollide<SimNode>()
      .radius((node) => node.r + (dense ? 5 : 7))
      .strength(0.8)
      .iterations(2))
    .force("x", xForce)
    .force("y", yForce)
    .stop();

  // 首屏先离线收敛，避免打开预览时节点持续乱跳；拖动节点时再重新加热。
  simulation.tick(count > 60 ? 210 : count > 30 ? 180 : 150);

  const style = getComputedStyle(canvas);
  const foreground = style.getPropertyValue("--b3-theme-on-surface").trim() || "#5f6368";
  const muted = style.getPropertyValue("--b3-theme-on-surface-light").trim() || "#9aa0a6";

  let scale = 1;
  let translateX = 0;
  let translateY = 0;
  let hover: SimNode | null = null;
  let viewTouched = false;
  let drawFrame = 0;

  const fitView = (): void => {
    if (!simNodes.length) return;
    const minX = Math.min(...simNodes.map((node) => node.x - node.r));
    const maxX = Math.max(...simNodes.map((node) => node.x + node.r));
    const minY = Math.min(...simNodes.map((node) => node.y - node.r));
    const maxY = Math.max(...simNodes.map((node) => node.y + node.r));
    const graphWidth = Math.max(maxX - minX, 1);
    const graphHeight = Math.max(maxY - minY, 1);
    scale = Math.min(1.08, Math.max(0.48, Math.min(
      (width - 54) / graphWidth,
      (height - 54) / graphHeight
    )));
    translateX = width / 2 - ((minX + maxX) / 2) * scale;
    translateY = height / 2 - ((minY + maxY) / 2) * scale;
  };
  fitView();

  const resolveLink = (end: SimLink["source"]): SimNode | null => {
    if (typeof end === "string" || typeof end === "number") return nodeIndex.get(String(end)) || null;
    return end as SimNode;
  };

  const overlaps = (
    box: { left: number; right: number; top: number; bottom: number },
    occupied: Array<{ left: number; right: number; top: number; bottom: number }>
  ): boolean => occupied.some((other) => !(
    box.right + 4 < other.left || box.left - 4 > other.right ||
    box.bottom + 3 < other.top || box.top - 3 > other.bottom
  ));

  const drawLabels = (related: Set<string> | null): void => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const baseBudget = count <= 12 ? count : count <= 24 ? 14 : count <= 48 ? 10 : 7;
    const zoomBudget = Math.min(count, Math.round(baseBudget * Math.max(1, scale * 1.35)));
    const priority = [...simNodes].sort((a, b) => {
      const score = (node: SimNode): number =>
        (node === hover ? 1e6 : 0) + (node.current ? 5e5 : 0) +
        (related?.has(node.id) ? 1e5 : 0) + node.degree * 100 + node.size;
      return score(b) - score(a);
    });
    const candidates = related
      ? priority.filter((node) => related.has(node.id)).slice(0, Math.max(zoomBudget, 12))
      : priority.slice(0, zoomBudget);
    const occupied: Array<{ left: number; right: number; top: number; bottom: number }> = [];

    for (const node of candidates) {
      const important = node.current || node === hover;
      const fontSize = important ? 11 : 10;
      const maxChars = important ? 22 : (scale >= 1.35 ? 20 : 15);
      const label = node.label.length > maxChars ? `${node.label.slice(0, maxChars)}…` : node.label;
      ctx.font = `${important ? "600 " : ""}${fontSize}px sans-serif`;
      const textWidth = Math.ceil(ctx.measureText(label).width);
      const sx = node.x * scale + translateX;
      const sy = node.y * scale + translateY;
      const radius = Math.max(node.r * scale, 2);
      const placements = [
        { x: sx, y: sy + radius + fontSize + 4, align: "center" as CanvasTextAlign },
        { x: sx, y: sy - radius - 5, align: "center" as CanvasTextAlign },
        { x: sx + radius + 6, y: sy + fontSize / 3, align: "left" as CanvasTextAlign },
        { x: sx - radius - 6, y: sy + fontSize / 3, align: "right" as CanvasTextAlign }
      ];
      let chosen: typeof placements[number] | null = null;
      let chosenBox: { left: number; right: number; top: number; bottom: number } | null = null;
      for (const placement of placements) {
        const left = placement.align === "left"
          ? placement.x
          : placement.align === "right" ? placement.x - textWidth : placement.x - textWidth / 2;
        const box = {
          left,
          right: left + textWidth,
          top: placement.y - fontSize,
          bottom: placement.y + 2
        };
        if (box.left < 4 || box.right > width - 4 || box.top < 3 || box.bottom > height - 3) continue;
        if (!overlaps(box, occupied)) {
          chosen = placement;
          chosenBox = box;
          break;
        }
      }
      // 当前节点与正在悬停的节点必须有标题；其余标题宁缺毋滥。
      if (!chosen && important) {
        chosen = placements[0];
        chosenBox = {
          left: chosen.x - textWidth / 2,
          right: chosen.x + textWidth / 2,
          top: chosen.y - fontSize,
          bottom: chosen.y + 2
        };
      }
      if (!chosen || !chosenBox) continue;
      occupied.push(chosenBox);
      ctx.globalAlpha = related && !related.has(node.id) ? 0.15 : (important ? 0.98 : 0.78);
      ctx.fillStyle = important ? OBSIDIAN_PURPLE : foreground;
      ctx.textAlign = chosen.align;
      ctx.fillText(label, chosen.x, chosen.y);
    }
    ctx.globalAlpha = 1;
  };

  const draw = (): void => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(translateX, translateY);
    ctx.scale(scale, scale);

    const related = hover ? new Set([hover.id, ...(neighbors.get(hover.id) || [])]) : null;
    ctx.lineWidth = 0.8 / scale;
    for (const link of simLinks) {
      const source = resolveLink(link.source);
      const target = resolveLink(link.target);
      if (!source || !target) continue;
      const lit = !!hover && (source === hover || target === hover);
      ctx.strokeStyle = lit ? OBSIDIAN_PURPLE : OBSIDIAN_PURPLE_LINE;
      ctx.globalAlpha = related ? (lit ? 0.62 : 0.07) : 0.34;
      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();
    }

    for (const node of simNodes) {
      const focused = !related || related.has(node.id);
      ctx.globalAlpha = focused ? 1 : 0.13;
      ctx.beginPath();
      ctx.fillStyle = node === hover
        ? OBSIDIAN_PURPLE_DARK
        : node.current ? OBSIDIAN_PURPLE : OBSIDIAN_PURPLE_SOFT;
      ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    drawLabels(related);
  };

  const scheduleDraw = (): void => {
    if (drawFrame) return;
    drawFrame = window.requestAnimationFrame(() => {
      drawFrame = 0;
      draw();
    });
  };
  simulation.on("tick", scheduleDraw);
  draw();

  const toWorld = (event: MouseEvent): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - translateX) / scale,
      y: (event.clientY - rect.top - translateY) / scale
    };
  };
  const pick = (event: MouseEvent): SimNode | null => {
    const point = toWorld(event);
    let best: SimNode | null = null;
    let bestDistance = (10 / scale) ** 2;
    for (const node of simNodes) {
      const distance = (node.x - point.x) ** 2 + (node.y - point.y) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = node;
      }
    }
    return best;
  };

  let dragNode: SimNode | null = null;
  let panning = false;
  let moved = 0;
  let lastX = 0;
  let lastY = 0;

  const releaseDrag = (): void => {
    if (dragNode) {
      dragNode.fx = null;
      dragNode.fy = null;
      simulation.alphaTarget(0).alpha(Math.max(simulation.alpha(), 0.28)).restart();
    }
    dragNode = null;
    panning = false;
    canvas.style.cursor = hover ? "pointer" : "default";
  };

  const onMouseDown = (event: MouseEvent): void => {
    moved = 0;
    lastX = event.clientX;
    lastY = event.clientY;
    dragNode = pick(event);
    panning = !dragNode;
    if (dragNode) {
      dragNode.fx = dragNode.x;
      dragNode.fy = dragNode.y;
      simulation.alphaTarget(0.2).alpha(Math.max(simulation.alpha(), 0.32)).restart();
    }
  };
  const onMouseMove = (event: MouseEvent): void => {
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    if (dragNode || panning) moved += Math.abs(dx) + Math.abs(dy);
    if (dragNode && moved > 2) {
      viewTouched = true;
      const point = toWorld(event);
      dragNode.fx = point.x;
      dragNode.fy = point.y;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.style.cursor = "grabbing";
      scheduleDraw();
      return;
    }
    if (panning && moved > 2) {
      viewTouched = true;
      translateX += dx;
      translateY += dy;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.style.cursor = "grabbing";
      scheduleDraw();
      return;
    }
    const node = pick(event);
    if (node !== hover) {
      hover = node;
      canvas.title = node?.label || "";
      scheduleDraw();
    }
    canvas.style.cursor = node ? "pointer" : "default";
  };
  const onMouseUp = (event: MouseEvent): void => {
    const clicked = moved <= 4;
    const target = dragNode || pick(event);
    releaseDrag();
    if (clicked && target) onOpen(target.id);
  };
  const onMouseLeave = (): void => {
    releaseDrag();
    if (hover) {
      hover = null;
      canvas.title = "";
      scheduleDraw();
    }
  };
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    viewTouched = true;
    const rect = canvas.getBoundingClientRect();
    const cursorX = event.clientX - rect.left;
    const cursorY = event.clientY - rect.top;
    const sensitivity = event.deltaMode === 1 ? 0.018 : event.deltaMode === 2 ? 0.12 : 0.001;
    const delta = Math.max(-0.16, Math.min(0.16, -event.deltaY * sensitivity));
    const factor = Math.pow(2, delta);
    const nextScale = Math.min(3, Math.max(0.55, scale * factor));
    translateX = cursorX - ((cursorX - translateX) * nextScale) / scale;
    translateY = cursorY - ((cursorY - translateY) * nextScale) / scale;
    scale = nextScale;
    scheduleDraw();
  };

  let resizeFrame = 0;
  const resizeObserver = new ResizeObserver(() => {
    window.cancelAnimationFrame(resizeFrame);
    resizeFrame = window.requestAnimationFrame(() => {
      const nextWidth = measureWidth();
      const nextHeight = measureHeight(nextWidth);
      if (nextWidth === width && nextHeight === height) return;
      if (viewTouched) {
        translateX += (nextWidth - width) / 2;
        translateY += (nextHeight - height) / 2;
      }
      width = nextWidth;
      height = nextHeight;
      resizeCanvas();
      xForce.x(width / 2);
      yForce.y(height / 2);
      if (!viewTouched) fitView();
      scheduleDraw();
    });
  });
  if (holder) resizeObserver.observe(holder);

  canvas.addEventListener("mousedown", onMouseDown);
  canvas.addEventListener("mousemove", onMouseMove);
  canvas.addEventListener("mouseup", onMouseUp);
  canvas.addEventListener("mouseleave", onMouseLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  cleanups.set(canvas, () => {
    simulation.stop();
    resizeObserver.disconnect();
    window.cancelAnimationFrame(drawFrame);
    window.cancelAnimationFrame(resizeFrame);
    canvas.removeEventListener("mousedown", onMouseDown);
    canvas.removeEventListener("mousemove", onMouseMove);
    canvas.removeEventListener("mouseup", onMouseUp);
    canvas.removeEventListener("mouseleave", onMouseLeave);
    canvas.removeEventListener("wheel", onWheel);
  });
}
