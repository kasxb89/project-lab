import { useEffect, useRef, useState } from "react";
import {
  House,
  Users,
  Layers3,
  FileText,
  Settings2,
  Pause,
  Play,
  RotateCcw,
  Check,
  Clock3,
  Image,
  Video,
  Search,
  X,
  ArrowUpRight,
  ChevronRight,
} from "lucide-react";
import { RingScene } from "./RingScene.jsx";
import { TrendChart } from "./TrendChart.jsx";
const sections = [
  ["运营总览", House],
  ["用户管理", Users],
  ["模型管理", Layers3],
  ["用量记录", FileText],
  ["系统设置", Settings2],
];
const metrics = [
  ["今日调用", "12,840", "+5.8%"],
  ["积分消耗", "368,920.40", "+12.3%"],
  ["已到账充值", "¥2,460.00", "— 持平"],
  ["活跃用户", "286", "+4.0%"],
  ["任务成功率", "99.2%", "+0.3pct"],
  ["待核对任务", "3", "−25.0%"],
];
const rows = [
  ["01", "GPT Image 2", "图片", "12:26", "已完成", Image, "120.00"],
  ["02", "MiniMax H3", "视频", "12:18", "已完成", Video, "340.00"],
  ["03", "DeepSeek", "文字", "12:07", "已完成", FileText, "0.48"],
  ["04", "GPT Image 2", "图片", "11:54", "已完成", Image, "120.00"],
  ["05", "MiniMax H3", "视频", "11:48", "待核对", Video, "—"],
];
function useReduced() {
  const [r, set] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const m = matchMedia("(prefers-reduced-motion: reduce)"),
      f = () => set(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return r;
}
function Usage({ select, expanded = false }) {
  const [q, setQ] = useState(""),
    [pending, setPending] = useState(false);
  const list = rows.filter(
    (r) =>
      (!pending || r[4] === "待核对") &&
      r.slice(1, 5).join("").toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <section className="usage">
      <div className="section-head">
        <h2>{expanded ? "用量记录" : "最近用量"}</h2>
        <button className="text-button" aria-pressed={pending} onClick={() => setPending(!pending)}>
          {pending ? "查看全部" : "待核对"}
          <ChevronRight size={14} />
        </button>
      </div>
      {expanded && (
        <label className="search">
          <Search size={17} />
          <input
            placeholder="搜索模型、类型或状态"
            aria-label="搜索用量记录"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
      )}
      <table>
        <thead>
          <tr>
            <th>模型</th>
            <th>类型</th>
            <th>时间</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {list.map(([id, model, kind, time, state, Icon], i) => (
            <tr key={id}>
              <td>
                <button
                  className="record"
                  onClick={() => select(list[i])}
                  aria-label={`查看 ${time} ${model} 用量详情`}
                >
                  <Icon size={20} />
                  <span>{model}</span>
                </button>
              </td>
              <td>{kind}</td>
              <td>{time}</td>
              <td>
                <span className={`status ${state === "待核对" ? "pending" : ""}`}>
                  {state === "待核对" ? <Clock3 size={12} /> : <Check size={12} />} {state}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.length && <p className="note">没有匹配的记录</p>}
    </section>
  );
}
function Detail({ row, close }) {
  const ref = useRef(null);
  useEffect(() => {
    if (row && !ref.current.open) ref.current.showModal();
    else if (!row && ref.current.open) ref.current.close();
  }, [row]);
  return (
    <dialog
      ref={ref}
      onClose={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      {row && (
        <>
          <div className="dialog-top">
            <small>2026.12.09 / {row[3]}</small>
            <button className="icon-button" aria-label="关闭用量详情" onClick={close}>
              <X size={18} />
            </button>
          </div>
          <h2>{row[1]}</h2>
          <p className="note">{row[2]}创作 · 用量详情</p>
          <dl>
            <div>
              <dt>任务状态</dt>
              <dd>{row[4]}</dd>
            </div>
            <div>
              <dt>积分消耗</dt>
              <dd>{row[6]}</dd>
            </div>
            <div>
              <dt>记录来源</dt>
              <dd>Web 创作工作台</dd>
            </div>
          </dl>
          <p className="note">演示数据，不操作真实账户或余额。</p>
          <button className="primary" onClick={close}>
            返回总览
          </button>
        </>
      )}
    </dialog>
  );
}
export function App() {
  const [page, setPage] = useState("运营总览"),
    [playing, setPlaying] = useState(true),
    [replay, setReplay] = useState(0),
    [range, setRange] = useState("近7日"),
    [selected, setSelected] = useState(null);
  const reduced = useReduced(),
    active = playing && !reduced;
  return (
    <main className="app">
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          aria-label="电商-api 运营总览"
          onClick={(e) => {
            e.preventDefault();
            setPage("运营总览");
          }}
        >
          <img src="/assets/brand.svg" alt="" />
          <span>电商-api</span>
        </a>
        <nav aria-label="后台导航">
          {sections.map(([name, Icon]) => (
            <button
              className={`nav-item ${page === name ? "active" : ""}`}
              key={name}
              aria-label={name}
              aria-current={page === name ? "page" : undefined}
              onClick={() => setPage(name)}
            >
              <Icon size={21} />
              <span>{name}</span>
            </button>
          ))}
        </nav>
        <a
          className="credit"
          target="_blank"
          rel="noreferrer"
          href="https://github.com/QuantumNous/new-api"
        >
          Powered by New API · QuantumNous
        </a>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <span>管理后台</span>
            <span>/</span>
            <strong>{page}</strong>
          </div>
          <div className="utility">
            <span>演示数据</span>
            <time>2026年12月9日</time>
          </div>
        </header>
        <div className="split">
          <section className="scene" aria-label="黑金光环动画预览">
            <RingScene playing={active} replay={replay} />
            <div className="scene-controls">
              <button
                className="scene-button"
                disabled={reduced}
                aria-pressed={!active}
                onClick={() => setPlaying(!playing)}
              >
                {active ? <Pause size={14} /> : <Play size={14} />}
                <span>{reduced ? "已减少动态效果" : active ? "暂停动效" : "播放动效"}</span>
              </button>
              <button
                className="scene-button"
                aria-label="重播光环动画"
                onClick={() => {
                  setPlaying(true);
                  setReplay((v) => v + 1);
                }}
              >
                <RotateCcw size={14} />
                重播
              </button>
            </div>
          </section>
          <div className="data" key={page}>
            {page === "运营总览" && (
              <>
                <section className="metrics" aria-label="今日运营数据">
                  {metrics.map(([label, value, change], i) => (
                    <div className="metric" key={label} style={{ animationDelay: `${i * 45}ms` }}>
                      <h2>{label}</h2>
                      <p className="value">{value}</p>
                      <p className="change">
                        <span className={change.startsWith("+") ? "positive" : "neutral"}>
                          {change.startsWith("+") && <ArrowUpRight size={13} />} {change}
                        </span>
                        <span>较昨日</span>
                      </p>
                    </div>
                  ))}
                </section>
                <section className="trend">
                  <div className="section-head">
                    <h2>模型调用趋势</h2>
                    <div className="range" aria-label="趋势时间范围">
                      {["今日", "近7日", "近30日"].map((r) => (
                        <button aria-pressed={range === r} key={r} onClick={() => setRange(r)}>
                          {r}
                        </button>
                      ))}
                    </div>
                  </div>
                  <TrendChart range={range} />
                </section>
                <Usage select={setSelected} />
              </>
            )}
            {page === "用量记录" && <Usage select={setSelected} expanded />}
            {page === "用户管理" && (
              <section className="alternate">
                <div className="section-head">
                  <h2>用户管理</h2>
                  <small>演示工作区</small>
                </div>
                <div className="big-number">
                  <span>今日活跃用户</span>
                  <strong>286</strong>
                  <small>较昨日 +4.0%</small>
                </div>
                <table>
                  <thead>
                    <tr>
                      <th>创作账号</th>
                      <th>调用</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {["01", "02", "03", "04"].map((id, i) => (
                      <tr key={id}>
                        <td>演示创作账号 {id}</td>
                        <td>{[126, 82, 54, 39][i]}</td>
                        <td>
                          <span className="status">正常</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="note">演示数据，未连接真实用户资料。</p>
              </section>
            )}
            {page === "模型管理" && (
              <section className="alternate">
                <div className="section-head">
                  <h2>模型管理</h2>
                  <small>创作模型</small>
                </div>
                {[
                  ["GPT Image 2", "图片生成", Image],
                  ["MiniMax H3", "视频生成", Video],
                  ["DeepSeek", "文字创作", FileText],
                ].map(([name, kind, Icon]) => (
                  <div className="model-row" key={name}>
                    <Icon size={24} />
                    <div>
                      <h3>{name}</h3>
                      <p>{kind}</p>
                    </div>
                    <span className="status">预览</span>
                  </div>
                ))}
                <p className="note">模型条目仅用于预览，不创建真实模型调用。</p>
              </section>
            )}
            {page === "系统设置" && (
              <section className="alternate">
                <div className="section-head">
                  <h2>显示与动态效果</h2>
                </div>
                <div className="setting">
                  <div>
                    <h3>背景动效</h3>
                    <p>光环与金色光影缓慢流动</p>
                  </div>
                  <button
                    className="toggle"
                    role="switch"
                    aria-label="背景动效"
                    aria-checked={active}
                    disabled={reduced}
                    onClick={() => setPlaying(!playing)}
                  >
                    <span />
                  </button>
                </div>
                <div className="setting">
                  <div>
                    <h3>系统动态效果偏好</h3>
                    <p>
                      {reduced
                        ? "系统偏好减少动态效果，已静止背景。"
                        : "跟随系统设置，支持减少动态效果。"}
                    </p>
                  </div>
                </div>
                <p className="note">只控制当前视觉预览，不修改真实后台设置。</p>
              </section>
            )}
            <p className="mobile-credit">Powered by New API · QuantumNous</p>
          </div>
        </div>
      </div>
      <Detail row={selected} close={() => setSelected(null)} />
    </main>
  );
}
