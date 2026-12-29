// =========================================================
// ヒーローの演出
//   1. ブラウザ内の物体検出デモ（MediaPipe / EfficientDet-Lite0）
//      - ボタンを押したときだけモデルを読み込む。カメラも押したときだけ起動する
//      - 映像はブラウザ内で処理し、どこにも送信・保存しない
//   2. LiDAR の点群シーン（three.js + WebAssembly）
//      - 点群はシミュレーションで作る（実在のデータセットは使っていない）
//      - その点群から、地面の推定・クラスタリング・追跡・経路計画までを
//        ブラウザ内で実行する。処理は Rust で書いてある（perception/）
//      - 3D の枠・ID・軌跡は、その追跡の結果をそのまま描いたもの
// =========================================================

const $ = (sel) => document.querySelector(sel);
// app.js の翻訳関数（言語切り替え後も data-i18n で追従する）
const tr = (key) => (typeof t === 'function' ? t(key) : key);
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// 翻訳が関数（数値を埋め込む文）の項目用
const trf = (key, ...args) => {
  const f = tr(key);
  return typeof f === 'function' ? f(...args) : '';
};

// ---------------------------------------------------------
// 1. 物体検出デモ
// ---------------------------------------------------------
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite';
const TFJS = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
const TFJS_WASM = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@4.22.0/dist/';
const COCO_SSD = 'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js';

const scriptCache = new Map();
const loadScript = (src) => {
  if (scriptCache.has(src)) return scriptCache.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => {
      scriptCache.delete(src);
      reject(new Error(`Script load failed: ${src}`));
    };
    document.head.append(s);
  });
  scriptCache.set(src, p);
  return p;
};

const hasWebGL = () => {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch (e) {
    return false;
  }
};

const setupDetection = () => {
  const box = $('.detect');
  const img = $('.detect-img');
  const video = $('.detect-video');
  const canvas = $('.detect-overlay');
  const btnRun = $('#fx-run');
  const btnCam = $('#fx-camera');
  const btnStop = $('#fx-stop');
  const btnEnd = $('#fx-end');
  if (!box || !canvas || !btnRun) return;

  const ctx = canvas.getContext('2d');
  const hudSrc = $('.hud-src');
  const hudFps = $('.hud-fps');
  let detector = null;
  let mode = 'IMAGE';
  let stream = null;
  let raf = 0;
  let lastDetections = null;

  const setStatus = (key) => {
    const s = $('#fx-status');
    s.dataset.i18n = key;
    s.innerHTML = tr(key);
  };

  // 表示中の要素（画像 / 動画）の位置に合わせて枠を描く
  const draw = (detections, el, mirror) => {
    const srcW = el.naturalWidth || el.videoWidth;
    const srcH = el.naturalHeight || el.videoHeight;
    if (!srcW || !srcH) return;
    const area = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = area.width * dpr;
    canvas.height = area.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, area.width, area.height);

    // 写真も動画も object-fit: cover で表示している。縦横比を保ったまま枠を埋めるので、
    // 倍率は縦横で同じになり、はみ出したぶんは上下か左右で半分ずつ切り取られる。
    // カメラの映像が枠と違う縦横比（スマホの縦持ちなど）のときに、ここを考えないと枠がずれる
    const scale = Math.max(r.width / srcW, r.height / srcH);
    const sx = scale;
    const sy = scale;
    const left = r.left - area.left;
    const top = r.top - area.top;
    const ox = left - (srcW * scale - r.width) / 2;
    const oy = top - (srcH * scale - r.height) / 2;
    const cropped = Math.abs(srcW * scale - r.width) > 1 || Math.abs(srcH * scale - r.height) > 1;
    const light = getComputedStyle(document.documentElement).colorScheme.includes('light');
    const colPerson = cssVar('--accent');
    const colOther = cssVar('--accent-2');
    const inkPerson = cssVar('--accent-ink');
    const inkOther = light ? '#f6f6f3' : inkPerson;

    ctx.save();
    if (cropped) {
      // 切り取られて見えていない部分にかかる枠は、表示している範囲で切る
      ctx.beginPath();
      ctx.rect(left, top, r.width, r.height);
      ctx.clip();
    }
    for (const d of detections) {
      const c = d.categories[0];
      const b = d.boundingBox;
      const w = b.width * sx;
      const h = b.height * sy;
      const x = mirror ? ox + srcW * sx - b.originX * sx - w : ox + b.originX * sx;
      const y = oy + b.originY * sy;
      const isPerson = c.categoryName === 'person';
      const col = isPerson ? colPerson : colOther;

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y, w, h);

      const label = `${c.categoryName} ${c.score.toFixed(2)}`;
      ctx.font = '500 11px "IBM Plex Mono", monospace';
      const tw = ctx.measureText(label).width + 12;
      const ly = Math.max(cropped ? top : 0, y - 19);
      const lx = cropped ? Math.max(left, x - 0.75) : x - 0.75;
      ctx.fillStyle = col;
      ctx.fillRect(lx, ly, tw, 19);
      ctx.fillStyle = isPerson ? inkPerson : inkOther;
      ctx.fillText(label, lx + 5.75, ly + 13);
    }
    ctx.restore();
  };

  const loadMediaPipe = async () => {
    const { ObjectDetector, FilesetResolver } = await import(`${MP}/vision_bundle.mjs`);
    const vision = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
    const raw = await ObjectDetector.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL },
      scoreThreshold: 0.4,
      maxResults: 6,
      runningMode: 'IMAGE',
    });
    return {
      kind: 'mediapipe',
      statusKey: 'fx.ready',
      async setMode(next) {
        if (mode !== next) {
          await raw.setOptions({ runningMode: next });
          mode = next;
        }
      },
      async detectImage(el) {
        await this.setMode('IMAGE');
        return raw.detect(el).detections;
      },
      async detectVideo(el, stamp) {
        await this.setMode('VIDEO');
        return raw.detectForVideo(el, stamp).detections;
      },
      close() {
        raw.close();
      },
    };
  };

  // WebGL が使えない環境では MediaPipe がテクスチャ転送で落ちるため、TF.js (Wasm / CPU) に切り替える
  const loadTfjsFallback = async () => {
    await loadScript(TFJS);
    await loadScript(COCO_SSD);
    let backend = 'cpu';
    try {
      await loadScript(`${TFJS_WASM}tf-backend-wasm.min.js`);
      window.tf.wasm.setWasmPaths(TFJS_WASM);
      if (await window.tf.setBackend('wasm')) backend = 'wasm';
    } catch (e) {
      console.warn('Detection: Wasm backend unavailable, using CPU', e);
    }
    if (backend !== 'wasm') await window.tf.setBackend('cpu');
    await window.tf.ready();
    const model = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
    const normalize = (preds, el) => {
      // HTMLImageElement の場合、fromPixels は表示サイズ基準で読むため natural サイズへ戻す
      const isImg = el instanceof HTMLImageElement && el.width && el.height;
      const rx = isImg ? el.naturalWidth / el.width : 1;
      const ry = isImg ? el.naturalHeight / el.height : 1;
      return preds.map((p) => ({
        categories: [{ categoryName: p.class, score: p.score }],
        boundingBox: {
          originX: p.bbox[0] * rx,
          originY: p.bbox[1] * ry,
          width: p.bbox[2] * rx,
          height: p.bbox[3] * ry,
        },
      }));
    };
    return {
      kind: 'tfjs',
      statusKey: backend === 'wasm' ? 'fx.readyWasm' : 'fx.readyCpu',
      async setMode(next) {
        mode = next;
      },
      async detectImage(el) {
        return normalize(await model.detect(el, 6, 0.4), el);
      },
      async detectVideo(el) {
        return normalize(await model.detect(el, 6, 0.4), el);
      },
      close() {
        model.dispose?.();
      },
    };
  };

  const loadDetector = async (forceFallback = false) => {
    if (detector && !forceFallback) return detector;
    setStatus('fx.loading');
    if (!forceFallback && hasWebGL()) {
      try {
        detector = await loadMediaPipe();
        setStatus(detector.statusKey);
        return detector;
      } catch (e) {
        console.warn('Detection: MediaPipe failed, falling back to TF.js', e);
      }
    }
    detector = await loadTfjsFallback();
    setStatus(detector.statusKey);
    return detector;
  };

  const runImage = async () => {
    if (!img.complete || !img.naturalWidth) {
      try {
        await img.decode();
      } catch (e) {}
    }
    const t0 = performance.now();
    let detections;
    try {
      detections = await detector.detectImage(img);
    } catch (e) {
      if (detector.kind !== 'mediapipe') throw e;
      // 初期化は通っても初回推論で WebGL テクスチャ転送に失敗することがあるためフォールバックする
      console.warn('Detection: MediaPipe inference failed, falling back to TF.js', e);
      detector.close();
      detector = null;
      await loadDetector(true);
      const t1 = performance.now();
      detections = await detector.detectImage(img);
      lastDetections = detections;
      hudFps.textContent = `${(1000 / Math.max(1, performance.now() - t1)).toFixed(1)} FPS`;
      draw(lastDetections, img, false);
      return;
    }
    lastDetections = detections;
    // 単位をカメラ使用時と揃え、1 回の推論時間を FPS に換算して表示する
    hudFps.textContent = `${(1000 / Math.max(1, performance.now() - t0)).toFixed(1)} FPS`;
    draw(lastDetections, img, false);
  };

  // 押したボタンを隠すとフォーカスの行き先がなくなるので、代わりに出すボタンへ移す
  const swap = (from, to) => {
    const had = from.contains(document.activeElement);
    from.hidden = true;
    to.hidden = false;
    if (had) to.focus({ preventScroll: true });
  };

  // カメラの起動は、許可や再生の開始を何度か待つ。待っている間に「カメラを止める」
  // 「検出を終了」やタブの切り替えが入ったら、その起動は取り消す（session の番号が変わる）
  let session = 0;

  // カメラだけを止め、写真での検出表示に戻る
  const releaseCamera = () => {
    session++;
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    img.hidden = false;
    hudSrc.textContent = 'PHOTO';
  };

  const stopCamera = () => {
    releaseCamera();
    swap(btnStop, btnCam);
    btnCam.disabled = false;
    if (detector) runImage().catch((e) => console.error(e));
  };

  // 検出を終了: カメラを止め、枠を消し、モデルを解放して最初の状態に戻す
  const endDetection = () => {
    releaseCamera();
    lastDetections = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    detector?.close();
    detector = null;
    mode = 'IMAGE';
    box.classList.remove('ran');
    hudFps.textContent = '–';
    const status = $('#fx-status');
    delete status.dataset.i18n;
    status.textContent = '';
    $('#fx-privacy').hidden = true;
    $('#fx-hint').hidden = false;
    const had = [btnCam, btnStop, btnEnd].some((b) => b.contains(document.activeElement));
    btnCam.hidden = true;
    btnCam.disabled = false;
    btnStop.hidden = true;
    btnEnd.hidden = true;
    btnRun.hidden = false;
    btnRun.disabled = false;
    if (had) btnRun.focus({ preventScroll: true });
  };

  const startCamera = async () => {
    if (btnCam.disabled || !detector) return;
    const mine = ++session;
    const det = detector;
    btnCam.disabled = true; // 許可を待っている間に、もう一度押して二重に起動しないようにする
    let cam;
    try {
      cam = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
    } catch (e) {
      if (mine === session) {
        setStatus('fx.noCamera');
        btnCam.disabled = false;
      }
      return;
    }
    if (mine !== session || document.hidden) {
      // 待っている間に取り消された。受け取ったカメラは、ここで止めないと点いたままになる
      cam.getTracks().forEach((track) => track.stop());
      if (mine === session) btnCam.disabled = false;
      return;
    }
    stream = cam;
    try {
      video.srcObject = stream;
      await video.play();
      if (mine !== session) return;
      await det.setMode('VIDEO');
      if (mine !== session) {
        // 切り替えている間に止められた。写真での検出に戻す
        if (detector === det) runImage().catch((e) => console.error(e));
        return;
      }
    } catch (e) {
      console.error(e);
      if (mine === session) {
        stopCamera();
        setStatus('fx.error');
      }
      return;
    }
    img.hidden = true;
    video.hidden = false;
    hudSrc.textContent = 'WEBCAM';
    btnCam.disabled = false;
    swap(btnCam, btnStop);

    let last = performance.now();
    let stamp = 0;
    const loop = async () => {
      if (mine !== session) return;
      if (video.readyState < 2 || !video.videoWidth) {
        raf = requestAnimationFrame(loop);
        return;
      }
      const now = performance.now();
      stamp = Math.max(stamp + 1, now); // 時刻は、前に渡した値より大きくなければならない
      let detections;
      try {
        detections = await det.detectVideo(video, stamp);
      } catch (e) {
        console.error(e);
        if (mine === session) {
          stopCamera();
          setStatus('fx.error');
        }
        return;
      }
      if (mine !== session) return;
      const done = performance.now();
      hudFps.textContent = `${Math.round(1000 / Math.max(1, done - last))} FPS`;
      last = done;
      draw(detections, video, true);
      raf = requestAnimationFrame(loop);
    };
    loop();
  };

  btnRun.addEventListener('click', async () => {
    const had = document.activeElement === btnRun;
    btnRun.disabled = true;
    try {
      await loadDetector();
      await runImage();
      box.classList.add('ran');
      btnRun.hidden = true;
      btnCam.hidden = false;
      btnEnd.hidden = false;
      // 読み込みを待っている間に別の場所へ移っていなければ、次のボタンへフォーカスを移す
      if (had && [btnRun, document.body, null].includes(document.activeElement)) btnCam.focus({ preventScroll: true });
      $('#fx-hint').hidden = true;
      $('#fx-privacy').hidden = false;
      $('#fx-privacy').innerHTML = tr('fx.privacy');
    } catch (e) {
      console.error(e);
      setStatus('fx.error');
      btnRun.disabled = false;
    }
  });
  btnCam.addEventListener('click', startCamera);
  btnStop.addEventListener('click', stopCamera);
  btnEnd.addEventListener('click', endDetection);

  // 別のタブに移ったらカメラを止める
  document.addEventListener('visibilitychange', () => document.hidden && stream && stopCamera());
  const redrawPhoto = () => lastDetections && !stream && draw(lastDetections, img, false);
  window.addEventListener('resize', redrawPhoto);
  new MutationObserver(redrawPhoto).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', redrawPhoto);
};

