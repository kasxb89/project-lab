import { useEffect, useRef, useState } from "react";
const vert =
  "attribute vec2 pos; varying vec2 uv; void main(){uv=pos*.5+.5;gl_Position=vec4(pos,0.,1.);}";
// Relight the real generated photograph. No drawn replacement for the artwork.
const frag = `precision highp float;uniform sampler2D photo;uniform vec2 size;uniform float time;varying vec2 uv;
void main(){vec2 p=uv-.5;p.y-=.04;p/=1.30;float a=sin(time*.17)*.035;p=mat2(cos(a),-sin(a),sin(a),cos(a))*p;p.x+=sin(time*.12)*.025*p.y;float r=size.x/size.y;vec2 q=p*vec2(max(1.,r/(2./3.)),max(1.,(2./3.)/r))+.5;vec3 bg=vec3(.0314,.0431,.0471);if(q.x<0.||q.x>1.||q.y<0.||q.y>1.){gl_FragColor=vec4(bg,1.);return;}vec3 c=texture2D(photo,q).rgb;float m=smoothstep(.06,.55,dot(c,vec3(.299,.587,.114)));float light=pow(max(0.,cos(atan(q.y-.5,q.x-.5)-time*.34)),28.);c*=1.02+.04*sin(time*.2)+light*.7*m;float edge=smoothstep(0.,.05,min(min(q.x,1.-q.x),min(q.y,1.-q.y)));gl_FragColor=vec4(mix(bg,c,edge),1.);}`;
export function RingScene({ playing, replay }) {
  const ref = useRef(null),
    clock = useRef(0),
    lastReplay = useRef(replay);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (lastReplay.current !== replay) {
      clock.current = 0;
      lastReplay.current = replay;
    }
    const el = ref.current,
      g = el.getContext("webgl", {
        alpha: false,
        antialias: false,
        preserveDrawingBuffer: true,
        powerPreference: "low-power",
      });
    if (!g) return;
    let stopped = false,
      frame = 0,
      last = 0,
      texture,
      observer,
      program,
      vs,
      fs,
      buffer;
    const compile = (type, source) => {
      const s = g.createShader(type);
      g.shaderSource(s, source);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) {
        g.deleteShader(s);
        throw Error("Scene unavailable");
      }
      return s;
    };
    try {
      vs = compile(g.VERTEX_SHADER, vert);
      fs = compile(g.FRAGMENT_SHADER, frag);
      program = g.createProgram();
      g.attachShader(program, vs);
      g.attachShader(program, fs);
      g.linkProgram(program);
      if (!g.getProgramParameter(program, g.LINK_STATUS)) throw Error("Scene unavailable");
      g.useProgram(program);
      buffer = g.createBuffer();
      g.bindBuffer(g.ARRAY_BUFFER, buffer);
      g.bufferData(
        g.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        g.STATIC_DRAW,
      );
      const p = g.getAttribLocation(program, "pos");
      g.enableVertexAttribArray(p);
      g.vertexAttribPointer(p, 2, g.FLOAT, false, 0, 0);
    } catch {
      if (program) g.deleteProgram(program);
      if (vs) g.deleteShader(vs);
      if (fs) g.deleteShader(fs);
      setReady(false);
      return;
    }
    const t = g.getUniformLocation(program, "time"),
      size = g.getUniformLocation(program, "size");
    const paint = () => {
      if (!texture || stopped) return;
      g.viewport(0, 0, el.width, el.height);
      g.uniform2f(size, el.width, el.height);
      g.uniform1f(t, clock.current);
      g.drawArrays(g.TRIANGLES, 0, 6);
    };
    const resize = () => {
      const r = el.getBoundingClientRect(),
        d = Math.min(devicePixelRatio || 1, 1.5);
      el.width = Math.round(r.width * d);
      el.height = Math.round(r.height * d);
      paint();
    };
    const tick = (stamp) => {
      if (stopped) return;
      if (!last) last = stamp;
      if (stamp - last >= 32) {
        clock.current += Math.min((stamp - last) / 1000, 0.1);
        last = stamp;
        paint();
      }
      frame = requestAnimationFrame(tick);
    };
    const visibility = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (playing && !document.hidden) frame = requestAnimationFrame(tick);
    };
    const image = new Image();
    image.onload = () => {
      if (stopped) return;
      texture = g.createTexture();
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, texture);
      g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGB, g.RGB, g.UNSIGNED_BYTE, image);
      g.uniform1i(g.getUniformLocation(program, "photo"), 0);
      resize();
      setReady(true);
      observer = new ResizeObserver(resize);
      observer.observe(el);
      document.addEventListener("visibilitychange", visibility);
      visibility();
    };
    image.onerror = () => setReady(false);
    image.src = "/assets/obsidian-ring.png";
    return () => {
      stopped = true;
      image.onload = null;
      image.onerror = null;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      if (texture) g.deleteTexture(texture);
      g.deleteBuffer(buffer);
      g.deleteProgram(program);
      g.deleteShader(vs);
      g.deleteShader(fs);
    };
  }, [playing, replay]);
  return (
    <div className="ring-stage" data-renderer={ready ? "webgl" : "image"} data-playing={playing}>
      <img
        className="ring-fallback"
        src="/assets/obsidian-ring.png"
        alt="香槟金边缘光照亮黑色金属光环"
      />
      <canvas
        className={ready ? "ring-canvas ready" : "ring-canvas"}
        ref={ref}
        aria-hidden="true"
      />
    </div>
  );
}
