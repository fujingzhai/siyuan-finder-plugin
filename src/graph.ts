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

const MAX_NODES = 60;
const HEIGHT = 190;

/**
 * 当前文档关系图：小型力导向布局，先跑完模拟再一次性绘制（静态、无闪烁）。
 * 节点可悬停看全名、单击打开对应文档。
 */
export function drawLocalGraph(
  canvas: HTMLCanvasElement,
  nodes: GraphNode[],
  links: GraphLink[],
  currentId: string,
  onOpen: (id: string) => void
): void {
  let kept = nodes;
  if (nodes.length > MAX_NODES) {
    kept = [...nodes]
      .sort((a, b) =>
        (b.id === currentId ? 1 : 0) - (a.id === currentId ? 1 : 0) || b.size - a.size)
      .slice(0, MAX_NODES);
  }
  const idSet = new Set(kept.map((n) => n.id));
  const edges = links.filter((l) => idSet.has(l.from) && idSet.has(l.to));

  const holder = canvas.parentElement;
  const w = Math.max(holder ? holder.clientWidth : 300, 240);
  const h = HEIGHT;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  const maxSize = Math.max(...kept.map((n) => n.size), 1);
  const sim: SimNode[] = kept.map((n, i) => {
    const ang = (i / Math.max(kept.length, 1)) * Math.PI * 2;
    const dist = n.id === currentId ? 0 : 55 + Math.random() * 30;
    return {
      id: n.id,
      label: n.label,
      x: w / 2 + Math.cos(ang) * dist,
      y: h / 2 + Math.sin(ang) * dist,
      vx: 0,
      vy: 0,
      r: n.id === currentId ? 7 : 3.5 + 3 * Math.sqrt(n.size / maxSize),
      current: n.id === currentId
    };
  });
  const index = new Map(sim.map((n) => [n.id, n]));
  const springs = edges
    .map((e) => [index.get(e.from)!, index.get(e.to)!] as const)
    .filter(([a, b]) => a && b && a !== b);

  for (let iter = 0; iter < 260; iter++) {
    const cool = 1 - iter / 260;
    for (let i = 0; i < sim.length; i++) {
      for (let j = i + 1; j < sim.length; j++) {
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
        const f = Math.min(1200 / d2, 6) * cool;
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
      const f = (d - 60) * 0.02 * cool;
      a.vx += (dx / d) * f;
      a.vy += (dy / d) * f;
      b.vx -= (dx / d) * f;
      b.vy -= (dy / d) * f;
    }
    for (const n of sim) {
      // 向中心轻拉避免飘出画布；当前文档固定在中心附近
      n.vx += (w / 2 - n.x) * 0.005 * cool;
      n.vy += (h / 2 - n.y) * 0.008 * cool;
      if (n.current) {
        n.vx += (w / 2 - n.x) * 0.05;
        n.vy += (h / 2 - n.y) * 0.05;
      }
      n.x += Math.max(Math.min(n.vx, 6), -6);
      n.y += Math.max(Math.min(n.vy, 6), -6);
      n.vx *= 0.6;
      n.vy *= 0.6;
      n.x = Math.min(Math.max(n.x, 12), w - 12);
      n.y = Math.min(Math.max(n.y, 14), h - 14);
    }
  }

  const style = getComputedStyle(canvas);
  const primary = style.getPropertyValue("--b3-theme-primary").trim() || "#3575f0";
  const fg = style.getPropertyValue("--b3-theme-on-surface").trim() || "#5f6368";
  const dim = style.getPropertyValue("--b3-theme-on-surface-light").trim() || "#9aa0a6";
  const showLabels = sim.length <= 40;

  const draw = (hover: SimNode | null): void => {
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = dim;
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 1;
    for (const [a, b] of springs) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (const n of sim) {
      ctx.beginPath();
      ctx.fillStyle = n.current || hover === n ? primary : dim;
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fill();
      if (showLabels || n.current || hover === n) {
        ctx.fillStyle = n.current || hover === n ? primary : fg;
        ctx.font = n.current ? "600 10px sans-serif" : "10px sans-serif";
        ctx.textAlign = "center";
        const label = n.label.length > 12 ? `${n.label.slice(0, 12)}…` : n.label;
        ctx.fillText(label, n.x, n.y + n.r + 11);
      }
    }
  };
  draw(null);

  const pick = (e: MouseEvent): SimNode | null => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    let best: SimNode | null = null;
    let bd = 12 * 12;
    for (const n of sim) {
      const d = (n.x - x) ** 2 + (n.y - y) ** 2;
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    return best;
  };
  let last: SimNode | null = null;
  canvas.addEventListener("mousemove", (e) => {
    const n = pick(e);
    if (n !== last) {
      last = n;
      draw(n);
      canvas.title = n ? n.label : "";
    }
    canvas.style.cursor = n ? "pointer" : "default";
  });
  canvas.addEventListener("mouseleave", () => {
    if (last) {
      last = null;
      draw(null);
    }
  });
  canvas.addEventListener("click", (e) => {
    const n = pick(e);
    if (n) onOpen(n.id);
  });
}