// ---------------------------------------------------------
// 2. LiDAR の点群シーン
//    点群の生成（LiDAR のシミュレーション）と、点群からの認識・追跡・経路計画は
//    Rust で書いて WebAssembly にしてある（ソースは perception/）。
//    ここでは、その結果を three.js または Canvas 2D で描くことと、操作の受け付けだけを行う。
// ---------------------------------------------------------
const WASM_URL = 'perception.wasm?v=3'; // 出力の並びを変えたら、古いキャッシュを使わないよう番号を上げる
const SEED = 20261124;
// perception/src/lib.rs の出力の並びに合わせる
const POINT_STRIDE = 5; // x, y, z, 種類, 色分け用の番号
const TRACK_STRIDE = 12; // 番号, 予測中か, x, z, vx, vz, 幅, 高さ, 見失った回数, 経過, 軌跡の長さ, 速さ
const MAX_TRACKS = 32;
const TRAIL = 40;
const MAX_PATH = 256;
const STATE_LEN = 32;
const S = { X: 0, Z: 1, YAW: 2, NAV: 4, GX: 5, GZ: 6, HAS_GOAL: 7, RAYS: 8, POINTS: 9, GROUND: 10, CLUSTERS: 11, TRACKS: 13, REMAIN: 14, MS: 16, WALKERS: 23, AGE: 24, PATH_N: 25 };

const loadPerception = async () => {
  const imports = { env: { now: () => performance.now() } };
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 15000);
  try {
    const response = await fetch(WASM_URL, { signal: request.signal });
    if (!response.ok) throw new Error(`WebAssembly: HTTP ${response.status}`);
    if (WebAssembly.instantiateStreaming && response.headers.get('Content-Type') === 'application/wasm') {
      return (await WebAssembly.instantiateStreaming(response, imports)).instance.exports;
    }
    return (await WebAssembly.instantiate(await response.arrayBuffer(), imports)).instance.exports;
  } finally {
    clearTimeout(timeout);
  }
};

