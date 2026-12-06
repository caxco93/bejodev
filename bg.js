// Floating background blobs, drawn in one fragment shader.
// Each blob is shaded on its own and alpha-composited (no summed field), and
// the physics keeps them apart, so they never merge.
(() => {
  const canvas = document.getElementById("bg");
  const gl = canvas.getContext("webgl", {
    antialias: false,
    alpha: false,
    powerPreference: "low-power",
  });
  if (!gl) return; // the page background colour is the fallback

  const SCALE = 0.25; // render at 1/4 resolution; the glow is soft anyway
  const GAP = 0.6; // min centre distance, as a fraction of the summed radii
  const PUSH_RADIUS = 0.5; // mouse influence, in screen heights
  const PUSH = 0.32; // mouse acceleration (screen heights / s^2)
  const MAX_SPEED = 0.14; // screen heights / s
  const MARGIN = 0.1; // how far a blob may drift past the screen edge
  const SPACE = 0.012; // pull toward the emptiest part of the screen (screen heights / s^2)
  const GRID_X = 12; // coarse grid used to find the empty areas
  const GRID_Y = 7;

  // x, y: start position (x as a fraction of the aspect ratio); r: glow radius
  // in screen heights; speed: cruising speed; c: colour
  const blobs = [
    { x: 0.1, y: 0.15, r: 0.36, speed: 0.011, c: [0.69, 0.45, 1.0] },
    { x: 0.45, y: 0.1, r: 0.3, speed: 0.008, c: [0.35, 0.69, 1.0] },
    { x: 0.85, y: 0.2, r: 0.34, speed: 0.01, c: [0.45, 0.4, 1.0] },
    { x: 0.2, y: 0.8, r: 0.32, speed: 0.009, c: [0.3, 0.8, 0.85] },
    { x: 0.6, y: 0.75, r: 0.38, speed: 0.012, c: [0.85, 0.4, 0.9] },
    { x: 0.92, y: 0.85, r: 0.3, speed: 0.008, c: [0.4, 0.55, 1.0] },
  ];
  const N = blobs.length;

  blobs.forEach((b, i) => {
    const a = i * 2.4; // deterministic, well-spread headings
    b.vx = Math.cos(a) * b.speed;
    b.vy = Math.sin(a) * b.speed;
    b.fx = b.x; // fraction until the first resize gives us an aspect ratio
  });

  // ---- WebGL ---------------------------------------------------------------
  const VS = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  const FS = `precision mediump float;
uniform vec2 res;
uniform vec3 b[${N}];
uniform vec3 c[${N}];
void main(){
  vec2 uv = gl_FragCoord.xy / res.y;
  vec3 col = vec3(0.051, 0.051, 0.078);
  for (int i = 0; i < ${N}; i++) {
    float d = length(uv - b[i].xy) / b[i].z;
    col = mix(col, c[i], 0.38 * exp(-d * d * 3.0));
  }
  // tiny dither to avoid banding in the dark gradients
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233)) ) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);

  // one oversized triangle covers the screen
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aP = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(aP);
  gl.vertexAttribPointer(aP, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(prog, "res");
  const uB = gl.getUniformLocation(prog, "b");
  gl.uniform3fv(gl.getUniformLocation(prog, "c"), new Float32Array(blobs.flatMap((b) => b.c)));
  const data = new Float32Array(N * 3);

  // ---- state ---------------------------------------------------------------
  let aspect = 1;
  const mouse = { x: 0, y: 0, on: false };

  function resize() {
    const w = Math.max(1, Math.round(innerWidth * SCALE));
    const h = Math.max(1, Math.round(innerHeight * SCALE));
    canvas.width = w;
    canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(uRes, w, h);

    const next = innerWidth / innerHeight;
    blobs.forEach((b) => {
      b.x = b.fx !== undefined ? b.fx * next : (b.x / aspect) * next;
      delete b.fx;
    });
    aspect = next;
    // keep blobs a sensible size on tall, narrow screens
    const k = Math.min(1, 0.45 + aspect * 0.55);
    blobs.forEach((b) => (b.scale = k));
  }

  // Nudge a blob toward the emptiest part of the visible screen: the centre of
  // mass of the grid cells weighted by how far each is from every *other* blob.
  function seekEmptySpace(blob, dt) {
    let sx = 0, sy = 0, sw = 0;
    for (let gx = 0; gx < GRID_X; gx++) {
      for (let gy = 0; gy < GRID_Y; gy++) {
        const x = ((gx + 0.5) / GRID_X) * aspect;
        const y = (gy + 0.5) / GRID_Y;
        let near = 9;
        for (const o of blobs) {
          if (o !== blob) near = Math.min(near, Math.hypot(x - o.x, y - o.y));
        }
        const w = near ** 4;
        sx += x * w; sy += y * w; sw += w;
      }
    }
    const dx = sx / sw - blob.x;
    const dy = sy / sw - blob.y;
    const d = Math.hypot(dx, dy) || 1e-4;
    const f = Math.min(1, d / 0.5) * SPACE * dt; // gentler as it arrives
    blob.vx += (dx / d) * f;
    blob.vy += (dy / d) * f;
  }

  function step(dt) {
    for (const b of blobs) {
      seekEmptySpace(b, dt);
      if (mouse.on) {
        const dx = b.x - mouse.x;
        const dy = b.y - mouse.y;
        const d = Math.hypot(dx, dy);
        if (d < PUSH_RADIUS && d > 1e-4) {
          const f = (1 - d / PUSH_RADIUS) ** 2 * PUSH * dt;
          b.vx += (dx / d) * f;
          b.vy += (dy / d) * f;
        }
      }
      // ease back to the cruising speed, and never exceed the max
      const s = Math.hypot(b.vx, b.vy) || 1e-4;
      const target = Math.min(MAX_SPEED, s + (b.speed - s) * Math.min(1, dt * 0.4));
      b.vx *= target / s;
      b.vy *= target / s;

      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.x < -MARGIN) { b.x = -MARGIN; b.vx = Math.abs(b.vx); }
      if (b.x > aspect + MARGIN) { b.x = aspect + MARGIN; b.vx = -Math.abs(b.vx); }
      if (b.y < -MARGIN) { b.y = -MARGIN; b.vy = Math.abs(b.vy); }
      if (b.y > 1 + MARGIN) { b.y = 1 + MARGIN; b.vy = -Math.abs(b.vy); }
    }

    // keep blobs apart: push overlapping pairs out and bounce them off
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const a = blobs[i];
        const b = blobs[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d = Math.hypot(dx, dy) || 1e-4;
        const min = (a.r * a.scale + b.r * b.scale) * GAP;
        if (d >= min) continue;
        const nx = dx / d;
        const ny = dy / d;
        const push = (min - d) / 2;
        a.x += nx * push; a.y += ny * push;
        b.x -= nx * push; b.y -= ny * push;
        const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        if (rel < 0) {
          a.vx -= rel * nx; a.vy -= rel * ny;
          b.vx += rel * nx; b.vy += rel * ny;
        }
      }
    }
  }

  function draw() {
    blobs.forEach((b, i) => {
      data[i * 3] = b.x;
      data[i * 3 + 1] = b.y;
      data[i * 3 + 2] = b.r * b.scale;
    });
    gl.uniform3fv(uB, data);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---- go ------------------------------------------------------------------
  resize();
  addEventListener("resize", () => {
    resize();
    draw();
  });

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    draw(); // a single still frame
    return;
  }

  addEventListener("pointermove", (e) => {
    mouse.x = e.clientX / innerHeight;
    mouse.y = 1 - e.clientY / innerHeight;
    mouse.on = true;
  });
  document.documentElement.addEventListener("pointerleave", () => (mouse.on = false));

  let last = 0;
  function frame(t) {
    const dt = Math.min((t - last) / 1000, 0.05);
    last = t;
    step(dt);
    draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
