import { useEffect, useRef, useState } from "react";
const data = {
  近7日: {
    v: [9800, 12400, 11200, 15600, 20100, 16300, 12840],
    l: ["12.03", "12.04", "12.05", "12.06", "12.07", "12.08", "12.09"],
    max: 24000,
  },
  今日: {
    v: [420, 180, 920, 1860, 3580, 4200, 1680],
    l: ["00:00", "02:00", "04:00", "06:00", "08:00", "10:00", "12:00"],
    max: 6000,
  },
  近30日: {
    v: [6200, 8400, 7100, 12100, 9800, 13500, 12400, 15100, 11200, 15600, 20100, 12840],
    l: ["11.10", "", "11.15", "", "11.20", "", "11.25", "", "11.30", "", "12.05", "12.09"],
    max: 24000,
  },
};
export function TrendChart({ range }) {
  const ref = useRef(null),
    box = useRef(null);
  const [tip, setTip] = useState(null);
  useEffect(() => {
    const c = ref.current,
      x = c.getContext("2d");
    const draw = () => {
      const { width: w, height: h } = c.getBoundingClientRect(),
        d = Math.min(devicePixelRatio || 1, 2);
      if (!w || !h) return;
      c.width = w * d;
      c.height = h * d;
      x.scale(d, d);
      const s = data[range],
        left = 45,
        right = 25,
        top = 12,
        bottom = 30,
        pw = w - left - right,
        ph = h - top - bottom;
      x.font = '12px "Public Sans",sans-serif';
      x.textBaseline = "middle";
      for (let i = 0; i <= 6; i++) {
        const y = top + (i * ph) / 6;
        x.strokeStyle = "#343c3c";
        x.lineWidth = 0.65;
        x.setLineDash([2, 3]);
        x.beginPath();
        x.moveTo(left, y);
        x.lineTo(w - right, y);
        x.stroke();
        x.setLineDash([]);
        x.fillStyle = "#a8afa8";
        x.textAlign = "right";
        x.fillText(Math.round(s.max * (1 - i / 6)).toLocaleString("en-US"), left - 9, y);
      }
      const p = s.v.map((v, i) => [left + (i * pw) / (s.v.length - 1), top + ph * (1 - v / s.max)]);
      x.beginPath();
      x.moveTo(p[0][0], top + ph);
      p.forEach((q) => x.lineTo(...q));
      x.lineTo(p.at(-1)[0], top + ph);
      x.closePath();
      x.fillStyle = "rgba(222,182,114,.09)";
      x.fill();
      x.beginPath();
      p.forEach((q, i) => (i ? x.lineTo(...q) : x.moveTo(...q)));
      x.strokeStyle = "#dfb779";
      x.lineWidth = 1.8;
      x.lineJoin = "round";
      x.stroke();
      p.forEach(([a, b], i) => {
        x.beginPath();
        x.fillStyle = "#e8c38a";
        x.arc(a, b, 3.4, 0, Math.PI * 2);
        x.fill();
        x.fillStyle = "#a8afa8";
        x.textAlign = "center";
        x.fillText(s.l[i], a, h - 10);
      });
    };
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    draw();
    return () => ro.disconnect();
  }, [range]);
  return (
    <div
      ref={box}
      className="chart"
      onPointerLeave={() => setTip(null)}
      onPointerMove={(e) => {
        const r = box.current.getBoundingClientRect(),
          s = data[range],
          i = Math.max(
            0,
            Math.min(
              s.v.length - 1,
              Math.round(((e.clientX - r.left - 45) / (r.width - 70)) * (s.v.length - 1)),
            ),
          );
        setTip({
          x: Math.max(60, Math.min(r.width - 70, e.clientX - r.left)),
          y: Math.max(15, e.clientY - r.top - 50),
          label: s.l[i] || "区间采样",
          value: s.v[i],
        });
      }}
    >
      <canvas ref={ref} role="img" aria-label={`${range}调用趋势：${data[range].v.join("、")}`} />
      {tip && (
        <div className="chart-tip" style={{ left: tip.x, top: tip.y }}>
          <span>{tip.label}</span>
          <strong>{tip.value.toLocaleString("en-US")} 次</strong>
        </div>
      )}
    </div>
  );
}