const narrow = window.matchMedia('(max-width: 920px)');
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// 描画だけを切り替える。スキャン、経路計画、視点、入力の処理は両方で共通。
const createWebGL = (THREE, canvas, small, maxPoints, GRID) => {
  const labelLayer = $('.lidar-labels');
  THREE.ColorManagement.enabled = false;
  const options = { alpha: true, antialias: !small };
  const context = canvas.getContext('webgl2', options) || canvas.getContext('webgl', options);
  if (!context) throw new Error('WebGL unavailable');
  const renderer = new THREE.WebGLRenderer({ canvas, context, ...options });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.25 : 2));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 300);

  // ----- 点群 -----
  const pointData = new Float32Array(maxPoints * POINT_STRIDE);
  const pointBuf = new THREE.InterleavedBuffer(pointData, POINT_STRIDE);
  pointBuf.setUsage(THREE.DynamicDrawUsage);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.InterleavedBufferAttribute(pointBuf, 3, 0));
  geo.setAttribute('cls', new THREE.InterleavedBufferAttribute(pointBuf, 1, 3));
  geo.setAttribute('key', new THREE.InterleavedBufferAttribute(pointBuf, 1, 4));
  geo.setDrawRange(0, 0);

  // cls: 0 = 地面 / 1 = 静止物 / 2 = 人くらいの大きさの静止物 / 3 = 追跡中の動く物体
  // uMode: 0 = 高さで色分け / 1 = 地面・静止物・動く物体 / 2 = クラスタごと
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uPix: { value: renderer.getPixelRatio() },
      uScale: { value: 40 },
      uMode: { value: 0 },
      uEgo: { value: new THREE.Vector2() },
      uC0: { value: new THREE.Color() },
      uC1: { value: new THREE.Color() },
      uC2: { value: new THREE.Color() },
      uC3: { value: new THREE.Color() },
      uMove: { value: new THREE.Color() },
      uStatic: { value: new THREE.Color() },
      uBase: { value: 1 },
      uLight: { value: 0 },
    },
    vertexShader: `
      attribute float cls; attribute float key;
      uniform float uPix; uniform float uScale; uniform vec2 uEgo;
      varying float vCls; varying float vKey; varying float vT; varying float vFade;
      void main() {
        vCls = cls;
        vKey = key;
        vT = clamp(position.y / 5.5, 0.0, 1.0);
        // 遠い点ほど暗く、センサーに近い点ほど明るく描く
        float r = length(position.xz - uEgo);
        vFade = 1.0 - smoothstep(18.0, 46.0, r) * 0.7 + (1.0 - smoothstep(3.0, 15.0, r)) * 0.55;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = max(1.0, (cls > 2.5 ? 1.9 : 1.0) * uPix * uScale / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uC0; uniform vec3 uC1; uniform vec3 uC2; uniform vec3 uC3; uniform vec3 uMove; uniform vec3 uStatic;
      uniform float uBase; uniform float uMode; uniform float uLight;
      varying float vCls; varying float vKey; varying float vT; varying float vFade;
      vec3 hue(float h) {
        vec3 c = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
        return mix(vec3(1.0), c, 0.8) * mix(1.0, 0.62, uLight);
      }
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        if (dot(c, c) > 0.25) discard;
        vec3 col = uC0;
        float a = 0.27;
        if (vCls > 2.5) {
          col = uMove;
          a = 1.0;
        } else if (uMode < 0.5) {
          if (vCls > 0.5) {
            col = mix(mix(uC1, uC2, smoothstep(0.0, 0.45, vT)), uC3, smoothstep(0.45, 1.0, vT));
            a = 0.68;
          }
        } else if (uMode < 1.5) {
          if (vCls > 0.5) { col = uStatic; a = 0.72; }
        } else {
          a = 0.13;
          if (vCls > 0.5) {
            col = vKey > 0.5 ? hue(fract(vKey * 0.61803)) : uStatic;
            a = vKey > 0.5 ? 0.9 : 0.4;
          }
        }
        gl_FragColor = vec4(col, a * vFade * uBase);
      }`,
  });
  const cloud = new THREE.Points(geo, mat);
  cloud.frustumCulled = false;
  scene.add(cloud);

  // ----- コストマップ（経路計画が見ている地図。操作モードで表示できる） -----
  const costData = new Uint8Array(GRID * GRID * 4);
  const costTex = new THREE.DataTexture(costData, GRID, GRID, THREE.RGBAFormat, THREE.UnsignedByteType);
  costTex.magFilter = THREE.LinearFilter;
  costTex.minFilter = THREE.LinearFilter;
  const costMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uMap: { value: costTex }, uLow: { value: new THREE.Color() }, uHigh: { value: new THREE.Color() } },
    vertexShader: `
      varying vec2 vUv; varying vec2 vPos;
      void main() {
        vUv = uv;
        vPos = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D uMap; uniform vec3 uLow; uniform vec3 uHigh;
      varying vec2 vUv; varying vec2 vPos;
      void main() {
        float c = texture2D(uMap, vUv).r;
        if (c < 0.01) discard;
        // 計画の対象外（半径 23 m より外）は描かない
        float inside = 1.0 - smoothstep(22.0, 23.0, length(vPos));
        gl_FragColor = vec4(mix(uLow, uHigh, smoothstep(0.1, 1.0, c)), (0.1 + 0.42 * c) * inside);
      }`,
  });
  const costGeo = new THREE.BufferGeometry();
  costGeo.setAttribute('position', new THREE.Float32BufferAttribute([-24, 0.01, -24, 24, 0.01, -24, 24, 0.01, 24, -24, 0.01, 24], 3));
  costGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  costGeo.setIndex([0, 2, 1, 0, 3, 2]);
  const costPlane = new THREE.Mesh(costGeo, costMat);
  costPlane.visible = false;
  costPlane.renderOrder = -1;
  scene.add(costPlane);

  // ----- ロボットの位置と距離の目安（10 m ごとの円） -----
  const circle = (radius, y, segments = 128) => {
    const pts = [];
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, y, Math.sin(a) * radius));
    }
    return new THREE.BufferGeometry().setFromPoints(pts);
  };
  const guideMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.3 });
  const rings = new THREE.Group();
  for (const radius of [10, 20, 30]) rings.add(new THREE.Line(circle(radius, 0.02), guideMat));
  scene.add(rings);

  const trackMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.95 });
  const coastMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.38 });
  const ego = new THREE.Group();
  // ロボットを歩行者の追跡枠と区別し、進む向きと経路を同じ色で示す
  const navMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9 });
  const robotMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const rimMat = new THREE.MeshBasicMaterial({ color: 0x283852 });
  const shellMat = new THREE.MeshBasicMaterial({ color: 0xc3cedb });
  const part = (geometry, mat, x, y, z) => {
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.position.set(x, y, z);
    ego.add(mesh);
    return mesh;
  };
  part(new THREE.BoxGeometry(0.84, 0.35, 0.58), shellMat, 0, 0.32, 0);
  part(new THREE.BoxGeometry(0.87, 0.12, 0.61), robotMat, 0, 0.55, 0);
  const wheel = new THREE.CylinderGeometry(0.17, 0.17, 0.12, 12);
  for (const x of [-0.26, 0.26]) {
    for (const z of [-0.34, 0.34]) part(wheel, rimMat, x, 0.17, z).rotation.x = Math.PI / 2;
  }
  // センサーの高さは perception/src/lidar.rs に合わせる
  part(new THREE.CylinderGeometry(0.04, 0.06, 1.2, 8), shellMat, 0, 1.2, 0);
  part(new THREE.CylinderGeometry(0.18, 0.18, 0.28, 16), rimMat, 0, 1.9, 0);
  part(new THREE.CylinderGeometry(0.19, 0.19, 0.12, 16), robotMat, 0, 1.9, 0);
  const nose = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0.64, 0.04, -0.32), new THREE.Vector3(0.64, 0.04, 0.32), new THREE.Vector3(1.25, 0.04, 0),
  ]);
  ego.add(new THREE.Mesh(nose, robotMat), new THREE.Line(circle(0.83, 0.04, 48), navMat));
  scene.add(ego);

  // ----- 経路と目的地 -----
  const pathPos = new Float32Array(MAX_PATH * 3);
  const pathGeo = new THREE.BufferGeometry();
  pathGeo.setAttribute('position', new THREE.BufferAttribute(pathPos, 3));
  const pathLine = new THREE.Line(pathGeo, navMat);
  pathLine.frustumCulled = false;
  pathLine.visible = false;
  const goalMark = new THREE.Group();
  goalMark.add(new THREE.Line(circle(0.45, 0.04, 40), navMat), new THREE.Line(circle(0.12, 0.04, 16), navMat));
  goalMark.visible = false;
  // クリックした場所に一瞬だけ出す円
  const pingMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0 });
  const ping = new THREE.Line(circle(1, 0.05, 48), pingMat);
  ping.visible = false;
  let pingT = 1;
  scene.add(pathLine, goalMark, ping);

  // ----- 追跡: 3D の枠・進む向き・軌跡・ラベル（追跡の数は変わるので、先に用意して使い回す） -----
  const trailMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
  const unitBox = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  const headGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.03, 0), new THREE.Vector3(1, 0.03, 0)]);
  const pool = Array.from({ length: small ? 12 : MAX_TRACKS }, () => {
    const box = new THREE.LineSegments(unitBox, trackMat);
    const heading = new THREE.Line(headGeo, trackMat);
    const group = new THREE.Group();
    group.add(box, heading);
    group.visible = false;

    const trailPos = new Float32Array(TRAIL * 3);
    const trailCol = new Float32Array(TRAIL * 4);
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
    trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCol, 4));
    const trail = new THREE.Line(trailGeo, trailMat);
    trail.frustumCulled = false;
    trail.visible = false;
    scene.add(group, trail);

    const label = document.createElement('span');
    label.className = 'trk';
    label.style.opacity = '0';
    labelLayer?.append(label);
    return { box, heading, group, trail, trailPos, trailCol, label, text: '' };
  });

  const v = new THREE.Vector3();
  const placed = []; // このフレームで置いたラベルの範囲
  const placeTracks = ({ state, tracks, trails }, labOn, blocked) => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const labels = labOn || !narrow.matches;
    placed.length = 0;
    if (labels) {
      // ラベルがロボットを覆わないよう、車体からセンサーまでの投影範囲を先に確保する
      const distance = camera.position.distanceTo(ego.position);
      const pad = h / distance + 4;
      v.copy(ego.position).project(camera);
      const x = (v.x + 1) * w / 2;
      const bottom = (1 - v.y) * h / 2;
      v.copy(ego.position).setY(2.05).project(camera);
      placed.push({ l: x - pad, r: x + pad, t: (1 - v.y) * h / 2 - 4, b: bottom + pad });
    }
    const n = Math.min(state[S.TRACKS], pool.length);
    const age = state[S.AGE]; // 最後のスキャンからの経過時間。そのぶん等速で進めて描く
    for (let i = 0; i < pool.length; i++) {
      const k = pool[i];
      if (i >= n) {
        if (k.group.visible) {
          k.group.visible = false;
          k.trail.visible = false;
          k.label.style.opacity = '0';
        }
        continue;
      }
      const o = i * TRACK_STRIDE;
      const coast = tracks[o + 1] > 0;
      const vx = tracks[o + 4];
      const vz = tracks[o + 5];
      const x = tracks[o + 2] + vx * age;
      const z = tracks[o + 3] + vz * age;
      const bw = clamp(tracks[o + 6] + 0.24, 0.62, 0.9);
      const bh = clamp(tracks[o + 7] + 0.06, 1.2, 1.95);
      const speed = tracks[o + 11];

      k.group.visible = true;
      k.group.position.set(x, 0, z);
      k.group.rotation.y = Math.atan2(-vz, vx);
      k.box.scale.set(bw, bh, bw);
      k.box.position.y = bh / 2;
      k.box.material = coast ? coastMat : trackMat;
      // 線の長さ = 1.5 秒後までに進む距離
      k.heading.scale.x = Math.max(0.3, speed * 1.5);
      k.heading.material = k.box.material;

      k.trail.visible = true;
      const q = i * TRAIL * 2;
      for (let j = 0; j < TRAIL; j++) {
        k.trailPos[j * 3] = trails[q + j * 2];
        k.trailPos[j * 3 + 1] = 0.03;
        k.trailPos[j * 3 + 2] = trails[q + j * 2 + 1];
      }
      k.trailPos[0] = x;
      k.trailPos[2] = z;
      k.trail.geometry.attributes.position.needsUpdate = true;

      if (!labels) continue; // ラベルを出していない間は、位置の計算もしない
      const id = String(tracks[o]).padStart(2, '0');
      const text = coast
        ? `ID ${id}<span>predicting ${(tracks[o + 8] * 0.1).toFixed(1)} s</span>`
        : `ID ${id}<span>person ${speed.toFixed(1)} m/s</span>`;
      if (text !== k.text) {
        k.text = text;
        k.label.innerHTML = text;
        k.label.classList.toggle('coast', coast);
        k.lw = 0;
      }
      // 大きさは、文字が変わったあとの 1 回だけ測る（毎フレーム測ると、そのたびにレイアウトの計算が走る）。
      // 表示されていない間は 0 が返るので、測れるまで持ち越す
      if (!k.lw) {
        k.lw = k.label.offsetWidth;
        k.lh = k.label.offsetHeight;
      }
      // ラベルを枠の上端に合わせる。画面の外と、文字やパネルに重なる位置では隠す
      v.set(x, bh + 0.12, z).project(camera);
      const lw = k.lw || 150;
      const lh = k.lh || 18;
      // 横は画面の内側に収める（端で文字が切れないように）
      const half = lw / 2 + 8;
      const px = clamp((v.x * 0.5 + 0.5) * w, half, Math.max(half, w - half));
      let py = (-v.y * 0.5 + 0.5) * h;
      let visible = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      if (visible) {
        // 先に置いたラベルと重なるときは上へずらす。2 段ずらしても重なるなら、そのラベルは出さない
        const hits = () => placed.some((r) => px - lw / 2 < r.r && px + lw / 2 > r.l && py - 1.3 * lh < r.b && py - 0.3 * lh > r.t);
        for (let n = 0; n < 2 && hits(); n++) py -= lh + 3;
        const over = blocked.some((b) => px > b.l && px < b.r && py > b.t && py < b.b);
        if (hits() || over || py < 1.3 * lh) visible = false;
        else placed.push({ l: px - lw / 2 - 3, r: px + lw / 2 + 3, t: py - 1.3 * lh - 2, b: py - 0.3 * lh + 2 });
      }
      k.label.style.opacity = visible ? '' : '0';
      k.label.style.transform = `translate(${Math.round(px - lw / 2)}px, ${Math.round(py - lh * 1.3)}px)`;
    }
  };

  // テーマ（ダーク / ライト）に合わせて色と重ね方を切り替える
  const applyTheme = () => {
    const light = getComputedStyle(document.documentElement).colorScheme.includes('light');
    const moveCol = light ? cssVar('--cost-high') : cssVar('--accent-text');
    const u = mat.uniforms;
    u.uC0.value.set(cssVar('--pc-ground'));
    u.uC1.value.set(cssVar('--pc-low'));
    u.uC2.value.set(cssVar('--pc-mid'));
    u.uC3.value.set(cssVar('--pc-high'));
    u.uMove.value.set(moveCol);
    u.uStatic.value.set(cssVar('--accent-2'));
    u.uBase.value = light ? 1.25 : 1;
    u.uLight.value = light ? 1 : 0;
    mat.blending = light ? THREE.NormalBlending : THREE.AdditiveBlending;
    mat.needsUpdate = true;
    guideMat.color.set(cssVar('--pc-ground'));
    const line = new THREE.Color(moveCol);
    trackMat.color.copy(line);
    coastMat.color.copy(line);
    navMat.color.set(cssVar('--accent-2'));
    robotMat.color.copy(navMat.color);
    shellMat.color.set(light ? 0x334155 : 0xc3cedb);
    rimMat.color.set(light ? 0x1e293b : 0x283852);
    pingMat.color.set(cssVar('--accent-2'));
    costMat.uniforms.uLow.value.set(cssVar('--accent-2'));
    costMat.uniforms.uHigh.value.set(cssVar('--cost-high'));
    for (const k of pool) {
      for (let i = 0; i < TRAIL; i++) {
        k.trailCol.set([line.r, line.g, line.b, 0.75 * (1 - i / (TRAIL - 1)) ** 1.5], i * 4);
      }
      k.trail.geometry.attributes.color.needsUpdate = true;
    }
  };

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    for (const k of pool) k.label.style.opacity = '0';
  });

  const resize = (w, h, ox, oy) => {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.setViewOffset(w, h, ox, oy, w, h);
    camera.updateProjectionMatrix();
    mat.uniforms.uScale.value = Math.max(24, Math.min(h, 980) * 0.064);
  };

  const draw = (view, data, labOn, blocked) => {
    const { state } = data;
    const ex = state[S.X];
    const ez = state[S.Z];
    camera.position.set(
      view.x + Math.cos(view.az) * Math.cos(view.el) * view.dist,
      Math.sin(view.el) * view.dist,
      view.z + Math.sin(view.az) * Math.cos(view.el) * view.dist
    );
    camera.lookAt(view.x, 0.8, view.z);
    camera.updateMatrixWorld();

    ego.position.set(ex, 0, ez);
    ego.rotation.y = -state[S.YAW];
    rings.position.set(ex, 0, ez);
    mat.uniforms.uEgo.value.set(ex, ez);
    if (ping.visible) {
      pingT += 0.03;
      ping.scale.setScalar(0.3 + pingT * 1.2);
      pingMat.opacity = Math.max(0, 1 - pingT);
      ping.visible = pingT < 1;
    }
    placeTracks(data, labOn, blocked);
    renderer.render(scene, camera);
  };

  const scan = ({ state, pointsSrc, pathSrc, costSrc }) => {
    const n = state[S.POINTS];
    pointData.set(pointsSrc.subarray(0, n * POINT_STRIDE));
    if (pointBuf.clearUpdateRanges) {
      pointBuf.clearUpdateRanges();
      pointBuf.addUpdateRange(0, n * POINT_STRIDE);
    }
    pointBuf.needsUpdate = true;
    geo.setDrawRange(0, n);

    const pn = state[S.PATH_N];
    pathLine.visible = pn > 1;
    if (pn > 1) {
      for (let i = 0; i < pn; i++) {
        pathPos[i * 3] = pathSrc[i * 2];
        pathPos[i * 3 + 1] = 0.04;
        pathPos[i * 3 + 2] = pathSrc[i * 2 + 1];
      }
      pathGeo.attributes.position.needsUpdate = true;
      pathGeo.setDrawRange(0, pn);
    }
    goalMark.visible = state[S.HAS_GOAL] > 0;
    goalMark.position.set(state[S.GX], 0, state[S.GZ]);

    if (costPlane.visible) {
      for (let i = 0; i < GRID * GRID; i++) costData[i * 4] = costSrc[i];
      costTex.needsUpdate = true;
    }
  };

  const caster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = new THREE.Vector3();
  return {
    resize, draw, scan, applyTheme,
    groundAt(x, y) {
      ndc.set(x / canvas.clientWidth * 2 - 1, 1 - y / canvas.clientHeight * 2);
      caster.setFromCamera(ndc, camera);
      return caster.ray.intersectPlane(ground, hit);
    },
    pingAt(x, z) {
      ping.position.set(x, 0, z);
      ping.visible = true;
      pingT = 0;
    },
    setMode(mode) { mat.uniforms.uMode.value = mode; },
    setCost(on) { costPlane.visible = on; },
    clearGoal() { pathLine.visible = goalMark.visible = false; },
  };
};

