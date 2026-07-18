import type { GraphLink, GraphNode } from "./api";

interface SimNode {
  id: string;
  label: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  current: boolean;
}

const MAX_NODES = 120;

/** 同一画布重复绘制时先解绑旧监听，避免叠加 */
const cleanups = new WeakMap<HTMLCanvasElement, () => void>();

/** 画布移除前主动释放 ResizeObserver 与交互监听。 */
export function destroyLocalGraph(canvas: HTMLCanvasElement): void {
  cleanups.get(canvas)?.();
  cleanups.delete(canvas);
}

/**
 * 当前文档关系图，交互向 Obsidian 靠齐：
 * 悬停高亮节点及其邻居、其余淡出；滚轮缩放；拖空白平移；拖节点重摆；单击打开文档。
 * 节点多时自动缩小节点、收紧布局、只在悬停/放大时显示标签。
 */
export function drawLocalGraph(
  canvas: HTMLCanvasElement,
  nodes: GraphNode[],
  links: GraphLink[],
  currentId: string,
  onOpen: (id: string) => void,
  height = 190
): void {
  destroyLocalGraph(canvas);

  let kept = nodes;
  if (nodes.length > MAX_NODES) {
    kept = [...nodes]
      .sort((a, b) =>
        (b.id === currentId ? 1 : 0) - (a.id === currentId ? 1 : 0) || b.size - a.size)
      .slice(0, MAX_NODES);
  }
  const idSet = new Set(kept.map((n) => n.id));
  const edges = links.filter((l) => idSet.has(l.from) && idSet.has(l.to) && l.from !== l.to);

  const holder = canvas.parentElement;
  const measureWidth = (): number => Math.max(Math.round(canvas.getBoundingClientRect().width || holder?.clientWidth || 300), 240);
  const measureHeight = (width: number): number => width >= 420 ? Math.max(height, 280) : height;
  let w = measureWidth();
  let h = measureHeight(w);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const N = kept.length;
  const dense = N > 40;
  const maxSize = Math.max(...kept.map((n) => n.size), 1);
  const rScale = dense ? 0.75 : 1;
  const sim: SimNode[] = kept.map((n, i) => {
    const ang = (i / Math.max(N, 1)) * Math.PI * 2;
    const dist = n.id === currentId ? 0 : (dense ? 70 : 55) + Math.random() * 30;
    return {
      id: n.id,
      label: n.label,
      x: w / 2 + Math.cos(ang) * dist,
      y: h / 2 + Math.sin(ang) * dist,
      vx: 0,
      vy: 0,
      r: (n.id === currentId ? 6.5 : 2.6 + 3.4 * Math.sqrt(n.size / maxSize)) * rScale,
      current: n.id === currentId
    };
  });
  const index = new Map(sim.map((n) => [n.id, n]));
  const springs = edges
    .map((e) => [index.get(e.from)!, index.get(e.to)!] as const)
    .filter(([a, b]) => a && b);

  // 邻接表：悬停时高亮邻居用
  const neighbors = new Map<string, Set<string>>();
  for (const e of edges) {
    (neighbors.get(e.from) || neighbors.set(e.from, new Set()).get(e.from)!).add(e.to);
    (neighbors.get(e.to) || neighbors.set(e.to, new Set()).get(e.to)!).add(e.from);
  }

  // 力导向：参数随节点数收紧，节点多时布局更紧凑
  const repulsion = Math.min(1500, 9000 / Math.max(N, 6) + 250);
  const linkDist = dense ? 42 : 60;
  const iterations = dense ? 220 : 260;
  for (let iter = 0; iter < iterations; iter++) {
    const cool = 1 - iter / iterations;
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const a = sim[i];
        const b = sim[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) {
          dx = Math.random() - 0.5;
          dy = Math.random() - 0.5;
          d2 = 0.25;
        }
        const d = Math.sqrt(d2);
        const f = Math.min(repulsion / d2, 6) * cool;
        a.vx += (dx / d) * f;
        a.vy += (dy / d) * f;
        b.vx -= (dx / d) * f;
        b.vy -= (dy / d) * f;
      }
    }
    for (const [a, b] of springs) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.max(Math.sqrt(dx * dx + dy * dy), 0.1);
      const f = (d - linkDist) * 0.02 * cool;
      a.vx += (dx / d) * f;
      a.vy += (dy / d) * f;
      b.vx -= (dx / d) * f;
      b.vy -= (dy / d) * f;
    }
    for (const n of sim) {
      n.vx += (w / 2 - n.x) * 0.005 * cool;
      n.vy += (h / 2 - n.y) * 0.009 * cool;
      if (n.current) {
        n.vx += (w / 2 - n.x) * 0.05;
        n.vy += (h / 2 - n.y) * 0.05;
      }
      n.x += Math.max(Math.min(n.vx, 6), -6);
      n.y += Math.max(Math.min(n.vy, 6), -6);
      n.vx *= 0.6;
      n.vy *= 0.6;
    }
  }

  const style = getComputedStyle(canvas);
  const primary = style.getPropertyValue("--b3-theme-primary").trim() || "#3575f0";
  const fg = style.getPropertyValue("--b3-theme-on-surface").trim() || "#5f6368";
  const dim = style.getPropertyValue("--b3-theme-on-surface-light").trim() || "#9aa0a6";

  // 视图变换：缩放 + 平移
  let k = 1;
  let tx = 0;
  let ty = 0;
  let hover: SimNode | null = null;
  let viewTouched = false;

  const fitView = (): void => {
    if (!sim.length) return;
    const minX = Math.min(...sim.map((n) => n.x - n.r));
    const maxX = Math.max(...sim.map((n) => n.x + n.r));
    const minY = Math.min(...sim.map((n) => n.y - n.r));
    const maxY = Math.max(...sim.map((n) => n.y + n.r));
    const graphW = Math.max(maxX - minX, 1);
    const graphH = Math.max(maxY - minY, 1);
    k = Math.min(1, Math.max(0.35, Math.min((w - 44) / graphW, (h - 44) / graphH)));
    tx = w / 2 - ((minX + maxX) / 2) * k;
    ty = h / 2 - ((minY + maxY) / 2) * k;
  };
  fitView();

  const draw = (): void => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.translate(tx, ty);
    ctx.scale(k, k);

    const related = hover
      ? new Set([hover.id, ...(neighbors.get(hover.id) || [])])
      : null;

    // 连线：悬停时相关线用主题色提亮，其余压暗
    ctx.lineWidth = 1 / k;
    for (const [a, b] of springs) {
      const lit = related && (a === hover || b === hover);
      ctx.strokeStyle = lit ? primary : dim;
      ctx.globalAlpha = related ? (lit ? 0.65 : 0.05) : 0.25;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // 节点：悬停时非邻居整体淡出（Obsidian 式聚焦）
    const baseLabels = N <= 30 || k >= 1.4;
    for (const n of sim) {
      const inFocus = !related || related.has(n.id);
      ctx.globalAlpha = inFocus ? 1 : 0.12;
      ctx.beginPath();
      ctx.fillStyle = n.current || n === hover ? primary : dim;
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fill();

      const showLabel = related ? related.has(n.id) : (baseLabels || n.current);
      if (showLabel) {
        ctx.globalAlpha = inFocus ? 0.9 : 0.12;
        ctx.fillStyle = n.current || n === hover ? primary : fg;
        const px = Math.max(9, 10 / Math.sqrt(k));
        ctx.font = `${n.current ? "600 " : ""}${px}px sans-serif`;
        ctx.textAlign = "center";
        const label = n.label.length > 14 ? `${n.label.slice(0, 14)}…` : n.label;
        ctx.fillText(label, n.x, n.y + n.r + px + 2);
      }
    }
    ctx.globalAlpha = 1;
  };
  draw();

  const toWorld = (e: MouseEvent): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left - tx) / k,
      y: (e.clientY - rect.top - ty) / k
    };
  };
  const pick = (e: MouseEvent): SimNode | null => {
    const p = toWorld(e);
    let best: SimNode | null = null;
    let bd = (12 / k) ** 2;
    for (const n of sim) {
      const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    return best;
  };

  let dragNode: SimNode | null = null;
  let panning = false;
  let moved = 0;
  let lastX = 0;
  let lastY = 0;

  const onMouseDown = (e: MouseEvent): void => {
    moved = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    dragNode = pick(e);
    panning = !dragNode;
  };
  const onMouseMove = (e: MouseEvent): void => {
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (dragNode || panning) moved += Math.abs(dx) + Math.abs(dy);
    if (dragNode && moved > 2) {
      viewTouched = true;
      dragNode.x += dx / k;
      dragNode.y += dy / k;
      lastX = e.clientX;
      lastY = e.clientY;
      draw();
      return;
    }
    if (panning && moved > 2) {
      viewTouched = true;
      tx += dx;
      ty += dy;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.style.cursor = "grabbing";
      draw();
      return;
    }
    const n = pick(e);
    if (n !== hover) {
      hover = n;
      draw();
      canvas.title = n ? n.label : "";
    }
    canvas.style.cursor = n ? "pointer" : "default";
  };
  const onMouseUp = (e: MouseEvent): void => {
    const wasClick = moved <= 4;
    const target = dragNode;
    dragNode = null;
    panning = false;
    canvas.style.cursor = "default";
    if (wasClick) {
      const n = target || pick(e);
      if (n) onOpen(n.id);
    }
  };
  const onMouseLeave = (): void => {
    dragNode = null;
    panning = false;
    if (hover) {
      hover = null;
      draw();
    }
  };
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    viewTouched = true;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nk = Math.min(Math.max(k * factor, 0.4), 3.5);
    tx = cx - ((cx - tx) * nk) / k;
    ty = cy - ((cy - ty) * nk) / k;
    k = nk;
    draw();
  };

  let resizeFrame = 0;
  const resizeObserver = new ResizeObserver(() => {
    window.cancelAnimationFrame(resizeFrame);
    resizeFrame = window.requestAnimationFrame(() => {
      const nextW = measureWidth();
      const nextH = measureHeight(nextW);
      if (nextW === w && nextH === h) return;
      w = nextW;
      h = nextH;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.height = `${h}px`;
      if (!viewTouched) fitView();
      draw();
    });
  });
  if (holder) resizeObserver.observe(holder);

  canvas.addEventListener("mousedown", onMouseDown);
  canvas.addEventListener("mousemove", onMouseMove);
  canvas.addEventListener("mouseup", onMouseUp);
  canvas.addEventListener("mouseleave", onMouseLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  cleanups.set(canvas, () => {
    resizeObserver.disconnect();
    window.cancelAnimationFrame(resizeFrame);
    canvas.removeEventListener("mousedown", onMouseDown);
    canvas.removeEventListener("mousemove", onMouseMove);
    canvas.removeEventListener("mouseup", onMouseUp);
    canvas.removeEventListener("mouseleave", onMouseLeave);
    canvas.removeEventListener("wheel", onWheel);
  });
}