// WebGL が使えないときは、斜め上からの平行投影で描く。
// 地面の描画とクリックの逆変換に同じ行列を使い、回転・ズーム後も位置を合わせる。
const createCanvas = (canvas, grid) => {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  const map = document.createElement('canvas');
  map.width = map.height = grid;
  const cells = map.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 1.5);
  const colors = {};
  const clustersDark = Array.from({ length: 24 }, (_, i) => `hsl(${i * 137.5} 72% 58%)`);
  const clustersLight = Array.from({ length: 24 }, (_, i) => `hsl(${i * 137.5} 70% 38%)`);
  let light = false;
  let width, height, cx, cy, inverse;
  let mode = 0;
  let cost = false;
  let goal = false;
  let ping;
  let lastCostSrc = null;

  const paintCost = (costSrc) => {
    cells.clearRect(0, 0, grid, grid);
    for (let i = 0; i < costSrc.length; i++) {
      const c = costSrc[i];
      if (!c) continue;
      cells.fillStyle = c > 110 ? colors['cost-high'] : colors['accent-2'];
      cells.globalAlpha = 0.1 + c / 600;
      cells.fillRect(i % grid, Math.floor(i / grid), 1, 1);
    }
  };
  const applyTheme = () => {
    light = getComputedStyle(document.documentElement).colorScheme.includes('light');
    for (const key of ['bg', 'text', 'muted', 'line', 'pc-ground', 'pc-low', 'pc-mid', 'pc-high', 'accent-text', 'accent-2', 'cost-high']) {
      colors[key] = cssVar('--' + key);
    }
    colors.veil = cssVar('--veil');
    if (cost && lastCostSrc) paintCost(lastCostSrc);
  };
  const scan = ({ state, costSrc }) => {
    goal = !!state[S.HAS_GOAL];
    lastCostSrc = costSrc;
    if (!cost) return;
    paintCost(costSrc);
  };
  const draw = (view, { state, pointsSrc, tracks, trails, pathSrc }, labOn, blocked) => {
    const scale = height / view.dist;
    const sin = Math.sin(view.az), cos = Math.cos(view.az);
    const tilt = Math.sin(view.el), up = scale * Math.cos(view.el);
    const a = scale * sin, b = scale * tilt * cos, c = -scale * cos, d = scale * tilt * sin;
    const tx = cx - a * view.x - c * view.z;
    const ty = cy - b * view.x - d * view.z + up * 0.8;
    const ground = new DOMMatrix([a, b, c, d, tx, ty]);
    inverse = ground.inverse();
    const ex = state[S.X], ez = state[S.Z];
    const nav = colors['accent-2'];
    const track = light ? colors['cost-high'] : colors['accent-text'];
    const clusters = light ? clustersLight : clustersDark;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.transform(a, b, c, d, tx, ty);
    ctx.lineWidth = 1 / scale;
    const circle = (x, z, r) => {
      ctx.beginPath();
      ctx.arc(x, z, r, 0, 2 * Math.PI);
      ctx.stroke();
    };
    if (cost) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 23, 0, 2 * Math.PI);
      ctx.clip();
      ctx.drawImage(map, -24, -24, 48, 48);
      ctx.restore();
    }
    ctx.strokeStyle = colors['pc-ground'];
    ctx.globalAlpha = 0.4;
    for (const r of [10, 20, 30]) circle(ex, ez, r);
    ctx.restore();

    // 低負荷にするため、表示する点だけを間引く。認識・経路計画は全点を使う。
    const n = state[S.POINTS];
    const step = POINT_STRIDE * Math.max(1, Math.ceil(n / 14000));
    const groundAlpha = mode === 2 ? 0.18 : 0.48;
    for (let i = 0; i < n * POINT_STRIDE; i += step) {
      const x = pointsSrc[i], y = pointsSrc[i + 1], z = pointsSrc[i + 2];
      const px = a * x + c * z + tx, py = b * x + d * z + ty - up * y;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const cls = pointsSrc[i + 3], key = pointsSrc[i + 4];
      let color = colors['pc-ground'];
      if (cls === 3) color = track;
      else if (cls && mode === 0) color = colors[y < 1 ? 'pc-low' : y < 2.5 ? 'pc-mid' : 'pc-high'];
      else if (cls) color = mode === 2 && key ? clusters[key % clusters.length] : nav;
      ctx.fillStyle = color;
      ctx.globalAlpha = cls ? 0.88 : groundAlpha;
      const size = cls === 3 ? 3 : 1.5;
      ctx.fillRect(Math.round(px), Math.round(py), size, size);
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.transform(a, b, c, d, tx, ty);
    ctx.lineWidth = 1.8 / scale;
    ctx.strokeStyle = nav;
    if (goal) {
      ctx.beginPath();
      ctx.moveTo(ex, ez);
      for (let i = 0; i < state[S.PATH_N]; i++) ctx.lineTo(pathSrc[i * 2], pathSrc[i * 2 + 1]);
      ctx.stroke();
      circle(state[S.GX], state[S.GZ], 0.45);
    }
    if (ping) {
      const age = (performance.now() - ping.start) / 600;
      if (age >= 1) ping = null;
      else {
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - age);
        circle(ping.x, ping.z, 0.35 + age);
        ctx.restore();
      }
    }
    circle(ex, ez, 0.85);
    ctx.translate(ex, ez);
    ctx.rotate(state[S.YAW]);
    ctx.fillStyle = light ? '#334155' : '#c3cedb';
    ctx.fillRect(-0.45, -0.35, 0.9, 0.7);
    ctx.fillStyle = nav;
    ctx.fillRect(-0.38, -0.27, 0.76, 0.54);
    ctx.beginPath();
    ctx.moveTo(1.4, 0);
    ctx.lineTo(0.72, -0.32);
    ctx.lineTo(0.72, 0.32);
    ctx.fill();
    ctx.restore();
    const robotX = a * ex + c * ez + tx, robotY = b * ex + d * ez + ty;
    ctx.strokeStyle = light ? '#334155' : '#c3cedb';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(robotX, robotY);
    ctx.lineTo(robotX, robotY - up * 1.9);
    ctx.stroke();
    ctx.fillStyle = nav;
    ctx.fillRect(robotX - 5, robotY - up * 1.9 - 2, 10, 5);

    const showLabels = labOn || !narrow.matches;
    const age = state[S.AGE];
    const placed = [{ l: robotX - 24, r: robotX + 24, t: robotY - up * 2.1 - 8, b: robotY + 18 }];
    ctx.font = '500 10px "IBM Plex Mono", monospace';
    for (let i = 0; i < state[S.TRACKS]; i++) {
      const t = i * TRACK_STRIDE;
      const coast = tracks[t + 1] > 0;
      const vx = tracks[t + 4], vz = tracks[t + 5];
      const x = tracks[t + 2] + vx * age, z = tracks[t + 3] + vz * age;
      const speed = tracks[t + 11];
      const px = a * x + c * z + tx, py = b * x + d * z + ty;
      const r = Math.max(5, scale * 0.39), h = up * clamp(tracks[t + 7] + 0.06, 1.2, 1.95) + r * tilt;

      ctx.strokeStyle = track;
      ctx.lineWidth = 1.3;
      ctx.globalAlpha = coast ? 0.42 : 0.95;
      if (coast) ctx.setLineDash([4, 3]);
      ctx.strokeRect(px - r, py - h, r * 2, h + r * tilt);

      // 1.5 秒先の予測方向線
      const sp = Math.hypot(vx, vz);
      if (sp > 0.05) {
        const hLen = Math.max(0.3, speed * 1.5);
        const hx = x + (vx / sp) * hLen, hz = z + (vz / sp) * hLen;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(a * hx + c * hz + tx, b * hx + d * hz + ty);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.moveTo(px, py);
      for (let j = 1; j < TRAIL; j++) {
        const k = (i * TRAIL + j) * 2;
        ctx.lineTo(a * trails[k] + c * trails[k + 1] + tx, b * trails[k] + d * trails[k + 1] + ty);
      }
      ctx.globalAlpha = 0.35;
      ctx.stroke();
      ctx.globalAlpha = 1;

      if (!showLabels) continue;
      const idText = 'ID ' + String(tracks[t]).padStart(2, '0');
      const subText = coast ? `predicting ${(tracks[t + 8] * 0.1).toFixed(1)} s` : `person ${speed.toFixed(1)} m/s`;
      const idW = ctx.measureText(idText).width;
      const subW = ctx.measureText(subText).width;
      const lw = Math.ceil(idW + 7 + subW + 14);
      const lh = 19;
      const half = lw / 2 + 8;
      const lx = clamp(px, half, Math.max(half, width - half));
      let ly = py - h - 6;
      const hits = () => placed.some((b) => lx - lw / 2 < b.r && lx + lw / 2 > b.l && ly - lh < b.b && ly > b.t);
      for (let stepTry = 0; stepTry < 2 && hits(); stepTry++) ly -= lh + 3;
      const over = blocked.some((b) => lx > b.l && lx < b.r && ly > b.t && ly < b.b);
      if (hits() || over || ly < lh + 4 || ly > height - 6) continue;
      placed.push({ l: lx - lw / 2 - 3, r: lx + lw / 2 + 3, t: ly - lh - 2, b: ly + 2 });

      const bx = Math.round(lx - lw / 2), by = Math.round(ly - lh);
      ctx.fillStyle = `rgb(${colors.veil} / 0.84)`;
      ctx.fillRect(bx, by, lw, lh);
      ctx.strokeStyle = colors.line;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, lw - 1, lh - 1);
      ctx.fillStyle = track;
      if (coast) {
        ctx.fillRect(bx, by, 2, 5);
        ctx.fillRect(bx, by + 7, 2, 5);
        ctx.fillRect(bx, by + 14, 2, 5);
      } else {
        ctx.fillRect(bx, by, 2, lh);
      }
      ctx.fillStyle = coast ? colors.muted : colors.text;
      ctx.fillText(idText, bx + 7, by + 13);
      ctx.fillStyle = colors.muted;
      ctx.fillText(subText, bx + 7 + idW + 7, by + 13);
    }
  };
  return {
    applyTheme, scan, draw,
    resize(w, h, ox, oy) {
      width = w;
      height = h;
      cx = w / 2 - ox;
      cy = h / 2 - oy;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    },
    groundAt(x, y) {
      const p = inverse?.transformPoint({ x, y });
      return p && { x: p.x, z: p.y };
    },
    pingAt(x, z) { ping = { x, z, start: performance.now() }; },
    setMode(value) { mode = value; },
    setCost(on) { cost = on; },
    clearGoal() { goal = false; },
  };
};

const setLabText = (selector, key) => {
  const node = $(selector);
  node.dataset.i18n = key;
  node.textContent = tr(key);
};

const failLab = (key, error) => {
  console.warn('LiDAR:', error);
  const hero = $('.hero');
  hero.classList.remove('lidar-on', 'lab-on');
  hero.classList.add('no-gl');
  setLabText('#lab-status', key);
  setLabText('#lab-open span', 'lab.reload');
  const open = $('#lab-open');
  open.disabled = false;
  open.onclick = () => location.reload();
};

const setupLidar = async () => {
  let canvas = $('.lidar');
  const hero = $('.hero');
  if (!canvas || !hero) return;
  // style.css を読み込めなかったときは始めない。キャンバスの表示の大きさを CSS が決めていないと、
  // 描画用の大きさを合わせるたびに表示の大きさも変わり、際限なく大きくなって本文を押し出す
  if (getComputedStyle(canvas).position !== 'absolute') {
    failLab('lab.cssError', 'Missing stylesheet');
    return;
  }

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let paused = reduce;
  const small = window.innerWidth <= 920;

  // 外部の three.js を待ち続けない。読み込めなければ Canvas で同じ点群を描く。
  const three = import('https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js')
    .catch((error) => {
      console.warn('LiDAR: three.js', error);
      return null;
    });
  let sim;
  try {
    sim = await loadPerception();
  } catch (error) {
    failLab('lab.wasmError', error);
    return;
  }
  const THREE = await Promise.race([three, new Promise((resolve) => setTimeout(resolve, 5000))]);
  // ----- シミュレーションと認識（WebAssembly）。スマホではビームの数を減らす -----
  const beams = small ? 30 : 56;
  const steps = small ? 640 : 1300;
  const maxPoints = beams * steps;
  sim.init(SEED, beams, steps, small ? 3 : 5);
  const GRID = sim.costmap_size();

  let graphics;
  if (THREE) {
    try {
      graphics = createWebGL(THREE, canvas, small, maxPoints, GRID);
    } catch (error) {
      console.warn('LiDAR: WebGL', error);
      // 同じ canvas で WebGL から 2D に切り替えられないので、新しい要素を使う
      const fresh = canvas.cloneNode(false);
      canvas.replaceWith(fresh);
      canvas = fresh;
      $('.lidar-labels').replaceChildren();
    }
  }
  const lightweight = !graphics;
  if (lightweight) {
    graphics = createCanvas(canvas, GRID);
    setLabText('#lab-status', THREE ? 'lab.noWebGL' : 'lab.noThree');
  }
  graphics.applyTheme();

  // WebAssembly のメモリを直接読む。メモリが拡張されると作り直しが要る
  let buffer = null;
  let state;
  let data;
  const refresh = (force) => {
    if (!force && buffer === sim.memory.buffer) return;
    buffer = sim.memory.buffer;
    state = new Float32Array(buffer, sim.state_ptr(), STATE_LEN);
    data = {
      state,
      tracks: new Float32Array(buffer, sim.tracks_ptr(), MAX_TRACKS * TRACK_STRIDE),
      trails: new Float32Array(buffer, sim.trails_ptr(), MAX_TRACKS * TRAIL * 2),
      pathSrc: new Float32Array(buffer, sim.path_ptr(), MAX_PATH * 2),
      pointsSrc: new Float32Array(buffer, sim.points_ptr(), maxPoints * POINT_STRIDE),
      costSrc: new Uint8Array(buffer, sim.costmap_ptr(), GRID * GRID),
    };
  };

  // ----- 操作モード（ロボットを動かす・歩行者や障害物を足す） -----
  const lab = $('#lab');
  let labOn = false;
  let labPaused = false;
  let tool = 'goal';
  let costOn = false;
  let costWait = 0;
  let userBoxes = 0;
  // ラベルを出さない領域（見出しの文字・操作パネル・数値の帯の上）
  let blocked = [];
  const measureBlocked = () => {
    const c = canvas.getBoundingClientRect();
    blocked = [labOn ? lab : $('.hero-copy'), $('.stats'), $('.hero-actions'), $('.hero-top'), $('.site-header')]
      .map((el) => el?.getBoundingClientRect())
      .filter((r) => r && r.width)
      .map((r) => ({ l: r.left - c.left - 70, r: r.right - c.left + 70, t: r.top - c.top - 6, b: r.bottom - c.top + 34 }));
  };

  // シーンの中心をどこに置くか。
  // 広い画面は文字やパネルが左にあるので、右に寄せる。
  // 操作パネルが下端に横いっぱいの帯で付いているとき（狭い画面・高さのない画面）は、
  // 上の HUD と帯の間の中央に置く。帯の高さは「詳細」の開閉で変わるので、実際の位置から求める
  const heroTop = $('.hero-top');
  let wasShort = false;
  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    // 操作中に画面の向きを変えたら、距離を取り直す
    const short = h < 520;
    if (labOn && short !== wasShort) orbit.dist = labDist();
    if (!labOn && paused) view.dist = patrolDist();
    wasShort = short;
    let ox = 0;
    let oy = 0;
    const dock = labOn && lab ? lab.getBoundingClientRect() : null;
    if (dock && dock.width > w * 0.6) {
      const c = canvas.getBoundingClientRect();
      const top = heroTop ? heroTop.getBoundingClientRect().bottom - c.top : 0;
      oy = h / 2 - (top + dock.top - c.top) / 2;
    } else if (!narrow.matches) {
      ox = -Math.min(w * 0.215, 318);
      oy = h * 0.055;
    }
    graphics.resize(w, h, ox, oy);
    measureBlocked();
  };

  // ----- 視点。ふだんは自動でゆっくり動き、操作モードではドラッグで回す -----
  const patrolDist = () => narrow.matches ? 19 : 32;
  const view = { az: 0.2, el: 0.47, dist: patrolDist(), x: 0, z: 0 }; // いま描いている視点
  // 操作モードを開いたときの距離。高さのない画面（横向きのスマホ）は、近づけないと小さすぎて押せない
  const labDist = () => (canvas.clientHeight < 520 ? 22 : narrow.matches ? 36 : 30);
  const orbit = { az: 0.42, el: 0.47, dist: labDist() }; // 操作モードで指定された視点
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  if (!reduce) {
    hero.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = hero.getBoundingClientRect();
      pointer.tx = ((e.clientX - r.left) / r.width) * 2 - 1;
      pointer.ty = ((e.clientY - r.top) / r.height) * 2 - 1;
    });
    hero.addEventListener('pointerleave', () => {
      pointer.tx = 0;
      pointer.ty = 0;
    });
  }

  let time = -9;
  const render = () => {
    pointer.x += (pointer.tx - pointer.x) * 0.045;
    pointer.y += (pointer.ty - pointer.y) * 0.045;
    // 壁の裏に回り込まないよう、開けた側で左右に振る
    const want = labOn
      ? orbit
      : { az: 0.42 + Math.sin(time * 0.05) * 0.5 + pointer.x * 0.22, el: 0.47 - pointer.y * 0.06, dist: patrolDist() };
    const ease = raf ? (labOn ? 0.2 : 0.06) : 1;
    view.az += (want.az - view.az) * ease;
    view.el += (want.el - view.el) * ease;
    view.dist += (want.dist - view.dist) * ease;
    const ex = state[S.X];
    const ez = state[S.Z];
    view.x += (ex - view.x) * 0.05;
    view.z += (ez - view.z) * 0.05;
    graphics.draw(view, data, labOn, blocked);
  };

  // ----- 新しいスキャンが出るたびに、点群・経路・コストマップを描画用に写す -----
  const stageRows = [...document.querySelectorAll('.lab-stages li:not(.lab-total)')];
  const fmt = (x) => Math.round(x).toLocaleString('en-US');
  const fmtMs = (x) => (x > 50 ? '–' : x < 0.01 ? '< 0.01 ms' : `${x.toFixed(2)} ms`);
  const setText = (sel, text) => {
    const el = $(sel);
    if (el && el.textContent !== text) el.textContent = text;
  };
  let hudAt = -Infinity;
  const onScan = () => {
    const n = state[S.POINTS];
    if (costWait > 0 && --costWait === 0 && costOn) graphics.setCost(true);
    graphics.scan(data);

    // 数値の表示は 1 秒に 2 回だけ書き換える（毎回だと数字がちらつく）
    const now = performance.now();
    if (now - hudAt < 480) return;
    hudAt = now;
    setText('.hud-pts', `${fmt(n)} pts`);
    setText('.hud-tracks', `${fmt(state[S.TRACKS])} ${state[S.TRACKS] === 1 ? 'track' : 'tracks'}`);
    setText('.hud-ms', `Rust/Wasm ${fmtMs(state[S.MS + 5])}`);
    if (!labOn) return;
    setText('#lab-v1', trf('lab.v1', fmt(state[S.RAYS]), fmt(n)));
    setText('#lab-v2', trf('lab.v2', fmt(state[S.GROUND])));
    setText('#lab-v3', trf('lab.v3', fmt(state[S.CLUSTERS])));
    setText('#lab-v4', trf('lab.v4', fmt(state[S.TRACKS])));
    setText('#lab-v5', trf('lab.v5', state[S.HAS_GOAL] > 0 ? state[S.NAV] : 0, state[S.REMAIN].toFixed(1)));
    for (let i = 0; i < 6; i++) setText(`#lab-t${i + 1}`, fmtMs(state[S.MS + i]));
    // 合計に占める割合。各行の下の線の長さに使う
    const total = Math.max(0.001, state[S.MS + 5]);
    stageRows.forEach((li, i) => li.style.setProperty('--share', `${Math.min(100, (state[S.MS + i] / total) * 100).toFixed(1)}%`));
    measureBlocked();
  };

  // ----- 自動の巡回 -----
  // 操作モードを開いていない間は、ロボットが決まった地点を順に回る。何も操作しなくても、
  // 経路計画と歩行者の回避が動いているところが見えるようにするため。
  // 地点は、障害物のない開けた場所から選んである（perception/src/world.rs の配置を参照）
  const PATROL = [
    [5, -3],
    [3, 8],
    [-6, 3],
    [-1, -6],
  ];
  const patrol = { next: 0, idle: 2.2, busy: 0 }; // 最初だけは、表示して 1 秒足らずで動き出す
  const stepPatrol = (dt) => {
    if (labOn || paused) return;
    if (state[S.HAS_GOAL] > 0) {
      // 歩行者に囲まれるなどして長く着けないときは、あきらめて次の地点へ進む
      patrol.busy += dt;
      if (patrol.busy > 45) sim.clear_goal();
      return;
    }
    patrol.busy = 0;
    patrol.idle += dt;
    if (patrol.idle < 3) return; // 着いたら少し止まってから、次へ向かう
    patrol.idle = 0;
    const [x, z] = PATROL[patrol.next];
    patrol.next = (patrol.next + 1) % PATROL.length;
    sim.set_goal(x, z);
  };

  // ----- 描画ループ。ヒーローが画面に見えている間だけ動かす -----
  let lastFrame = 0;
  let raf = 0;
  let onScreen = true;
  let failures = 0;
  let dead = false;
  const frame = (now) => {
    // 軽量表示では CPU の負荷を抑える。スキャン周期は従来どおり 10 Hz。
    if (lightweight && now - lastFrame < 30) {
      raf = requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min(Math.max(0, now - lastFrame) / 1000, 0.05);
    lastFrame = now;
    time += dt;
    try {
      const scanned = sim.tick(dt);
      refresh(); // tick の中でメモリが拡張されることがあるので、読む前に確かめる
      stepPatrol(dt);
      if (scanned) onScan();
      render();
    } catch (e) {
      // 処理が異常終了したら最初の状態からやり直す。繰り返すようなら止める
      console.error(e);
      if (++failures > 2) {
        giveUp();
        return;
      }
      sim.reset();
      refresh(true);
    }
    raf = requestAnimationFrame(frame);
  };
  // 操作モードでは独自の停止状態に従い、通常時は自動巡回の停止状態に従う
  const shouldRun = () => !dead && onScreen && (labOn ? !labPaused : !paused);
  const sync = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    if (shouldRun()) {
      lastFrame = performance.now();
      raf = requestAnimationFrame(frame);
    } else if (onScreen && !dead) {
      render();
    }
  };
  // やり直しても失敗が続くときは操作パネルを閉じて再読み込みを案内する
  const giveUp = () => {
    dead = true;
    raf = 0;
    try {
      if (labOn) setLab(false);
    } catch (e) {}
    failLab('lab.error', 'simulation stopped');
  };

  // 自動巡回だけを一時停止。操作モードでは動かし、閉じると元の設定に戻す。
  const toggle = $('#patrol-toggle');
  const updateToggle = () => {
    const key = paused ? 'lab.resume' : 'lab.pause';
    toggle.dataset.i18nAria = key;
    toggle.setAttribute('aria-label', tr(key));
    toggle.querySelector('path').setAttribute('d', paused ? 'M7 5L19 12L7 19Z' : 'M8 5v14M16 5v14');
  };
  updateToggle();
  toggle.addEventListener('click', () => {
    paused = !paused;
    updateToggle();
    sync();
  });

  // ----- 操作モードの UI -----
  // 指で操作する画面では「クリック」を「タップ」と書く
  const coarse = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  const HINT = coarse ? 'lab.tap.hint' : 'lab.hint';
  const hint = $('#lab-hint');
  let hintTimer = 0;
  const flashHint = (key) => {
    if (!hint) return;
    hint.dataset.i18n = key;
    hint.innerHTML = tr(key);
    hint.classList.toggle('warn', key !== HINT);
    clearTimeout(hintTimer);
    if (key !== HINT) hintTimer = setTimeout(() => flashHint(HINT), 2400);
  };
  if (coarse) {
    flashHint(HINT);
    const label = $('.lab-tools .lab-label');
    if (label) {
      label.dataset.i18n = 'lab.tap.tool';
      label.innerHTML = tr('lab.tap.tool');
    }
  }
  const press = (buttons, active) => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === active)));
  const setCost = (on) => {
    costOn = on;
    sim.show_costmap(on ? 1 : 0);
    $('#lab-cost')?.setAttribute('aria-pressed', String(on));
    if (on && shouldRun()) {
      // 待機中に ON にした直後は古いコストマップが残ることがあるため、次の更新スキャンで表示する
      costWait = 1;
      graphics.setCost(false);
    } else {
      costWait = 0;
      graphics.setCost(on);
      if (on) graphics.scan(data);
      if (!dead && !raf) render();
    }
  };
  const labPauseBtn = $('#lab-pause');
  const updateLabPause = () => {
    if (!labPauseBtn) return;
    const key = labPaused ? 'lab.resume' : 'lab.pause';
    labPauseBtn.dataset.i18nAria = key;
    labPauseBtn.setAttribute('aria-label', tr(key));
    labPauseBtn.setAttribute('aria-pressed', String(labPaused));
    labPauseBtn.querySelector('path')?.setAttribute('d', labPaused ? 'M7 5L19 12L7 19Z' : 'M8 5v14M16 5v14');
  };
  updateLabPause();
  const more = $('#lab-more');
  const setMore = (on) => {
    lab?.classList.toggle('more', on);
    more?.setAttribute('aria-expanded', String(on));
  };
  const setLab = (on) => {
    labOn = on;
    labPaused = false;
    updateLabPause();
    hero.classList.toggle('lab-on', on);
    $('#lab-open')?.setAttribute('aria-expanded', String(on));
    if (on) {
      orbit.az = view.az;
      orbit.el = view.el;
      orbit.dist = labDist();
      hero.scrollIntoView({ block: 'start', behavior: 'instant' });
      // 開くボタンは隠れるので、フォーカスをパネルへ移す（そのままだとページの先頭に戻ってしまう）
      lab?.focus({ preventScroll: true });
    } else {
      // 閉じたら、表示を元に戻す。ロボットは少し止まってから、自動の巡回に戻る
      graphics.setMode(0);
      press([...document.querySelectorAll('[data-view]')], $('[data-view="0"]'));
      setCost(false);
      setMore(false);
      patrol.idle = 0;
      patrol.busy = 0;
      if (paused) {
        sim.clear_goal();
        graphics.clearGoal();
      }
    }
    hudAt = -Infinity;
    resize();
    sync();
  };
  if (lab) {
    const closeLab = () => {
      // フォーカスがパネルの中（か、どこにもない）ときだけ、開くボタンへ戻す
      const back = onScreen && (hero.contains(document.activeElement) || document.activeElement === document.body);
      setLab(false);
      if (back) $('#lab-open')?.focus({ preventScroll: true });
    };
    $('#lab-open').onclick = () => setLab(!labOn);
    $('#lab-close')?.addEventListener('click', closeLab);
    document.addEventListener('keydown', (e) => e.key === 'Escape' && labOn && closeLab());
    // パネルにフォーカスがある間は、矢印キーや +/- でも視点を操作できる
    lab.addEventListener('keydown', (e) => {
      if (!labOn) return;
      if (e.key === 'ArrowLeft') orbit.az -= 0.14;
      else if (e.key === 'ArrowRight') orbit.az += 0.14;
      else if (e.key === 'ArrowUp') orbit.el = clamp(orbit.el + 0.08, 0.16, 1.4);
      else if (e.key === 'ArrowDown') orbit.el = clamp(orbit.el - 0.08, 0.16, 1.4);
      else if (e.key === '+' || e.key === '=') orbit.dist = clamp(orbit.dist * 0.85, 12, 60);
      else if (e.key === '-' || e.key === '_') orbit.dist = clamp(orbit.dist * 1.18, 12, 60);
      else return;
      e.preventDefault();
      if (!dead && !raf) render();
    });
    const viewBtns = [...document.querySelectorAll('[data-view]')];
    viewBtns.forEach((b) =>
      b.addEventListener('click', () => {
        graphics.setMode(Number(b.dataset.view));
        press(viewBtns, b);
        if (!dead && !raf) render();
      })
    );
    const toolBtns = [...document.querySelectorAll('[data-tool]')];
    toolBtns.forEach((b) =>
      b.addEventListener('click', () => {
        tool = b.dataset.tool;
        press(toolBtns, b);
      })
    );
    $('#lab-cost')?.addEventListener('click', () => setCost(!costOn));
    labPauseBtn?.addEventListener('click', () => {
      labPaused = !labPaused;
      updateLabPause();
      sync();
    });
    more?.addEventListener('click', () => {
      setMore(!lab.classList.contains('more'));
      resize(); // 帯の高さが変わるので、シーンの中心を置き直す
      if (!dead && !raf) render();
    });
    $('#lab-zoom-in')?.addEventListener('click', () => {
      orbit.dist = clamp(orbit.dist * 0.8, 12, 60);
      if (!dead && !raf) render();
    });
    $('#lab-zoom-out')?.addEventListener('click', () => {
      orbit.dist = clamp(orbit.dist * 1.25, 12, 60);
      if (!dead && !raf) render();
    });
    let resets = 0;
    $('#lab-reset')?.addEventListener('click', async () => {
      const mine = ++resets;
      userBoxes = 0;
      sim.reset();
      sim.show_costmap(costOn ? 1 : 0);
      refresh(true); // 作り直すと配列の場所が変わりうるので、すぐに読み直す
      // 追跡が出そろうまで 2 秒ぶん先に進める。一度に進めると画面が止まるので、数回に分ける
      for (let i = 0; i < 4 && mine === resets; i++) {
        for (let j = 0; j < 10; j++) sim.tick(0.05);
        refresh();
        if (i < 3) await new Promise((done) => setTimeout(done, 0));
      }
      if (mine !== resets) return;
      hudAt = -Infinity;
      onScan();
      if (!dead && !raf) render();
    });


    const act = (e) => {
      const r = canvas.getBoundingClientRect();
      const hit = graphics.groundAt(e.clientX - r.left, e.clientY - r.top);
      if (!hit) return;
      const ok =
        tool === 'goal' ? sim.set_goal(hit.x, hit.z) : tool === 'walker' ? sim.add_walker(hit.x, hit.z) : sim.add_obstacle(hit.x, hit.z);
      if (!ok) {
        const key =
          tool === 'goal'
            ? 'lab.no.goal'
            : tool === 'walker' && state[S.WALKERS] >= 12
              ? 'lab.max.walker'
              : tool === 'box' && userBoxes >= 12
                ? 'lab.max.box'
                : 'lab.no.place';
        flashHint(key);
        return;
      }
      if (tool === 'box') userBoxes++;
      if (labPaused) {
        labPaused = false;
        updateLabPause();
        sync();
      }
      graphics.pingAt(hit.x, hit.z);
    };

    // トラックパッドのピンチズーム（Ctrl + wheel）を視点距離に反映する（通常の縦スクロールは妨げない）
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!labOn || !e.ctrlKey) return;
        e.preventDefault();
        orbit.dist = clamp(orbit.dist * Math.exp(e.deltaY * 0.008), 12, 60);
        if (!dead && !raf) render();
      },
      { passive: false }
    );

    // ドラッグで視点を回す。押した位置からほとんど動かさずに離したら、クリック（タップ）として扱う。
    // 指は押している間に数ピクセル揺れるので、マウスより遊びを大きく取る。2 本指は拡大・縮小
    const touches = new Map();
    const slop = (e) => (e.pointerType === 'mouse' ? 5 : 12);
    let travel = 0; // 押した位置から最も離れたときの距離
    let multi = false; // 2 本指の操作が混ざったら、離してもクリックにしない
    let pinch = 0;
    canvas.addEventListener('pointerdown', (e) => {
      if (!labOn) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return; // 右クリックや中クリックでは何もしない
      if (e.isPrimary) touches.clear(); // 離した通知が届かなかった指が残っていても、ここでやり直す
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {}
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
      if (touches.size === 1) {
        travel = 0;
        multi = false;
      } else {
        multi = true;
      }
      pinch = 0;
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = touches.get(e.pointerId);
      if (!labOn || !p) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (touches.size > 2) return; // 3 本以上の指（手のひらなど）では視点を動かさない
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) {
          orbit.dist = clamp((orbit.dist * pinch) / d, 12, 60);
          if (!dead && !raf) render();
        }
        pinch = d;
        return;
      }
      travel = Math.max(travel, Math.hypot(p.x - p.sx, p.y - p.sy));
      if (travel < slop(e)) return;
      orbit.az += dx * 0.006;
      orbit.el = clamp(orbit.el + dy * 0.005, 0.16, 1.4);
      if (!dead && !raf) render();
    });
    const release = (e) => {
      const p = touches.get(e.pointerId);
      if (!p) return;
      touches.delete(e.pointerId);
      pinch = 0; // 指の本数が変わったら、間隔を測り直す
      if (!labOn || e.type !== 'pointerup') return;
      // 動いた通知が届かないまま離れることがあるので、離した位置でも確かめる
      travel = Math.max(travel, Math.hypot(e.clientX - p.sx, e.clientY - p.sy));
      if (!multi && travel < slop(e)) act(e);
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
  }

  $('.hud-beams') && ($('.hud-beams').textContent = `${beams} beams`);

  // 最初の画面から追跡が出ているよう、表示の前に 3 秒ぶん進めておく。
  // 一度に進めると画面が止まるので、数フレームに分ける
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 10; j++) sim.tick(0.05);
    if (i < 5) await new Promise((done) => setTimeout(done, 16));
  }
  refresh(true);
  onScan();
  resize();
  render();
  setLabText('#lab-open span', 'lab.open');
  $('#lab-open').disabled = false;
  hero.classList.add('lidar-on');

  const onTheme = () => {
    graphics.applyTheme();
    if (!dead && onScreen) render();
  };
  new MutationObserver(onTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', onTheme);
  new ResizeObserver(() => {
    resize();
    if (!dead && !raf) render();
  }).observe(canvas);
  const layout = new ResizeObserver(measureBlocked);
  for (const selector of ['.hero-copy', '.hero-top', '.hero-actions']) layout.observe($(selector));
  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    sync();
  }).observe(hero);
};

setupDetection();
// 背景は本文の表示を優先して、ブラウザが空いたときに読み込む
const startLidar = () => setupLidar().catch((error) => failLab('lab.error', error));
if (window.requestIdleCallback) window.requestIdleCallback(startLidar, { timeout: 1000 });
else setTimeout(startLidar, 300);
