let DATA = null;
let replayRaf = null;
let chartRaf = null;
let loadedTsvRows = null;
let mrBarRects = [];
let winChartMeta = null;
let toastTimer = null;
let hasAnimatedKpis = false;
let importedSeqClust = null;
let importedContigClust = null;
let selectedContigId = null;
let currentContigs = [];
let VERIFIED_XAI_DATA = null;
let XAI_DATA = null;
let isImportedXai = false;
let xaiGlobalMetric = "shap_log";
let xaiSpaceMode = "log";
let selectedXaiChrom = null;
let selectedXaiP3Id = null;

const prefersReducedMotion = () =>
  window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const fmtNum = (n) => Number(n).toLocaleString("en-US");

const PAGE_META = {
  cluster: {
    title: "Cluster & MapReduce Telemetry",
    subtitle: "Phase 1 · Adaptive genomic partitioning & exact BAM profiling verified on Apache Hadoop 3.3.6 YARN",
    jumps: [
      { id: "sec-kpis", label: "KPIs" },
      { id: "sec-nodes", label: "Cluster" },
      { id: "sec-benchmark", label: "A/B Benchmark" },
      { id: "sec-replay", label: "YARN Replay" },
      { id: "sec-reducers", label: "HDFS Bytes" }
    ]
  },
  partitioning: {
    title: "Sampling & Partitioning (Stages 1.1–1.4)",
    subtitle: "Phase 1 · Index metadata probing, greedy LPT balance, Cochran sample sizing, and HLPT what-if explorer",
    jumps: [
      { id: "sec-lpt", label: "Stage 1.3 LPT" },
      { id: "sec-idxstats", label: "BAM Index Probe" },
      { id: "sec-calculators", label: "Calculators" }
    ]
  },
  baseprofiler: {
    title: "Base Profiler & Columnar Storage",
    subtitle: "Phase 1 · Verified 18-column per-base schema, Snappy Parquet compression, JP bins, and 10-kb window analytics",
    jumps: [
      { id: "sec-schema", label: "18-Col Schema" },
      { id: "sec-storage", label: "Parquet Repo" },
      { id: "sec-windows", label: "10-kb Viewer" }
    ]
  },
  sandbox: {
    title: "Live Genomic Partitioning Sandbox",
    subtitle: "Phase 1 · Test custom .sam alignments or genomic TSV depth profiles against GenoBalance prefix-sum packing",
    jumps: [
      { id: "sec-input-lab", label: "Input Controls" },
      { id: "lab-bars-wrap", label: "Load Balance" },
      { id: "sec-lab-splits", label: "Split Boundaries" }
    ]
  },
  phase2: {
    title: "Phase 2 · SeqClust Cross-Sample Clustering",
    subtitle: "Integer bitmask intersections, contiguous/overlap merging, and interval-tree queries across cohort profiles",
    jumps: [
      { id: "sec-p2-kpis", label: "KPIs" },
      { id: "sec-seqclust", label: "Controls & Bitmaps" },
      { id: "sec-p2-table", label: "Shared Patterns" }
    ]
  },
  phase3: {
    title: "Phase 3 · ContigClust Feature Segmentation",
    subtitle: "CIGAR & regional GC% 6-class profiling, single-pass contig segmentation, and interactive locus inspection",
    jumps: [
      { id: "sec-p3-kpis", label: "KPIs" },
      { id: "sec-p3-track", label: "Contig Track" },
      { id: "sec-p3-table", label: "Segmented Table" }
    ]
  },
  xai: {
    title: "Explainable AI (XAI) · Workload & Rule Attribution",
    subtitle: "Exact TreeSHAP attributions, LPT/HLPT pipeline decision traces (Stages 1.2–1.4), and Phase 3 rule-margin counterfactuals",
    jumps: [
      { id: "sec-xai-kpis", label: "KPIs" },
      { id: "sec-xai-global", label: "Global SHAP" },
      { id: "sec-xai-waterfall", label: "Local Waterfall" },
      { id: "sec-xai-trace", label: "Decision Trace" },
      { id: "sec-xai-phase3", label: "Phase 3 Rules" }
    ]
  },
  architecture: {
    title: "Research Gap & 3-Phase Roadmap",
    subtitle: "Final Year Group Project methodology uniting Phase 1 profiling, Phase 2 SeqClust, and Phase 3 ContigClust",
    jumps: [
      { id: "sec-motivation", label: "3-Phase Prototype" },
      { id: "sec-pipeline", label: "Pipeline" },
      { id: "sec-gap-matrix", label: "Gap Matrix" }
    ]
  }
};

function escapeHtml(val) {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toFiniteNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function showToast(message, isError = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.toggle("error", isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

function setStatus(message, isError = false) {
  const textEl = document.getElementById("status-text");
  const dotEl = document.querySelector("#status-pill .dot");
  if (textEl) textEl.textContent = message;
  if (dotEl) {
    dotEl.classList.toggle("ok", !isError);
    dotEl.classList.toggle("error", isError);
  }
}

function formatChromLabel(chrom) {
  const c = String(chrom || "").trim();
  if (!c) return "unknown";
  if (/^(chr|MT|GL|NC_|hs)/i.test(c)) return c;
  return `chr${c}`;
}

function animateNumber(el, target, formatter, durationMs = 620) {
  if (!el) return;
  if (prefersReducedMotion()) {
    el.textContent = formatter(target);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = formatter(target * eased);
    if (t < 1) requestAnimationFrame(step);
    else el.textContent = formatter(target);
  };
  requestAnimationFrame(step);
}

function renderTopbarForTab(tabName) {
  const meta = PAGE_META[tabName] || PAGE_META.cluster;
  document.getElementById("page-title").textContent = meta.title;
  document.getElementById("page-subtitle").textContent = meta.subtitle;

  const jumps = document.getElementById("section-jumps");
  jumps.textContent = "";
  meta.jumps.forEach((j) => {
    const a = document.createElement("a");
    a.className = "jump-pill";
    a.href = `#${j.id}`;
    a.textContent = j.label;
    jumps.appendChild(a);
  });
}

async function init() {
  const hashTab = (window.location.hash || "").replace(/^#/, "");
  const initialTab = PAGE_META[hashTab] ? hashTab : "cluster";
  renderTopbarForTab(initialTab);
  setupControls();
  initLiveLab();
  initXaiControls();
  if (initialTab !== "cluster") activateTab(initialTab, false);

  const fetchJson = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };

  const [p1Res, xaiRes] = await Promise.allSettled([
    fetchJson("data/phase1_verified.json"),
    fetchJson("data/xai_verified.json")
  ]);

  if (p1Res.status === "fulfilled") {
    DATA = p1Res.value;
    renderAll(true);
    startReplay("adaptive");
  } else {
    const msg = p1Res.reason && p1Res.reason.message ? p1Res.reason.message : "Failed to fetch";
    setStatus(`Load error: ${msg}`, true);
    showToast(`Failed to load verified telemetry: ${msg}`, true);
  }

  if (xaiRes.status === "fulfilled" && xaiRes.value && typeof xaiRes.value === "object") {
    VERIFIED_XAI_DATA = xaiRes.value;
    XAI_DATA = xaiRes.value;
    isImportedXai = false;
    syncXaiDefaultSelections();
    renderXaiAll();
  } else {
    renderXaiEmptyState("Verified XAI audit (data/xai_verified.json) is not loaded yet. Import xai_report.json or xai_shap_values.tsv using 'Import XAI File', or serve this repository over HTTP.");
  }
}

function renderAll(animate = false) {
  if (!DATA) return;
  renderKPIs(animate && !hasAnimatedKpis);
  if (animate) hasAnimatedKpis = true;
  renderClusterNodes();
  renderABTable();
  animateStage15Chart(animate);
  renderStage13Buckets();
  renderDatasetTables();
  renderProfileSchema();
  renderStorageBars();
  renderWindowChart();
  updateCochranCalc();
  updateHlptWhatIf();
  updateJpCalc();
}

function formatReductionPct(pct) {
  const val = toFiniteNumber(pct, 0);
  if (val >= 0) return `-${val.toFixed(2)}%`;
  return `+${Math.abs(val).toFixed(2)}%`;
}

function renderKPIs(animate = false) {
  const f = DATA.stage15Experiments.contiguousFinalRun;
  const v = DATA.stage16Verification;
  const p = DATA.stage13Partitioning;
  const s = DATA.storage;

  if (animate) {
    animateNumber(document.getElementById("kpi-speedup"), f.speedup, (x) => `${x.toFixed(4)}x`);
    animateNumber(document.getElementById("kpi-concordance"), v.samtoolsConcordancePct, (x) => `${x.toFixed(1)}%`);
    animateNumber(document.getElementById("kpi-imbalance"), p.imbalanceReductionPct, (x) => `${x.toFixed(1)}%`);
    animateNumber(document.getElementById("kpi-snappy"), s.snappyCompressionRatio, (x) => `${x.toFixed(2)}x`);
  } else {
    document.getElementById("kpi-speedup").textContent = `${Number(f.speedup).toFixed(4)}x`;
    document.getElementById("kpi-concordance").textContent = `${Number(v.samtoolsConcordancePct).toFixed(1)}%`;
    document.getElementById("kpi-imbalance").textContent = `${Number(p.imbalanceReductionPct).toFixed(1)}%`;
    document.getElementById("kpi-snappy").textContent = `${Number(s.snappyCompressionRatio).toFixed(2)}x`;
  }

  document.getElementById("kpi-speedup-sub").textContent = `${f.staticWallClockSec}s Static -> ${f.adaptiveWallClockSec}s Adaptive`;
  document.getElementById("kpi-concordance-sub").textContent = `${fmtNum(v.samtoolsConcordanceCount)} bases | ${v.maxCoverageDiscrepancyReads} reads diff`;
  document.getElementById("kpi-imbalance-sub").textContent = `Stage 1.3 SF ${p.staticStragglerFactor} -> ${p.adaptiveStragglerFactor}`;
  document.getElementById("kpi-snappy-sub").textContent = `${s.rawTsvMb.toFixed(1)} MB TSV -> ${s.parquetSnappyMb.toFixed(2)} MB Parquet`;

  const statBtn = document.getElementById("btn-play-stat");
  const adapBtn = document.getElementById("btn-play-adap");
  if (statBtn) statBtn.textContent = `Replay Static (${Number(f.staticWallClockSec).toFixed(2)}s)`;
  if (adapBtn) adapBtn.textContent = `Replay Adaptive (${Number(f.adaptiveWallClockSec).toFixed(2)}s)`;

  document.getElementById("mm-makespan").textContent = formatReductionPct(f.makespanReductionPct);
  document.getElementById("mm-maps").textContent = formatReductionPct(f.mapTimeReductionPct);
  document.getElementById("mm-reduces").textContent = formatReductionPct(f.reduceTimeReductionPct);
}

function renderClusterNodes() {
  const wrap = document.getElementById("cluster-nodes");
  wrap.innerHTML = DATA.cluster.nodes.map((n) => `
    <div class="node-card">
      <div class="node-top">
        <span class="node-name">${escapeHtml(n.name)}</span>
        <span class="pill pill-verified">Score ${escapeHtml(n.speedScore)}</span>
      </div>
      <div class="node-role">${escapeHtml(n.role)}</div>
      <div class="node-specs">
        <span class="node-spec-item">${escapeHtml(n.cores)} vCPU</span>
        <span class="node-spec-item">${escapeHtml(n.ramMb)} MB RAM</span>
        <span class="node-spec-item">${escapeHtml(n.diskGb)} GB Disk</span>
      </div>
      <div class="node-hlpt">
        Stage 1.4 HLPT: <strong>${escapeHtml(n.hlptPartitions.join(", "))}</strong> (${fmtNum(n.hlptReads)} reads)
      </div>
    </div>
  `).join("");
}

function renderABTable() {
  const c = DATA.stage15Experiments.contiguousFinalRun;
  const frag = DATA.stage15Experiments.fragmentedInitialRun;
  const v = DATA.stage16Verification;
  const mkCls = toFiniteNumber(c.makespanReductionPct, 0) >= 0 ? "impact-pos" : "impact-warn";
  const mpCls = toFiniteNumber(c.mapTimeReductionPct, 0) >= 0 ? "impact-pos" : "impact-warn";
  const rdCls = toFiniteNumber(c.reduceTimeReductionPct, 0) >= 0 ? "impact-pos" : "impact-warn";

  document.getElementById("ab-tbody").innerHTML = `
    <tr>
      <td>Wall-Clock Makespan (Contiguous)</td>
      <td class="num">${escapeHtml(c.staticWallClockSec)} s</td>
      <td class="num"><strong>${escapeHtml(c.adaptiveWallClockSec)} s</strong></td>
      <td class="num impact-col ${mkCls}">${escapeHtml(c.speedup)}x (${formatReductionPct(c.makespanReductionPct)})</td>
    </tr>
    <tr>
      <td>All-Maps Occupied Slot Time</td>
      <td class="num">${fmtNum(c.staticMapMs)} ms</td>
      <td class="num"><strong>${fmtNum(c.adaptiveMapMs)} ms</strong></td>
      <td class="num impact-col ${mpCls}">${formatReductionPct(c.mapTimeReductionPct)} slot time</td>
    </tr>
    <tr>
      <td>All-Reduces Occupied Slot Time</td>
      <td class="num">${fmtNum(c.staticReduceMs)} ms</td>
      <td class="num"><strong>${fmtNum(c.adaptiveReduceMs)} ms</strong></td>
      <td class="num impact-col ${rdCls}">${formatReductionPct(c.reduceTimeReductionPct)} slot time</td>
    </tr>
    <tr>
      <td>Exact Base-Profile Output Rows</td>
      <td class="num">${fmtNum(v.staticRows)}</td>
      <td class="num">${fmtNum(v.adaptiveRows)}</td>
      <td class="num impact-col impact-teal">100% (SHA-256=${escapeHtml(v.sha256Identical)})</td>
    </tr>
    <tr>
      <td>samtools mpileup Ground Truth</td>
      <td class="num">—</td>
      <td class="num">${fmtNum(v.samtoolsConcordanceCount)}</td>
      <td class="num impact-col impact-pos">${v.samtoolsConcordancePct.toFixed(1)}% (${escapeHtml(v.maxCoverageDiscrepancyReads)} diff)</td>
    </tr>
    <tr>
      <td>Earlier Fragmented Test (100kb/1kb)</td>
      <td class="num">${escapeHtml(frag.staticWallClockSec)} s (CV ${escapeHtml(frag.staticReducerCvPct)}%)</td>
      <td class="num">${escapeHtml(frag.adaptiveWallClockSec)} s (CV ${escapeHtml(frag.adaptiveReducerCvPct)}%)</td>
      <td class="num impact-col impact-warn">${escapeHtml(frag.speedup)}x (fixed in p15a)</td>
    </tr>
  `;

  document.getElementById("hdr-red-static").textContent = `Static (SF ${c.staticReducerSf}, CV ${Number(c.staticReducerCvPct).toFixed(1)}%)`;
  document.getElementById("hdr-red-adap").textContent = `Adaptive (${Number(c.reduceTimeReductionPct).toFixed(1)}% Faster Reduce)`;

  const maxB = Math.max(1, ...c.staticReducerBytes, ...c.adaptiveReducerBytes);
  const renderByteList = (arr, cls) => arr.map((b, i) => `
    <div class="bar-row">
      <div class="bar-meta">
        <span>part-0000${i}</span>
        <span>${(b / (1024 * 1024)).toFixed(2)} MiB</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill ${cls}" data-target-w="${(b / maxB * 100).toFixed(1)}" style="width:0%"></div>
      </div>
    </div>
  `).join("");

  document.getElementById("reducer-bytes-static").innerHTML = renderByteList(c.staticReducerBytes, "fill-amber");
  document.getElementById("reducer-bytes-adap").innerHTML = renderByteList(c.adaptiveReducerBytes, "fill-accent");
  animateBarsIn(document.getElementById("sec-reducers"));
}

function animateBarsIn(container) {
  if (!container) return;
  const fills = container.querySelectorAll(".bar-fill[data-target-w]");
  if (prefersReducedMotion()) {
    fills.forEach((el) => { el.style.width = `${el.dataset.targetW}%`; });
    return;
  }
  fills.forEach((el) => { el.style.width = "0%"; });
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      fills.forEach((el) => { el.style.width = `${el.dataset.targetW}%`; });
    });
  });
}

function setupHiDpiCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = Math.round(rect.width);
  const cssH = Math.round(rect.height);
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, W: cssW, H: cssH };
}

function drawRoundedTopRect(ctx, x, y, w, h, r) {
  if (h <= 0) return;
  const rad = Math.min(r, w / 2, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fill();
}

function animateStage15Chart(animate = true) {
  if (chartRaf) cancelAnimationFrame(chartRaf);
  if (!animate || prefersReducedMotion()) {
    renderStage15Chart(1, -1);
    return;
  }
  const start = performance.now();
  const dur = 520;
  const step = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    renderStage15Chart(eased, -1);
    if (t < 1) chartRaf = requestAnimationFrame(step);
    else chartRaf = null;
  };
  chartRaf = requestAnimationFrame(step);
}

function renderStage15Chart(progress = 1, hoverIdx = -1) {
  if (!DATA) return;
  const canvas = document.getElementById("mr-chart");
  const setup = setupHiDpiCanvas(canvas);
  if (!setup) return;
  const { ctx, W, H } = setup;
  ctx.clearRect(0, 0, W, H);

  const c = DATA.stage15Experiments.contiguousFinalRun;
  const f = DATA.stage15Experiments.fragmentedInitialRun;
  const compact = W < 430;
  const groups = [
    { name: "Contiguous Makespan", lines: compact ? ["Contig.", "Total"] : ["Contiguous", "Makespan"], stat: c.staticWallClockSec, adap: c.adaptiveWallClockSec },
    { name: "Maps Slot Time", lines: compact ? ["Maps", "Slot"] : ["Maps", "Slot Time"], stat: +(c.staticMapMs / 1000).toFixed(1), adap: +(c.adaptiveMapMs / 1000).toFixed(1) },
    { name: "Reduces Slot Time", lines: compact ? ["Reduces", "Slot"] : ["Reduces", "Slot Time"], stat: +(c.staticReduceMs / 1000).toFixed(1), adap: +(c.adaptiveReduceMs / 1000).toFixed(1) },
    { name: "Fragmented Makespan", lines: compact ? ["Fragm.", "Test"] : ["Fragmented", "Makespan"], stat: f.staticWallClockSec, adap: f.adaptiveWallClockSec }
  ];

  const maxV = Math.max(1, ...groups.flatMap((g) => [g.stat, g.adap])) * 1.18;
  const padL = compact ? 38 : 46;
  const padR = compact ? 10 : 16;
  const padT = 36;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.font = `${compact ? 10 : 11}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  for (let i = 0; i <= 4; i++) {
    const y = Math.round(padT + (plotH * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();

    ctx.fillStyle = "#64748b";
    ctx.textAlign = "right";
    ctx.fillText(`${Math.round(maxV * (1 - i / 4))}s`, padL - 6, y + 4);
  }

  const gW = plotW / groups.length;
  const barW = Math.min(38, Math.max(13, gW * (compact ? 0.28 : 0.27)));
  const gap = compact ? 6 : 8;
  mrBarRects = [];

  groups.forEach((g, idx) => {
    const gx = padL + gW * idx;
    const cx = gx + gW / 2;

    if (idx === hoverIdx) {
      ctx.fillStyle = "rgba(15, 118, 110, 0.06)";
      ctx.fillRect(gx + 4, padT, gW - 8, plotH);
    }

    const hS = (g.stat / maxV) * plotH * progress;
    const hA = (g.adap / maxV) * plotH * progress;
    const xS = cx - barW - gap / 2;
    const xA = cx + gap / 2;

    ctx.fillStyle = idx === hoverIdx ? "#64748b" : "#94a3b8";
    drawRoundedTopRect(ctx, xS, padT + plotH - hS, barW, hS, 4);

    ctx.fillStyle = idx === 3 ? (idx === hoverIdx ? "#b45309" : "#d97706") : (idx === hoverIdx ? "#115e59" : "#0f766e");
    drawRoundedTopRect(ctx, xA, padT + plotH - hA, barW, hA, 4);

    if (progress > 0.85) {
      ctx.textAlign = "center";
      ctx.font = `600 ${compact ? 9 : 10.5}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      const fmtVal = (v) => compact ? `${Math.round(v)}s` : `${Number(v).toFixed(1)}s`;
      ctx.fillStyle = "#475569";
      ctx.fillText(fmtVal(g.stat), xS + barW / 2, padT + plotH - hS - 5);
      ctx.fillStyle = idx === 3 ? "#b45309" : "#0f766e";
      ctx.fillText(fmtVal(g.adap), xA + barW / 2, padT + plotH - hA - 5);
    }

    ctx.textAlign = "center";
    ctx.font = `500 ${compact ? 10 : 11}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    ctx.fillStyle = idx === hoverIdx ? "#0f172a" : "#334155";
    g.lines.forEach((line, li) => {
      ctx.fillText(line, cx, padT + plotH + 15 + li * 13);
    });

    mrBarRects.push({ idx, x1: gx + 2, x2: gx + gW - 2, cx, group: g });
  });

  // Responsive Legend
  ctx.textAlign = "left";
  ctx.font = `600 ${compact ? 10 : 11}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  const legItems = compact
    ? [
        { color: "#94a3b8", text: "Static" },
        { color: "#0f766e", text: "Adaptive" },
        { color: "#d97706", text: "Fragm." }
      ]
    : [
        { color: "#94a3b8", text: "Static Baseline" },
        { color: "#0f766e", text: "Adaptive + HLPT" },
        { color: "#d97706", text: "Fragmented Test" }
      ];
  let lx = padL;
  legItems.forEach((item) => {
    ctx.fillStyle = item.color;
    ctx.fillRect(lx, 10, 10, 10);
    ctx.fillStyle = "#334155";
    ctx.fillText(item.text, lx + 14, 19);
    lx += ctx.measureText(item.text).width + (compact ? 26 : 36);
  });
}

function renderStage13Buckets() {
  const p = DATA.stage13Partitioning;
  const maxR = Math.max(1, ...p.buckets.map((b) => b.reads));
  document.getElementById("s13-bars").innerHTML = p.buckets.map((b) => `
    <div class="bar-row">
      <div class="bar-meta">
        <span><strong>${escapeHtml(b.mapper)}</strong> <span class="sub-chrom">(${escapeHtml(b.chroms)})</span></span>
        <span>${fmtNum(b.reads)} reads (<strong>${escapeHtml(b.loadPct)}%</strong>)</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill fill-accent" data-target-w="${(b.reads / maxR * 100).toFixed(1)}" style="width:0%"></div>
      </div>
    </div>
  `).join("");
  animateBarsIn(document.getElementById("s13-bars"));
}

function renderDatasetTables() {
  document.getElementById("chrom-tbody").innerHTML = DATA.dataset.topChromosomes.map((c) => `
    <tr>
      <td><code>${escapeHtml(formatChromLabel(c.chrom))}</code></td>
      <td class="num">${fmtNum(c.lengthBp)} bp</td>
      <td class="num">${fmtNum(c.mappedReads)}</td>
      <td class="num">${fmtNum(c.unmappedReads)}</td>
    </tr>
  `).join("");
}

function renderProfileSchema() {
  const rows = DATA.profileSchema || DATA.samaddarSchema || [];
  document.getElementById("schema-tbody").innerHTML = rows.map((s) => `
    <tr>
      <td><code>${escapeHtml(s.col)}</code></td>
      <td><span class="pill pill-neutral">${escapeHtml(s.group)}</span></td>
      <td>${escapeHtml(s.desc)}</td>
    </tr>
  `).join("");
}

function renderStorageBars() {
  const s = DATA.storage;
  const items = [
    { name: "Raw Base Profile TSV (18 cols, 5.94M rows)", mb: s.rawTsvMb, ratio: "1.00x baseline", cls: "fill-baseline" },
    { name: "Columnar Parquet + Snappy (Phase 2/3 Repo)", mb: s.parquetSnappyMb, ratio: `${s.snappyCompressionRatio}x smaller`, cls: "fill-accent" },
    { name: "GZIP Compressed TSV (.tsv.gz)", mb: s.tsvGzMb, ratio: `${(s.rawTsvMb / s.tsvGzMb).toFixed(2)}x smaller`, cls: "fill-positive" }
  ];
  document.getElementById("storage-bars").innerHTML = items.map((it) => `
    <div class="bar-row">
      <div class="bar-meta">
        <span>${escapeHtml(it.name)}</span>
        <span><strong>${it.mb.toFixed(2)} MB</strong> (${escapeHtml(it.ratio)})</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill ${it.cls}" data-target-w="${(it.mb / s.rawTsvMb * 100).toFixed(1)}" style="width:0%"></div>
      </div>
    </div>
  `).join("");
  animateBarsIn(document.getElementById("storage-bars"));
}

function buildDemoBenchmarkProfile() {
  const rows = [];
  // Representative 10-kb profile preview reflecting verified benchmark regions (chr1 CNV, chr1 centromere, chr20, chr22, MT)
  for (let i = 0; i < 60; i++) {
    const start = 2000001 + i * 10000;
    const cnvSpike = (i >= 18 && i <= 32) ? 6.5 * Math.sin(((i - 18) / 14) * Math.PI) : 0;
    rows.push({ chrom: "1", start, depth: +(4.2 + cnvSpike + Math.sin(i * 0.5) * 0.9).toFixed(2), gc: +(44 + Math.cos(i * 0.35) * 6).toFixed(1) });
  }
  for (let i = 0; i < 35; i++) {
    const start = 121000001 + i * 10000;
    const centGap = (i >= 8 && i <= 24) ? 0.35 : 3.8;
    rows.push({ chrom: "1", start, depth: +(centGap + Math.abs(Math.sin(i * 0.6)) * 0.5).toFixed(2), gc: +(38 + Math.sin(i * 0.4) * 4).toFixed(1) });
  }
  for (let i = 0; i < 40; i++) {
    const start = 1000001 + i * 10000;
    rows.push({ chrom: "20", start, depth: +(4.5 + Math.sin(i * 0.45) * 1.1).toFixed(2), gc: +(46 + Math.cos(i * 0.3) * 5).toFixed(1) });
  }
  for (let i = 0; i < 40; i++) {
    const start = 16000001 + i * 10000;
    rows.push({ chrom: "22", start, depth: +(4.8 + Math.cos(i * 0.4) * 1.3).toFixed(2), gc: +(48 + Math.sin(i * 0.5) * 5).toFixed(1) });
  }
  for (let i = 0; i < 2; i++) {
    rows.push({ chrom: "MT", start: 1 + i * 10000, depth: i === 0 ? 1042.5 : 986.2, gc: 44.4 });
  }
  return rows;
}

function populateWindowSelector(rows, sourceLabel) {
  loadedTsvRows = rows;
  const chroms = Array.from(new Set(rows.map((r) => r.chrom)));
  const sel = document.getElementById("chrom-select");
  sel.textContent = "";
  const allOpt = document.createElement("option");
  allOpt.value = "ALL";
  allOpt.textContent = `All (${fmtNum(rows.length)} windows)`;
  sel.appendChild(allOpt);
  chroms.forEach((ch) => {
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = formatChromLabel(ch);
    sel.appendChild(opt);
  });
  const pill = document.getElementById("window-source-pill");
  if (pill) pill.textContent = sourceLabel;
  renderWindowChart();
}

function renderWindowChart(hoverIndex = -1) {
  const canvas = document.getElementById("window-canvas");
  const setup = setupHiDpiCanvas(canvas);
  if (!setup) return;
  const { ctx, W, H } = setup;
  ctx.clearRect(0, 0, W, H);

  if (!loadedTsvRows || loadedTsvRows.length === 0) {
    winChartMeta = null;
    const compact = W < 440;
    ctx.textAlign = "center";
    ctx.fillStyle = "#334155";
    ctx.font = `600 ${compact ? 11.5 : 13}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    ctx.fillText(compact ? "Tap 'Preview Benchmark Profile' above" : "Upload window_analytics_10kb.tsv or click 'Preview Benchmark Profile' above", W / 2, H / 2 - 8);
    ctx.fillStyle = "#64748b";
    ctx.font = `${compact ? 10.5 : 12}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    ctx.fillText(compact ? "or load window_analytics_10kb.tsv from sidebar" : "Interactive dual-axis viewer for per-10kb mean read depth and GC% across chr1, chr20, chr22, and MT", W / 2, H / 2 + 12);
    return;
  }

  const sel = document.getElementById("chrom-select").value;
  const rows = loadedTsvRows.filter((r) => (sel === "ALL" || r.chrom === sel) && Number.isFinite(r.depth) && Number.isFinite(r.gc));
  if (!rows.length) {
    winChartMeta = null;
    return;
  }

  const compact = W < 440;
  const padL = compact ? 44 : 58;
  const padR = compact ? 38 : 52;
  const padT = 32;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  let maxD = 1;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].depth > maxD) maxD = rows[i].depth;
  }

  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.font = "10.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  for (let i = 0; i <= 4; i++) {
    const y = Math.round(padT + (plotH * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();

    ctx.fillStyle = "#0f766e";
    ctx.textAlign = "right";
    ctx.fillText(`${(maxD * (1 - i / 4)).toFixed(1)}x`, padL - 8, y + 3);

    ctx.fillStyle = "#b45309";
    ctx.textAlign = "left";
    ctx.fillText(`${Math.round(100 * (1 - i / 4))}%`, W - padR + 8, y + 3);
  }

  const xAt = (i) => rows.length === 1 ? padL + plotW / 2 : padL + (i / (rows.length - 1)) * plotW;

  // Subtle depth area fill
  ctx.beginPath();
  rows.forEach((r, i) => {
    const x = xAt(i);
    const y = padT + plotH - (r.depth / maxD) * plotH;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.lineTo(xAt(rows.length - 1), padT + plotH);
  ctx.lineTo(xAt(0), padT + plotH);
  ctx.closePath();
  ctx.fillStyle = "rgba(15, 118, 110, 0.08)";
  ctx.fill();

  // Depth line
  ctx.beginPath();
  ctx.strokeStyle = "#0f766e";
  ctx.lineWidth = 2;
  rows.forEach((r, i) => {
    const x = xAt(i);
    const y = padT + plotH - (r.depth / maxD) * plotH;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // GC% line
  ctx.beginPath();
  ctx.strokeStyle = "#d97706";
  ctx.lineWidth = 1.4;
  rows.forEach((r, i) => {
    const x = xAt(i);
    const y = padT + plotH - (Math.min(100, Math.max(0, r.gc)) / 100) * plotH;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();

  if (rows.length === 1 || (hoverIndex >= 0 && hoverIndex < rows.length)) {
    const hi = rows.length === 1 ? 0 : hoverIndex;
    const hr = rows[hi];
    const hx = xAt(hi);
    const hyD = padT + plotH - (hr.depth / maxD) * plotH;
    const hyG = padT + plotH - (Math.min(100, Math.max(0, hr.gc)) / 100) * plotH;

    ctx.strokeStyle = "#94a3b8";
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = "#0f766e";
    ctx.beginPath(); ctx.arc(hx, hyD, 4.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#d97706";
    ctx.beginPath(); ctx.arc(hx, hyG, 3.8, 0, Math.PI * 2); ctx.fill();
  }

  ctx.textAlign = "left";
  ctx.font = `600 ${compact ? 10 : 11}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  ctx.fillStyle = "#0f766e";
  ctx.fillText(`Depth (max ${maxD.toFixed(1)}x)`, padL, 18);
  ctx.textAlign = "right";
  ctx.fillStyle = "#b45309";
  ctx.fillText(`GC% (${fmtNum(rows.length)} win)`, W - padR, 18);

  winChartMeta = { rows, padL, plotW, W, H };
}

function stopReplay() {
  if (replayRaf) {
    cancelAnimationFrame(replayRaf);
    replayRaf = null;
  }
}

function startReplay(mode) {
  if (!DATA) return;
  stopReplay();

  const c = DATA.stage15Experiments.contiguousFinalRun;
  const raceBanner = document.getElementById("race-banner");
  const statePill = document.getElementById("replay-state-pill");

  if (mode === "race") {
    raceBanner.hidden = false;
    raceBanner.innerHTML = `
      <div class="race-row">
        <div class="race-row-head"><span>Static Baseline (p15s.sh)</span><span id="race-stat-lbl">0.00 s / ${c.staticWallClockSec} s</span></div>
        <div class="bar-track"><div class="bar-fill fill-amber instant" id="race-stat-bar" style="width:0%"></div></div>
      </div>
      <div class="race-row">
        <div class="race-row-head"><span>Adaptive + HLPT (p15a.sh)</span><span id="race-adap-lbl">0.00 s / ${c.adaptiveWallClockSec} s</span></div>
        <div class="bar-track"><div class="bar-fill fill-accent instant" id="race-adap-bar" style="width:0%"></div></div>
      </div>
    `;
    mode = "adaptive";
    runReplayTimeline("race", c, statePill);
    return;
  }

  raceBanner.hidden = true;
  runReplayTimeline(mode, c, statePill);
}

function runReplayTimeline(mode, c, statePill) {
  const isRace = mode === "race";
  const displayMode = isRace ? "adaptive" : mode;
  const maxClock = Math.max(c.staticWallClockSec, c.adaptiveWallClockSec, 1);
  const targetClock = isRace ? maxClock : (displayMode === "static" ? c.staticWallClockSec : c.adaptiveWallClockSec);
  const mapTarget = displayMode === "static" ? c.staticMapMs : c.adaptiveMapMs;
  const redTarget = displayMode === "static" ? c.staticReduceMs : c.adaptiveReduceMs;
  const redBytes = displayMode === "static" ? c.staticReducerBytes : c.adaptiveReducerBytes;
  const modeMaxBytes = Math.max(1, ...redBytes);
  const savedSec = +(c.staticWallClockSec - c.adaptiveWallClockSec).toFixed(2);
  const savedTag = savedSec >= 0 ? `-${savedSec.toFixed(2)}s` : `+${Math.abs(savedSec).toFixed(2)}s`;
  const mapTaskCount = toFiniteNumber(c.nMaps, 8);

  const slotsWrap = document.getElementById("replay-slots");
  const fillCls = displayMode === "static" ? "fill-amber" : "fill-accent";

  const reducerCards = redBytes.map((b, i) => {
    const host = i % 2 === 0 ? "slave1" : "slave2";
    return `
      <div class="slot-box">
        <div class="slot-head"><span>Reducer ${i} (${host})</span><span id="rp-red-pct-${i}">0%</span></div>
        <div class="bar-track"><div class="bar-fill ${fillCls} instant" id="rp-red-bar-${i}" style="width:0%"></div></div>
        <div class="slot-sub">Output: ${(b / (1024 * 1024)).toFixed(2)} MiB</div>
      </div>
    `;
  }).join("");

  slotsWrap.innerHTML = `
    <div class="slot-box">
      <div class="slot-head"><span>${fmtNum(mapTaskCount)} Map Tasks (workers)</span><span id="rp-map-pct">0%</span></div>
      <div class="bar-track"><div class="bar-fill fill-baseline instant" id="rp-map-bar" style="width:0%"></div></div>
      <div class="slot-sub" id="rp-map-sum">Slot Sum: 0 ms</div>
    </div>
    ${reducerCards}
  `;

  const durationMs = prefersReducedMotion() ? 1 : Math.round(2400 * (targetClock / maxClock));
  const t0 = performance.now();
  if (statePill) statePill.textContent = isRace ? "Racing A/B..." : "Replaying...";

  const frame = (now) => {
    const rawFrac = Math.min(1, (now - t0) / durationMs);
    const curSec = targetClock * rawFrac;

    if (isRace) {
      const sPct = Math.min(100, (curSec / Math.max(0.01, c.staticWallClockSec)) * 100);
      const aPct = Math.min(100, (curSec / Math.max(0.01, c.adaptiveWallClockSec)) * 100);
      const sBar = document.getElementById("race-stat-bar");
      const aBar = document.getElementById("race-adap-bar");
      const sLbl = document.getElementById("race-stat-lbl");
      const aLbl = document.getElementById("race-adap-lbl");
      if (sBar) sBar.style.width = `${sPct.toFixed(1)}%`;
      if (aBar) aBar.style.width = `${aPct.toFixed(1)}%`;
      if (sLbl) sLbl.textContent = `${Math.min(curSec, c.staticWallClockSec).toFixed(2)} s / ${c.staticWallClockSec} s`;
      if (aLbl) {
        const doneTag = aPct >= 100 ? ` · Done (${savedTag})` : "";
        aLbl.textContent = `${Math.min(curSec, c.adaptiveWallClockSec).toFixed(2)} s / ${c.adaptiveWallClockSec} s${doneTag}`;
      }
    }

    const slotFrac = isRace ? Math.min(1, curSec / Math.max(0.01, c.adaptiveWallClockSec)) : rawFrac;
    const shownClock = Math.min(curSec, targetClock);
    document.getElementById("replay-clock").textContent = `${shownClock.toFixed(2)} s / ${targetClock} s`;

    const mapPct = Math.min(100, Math.round((slotFrac / 0.58) * 100));
    const redBaseFrac = Math.max(0, (slotFrac - 0.35) / 0.65);

    document.getElementById("rp-map-pct").textContent = `${mapPct}%`;
    document.getElementById("rp-map-bar").style.width = `${mapPct}%`;
    document.getElementById("rp-map-sum").textContent = `Slot Sum: ${fmtNum(Math.round(mapTarget * (mapPct / 100)))} ms`;

    redBytes.forEach((b, i) => {
      const weight = displayMode === "static" ? (0.45 + 0.55 * (b / modeMaxBytes)) : 0.96;
      const pct = Math.min(100, Math.round((redBaseFrac / weight) * 100));
      const pctEl = document.getElementById(`rp-red-pct-${i}`);
      const barEl = document.getElementById(`rp-red-bar-${i}`);
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (barEl) barEl.style.width = `${pct}%`;
    });

    document.getElementById("replay-red-sum").textContent = `${fmtNum(Math.round(redTarget * Math.min(1, redBaseFrac)))} ms`;

    if (rawFrac < 1) {
      replayRaf = requestAnimationFrame(frame);
    } else {
      replayRaf = null;
      if (statePill) {
        statePill.textContent = isRace
          ? (savedSec >= 0 ? `Adaptive Won (${savedTag})` : `Static Faster (${savedTag})`)
          : "Complete";
      }
    }
  };

  replayRaf = requestAnimationFrame(frame);
}

function updateCochranCalc() {
  const z = parseFloat(document.getElementById("sl-z").value);
  const e = parseFloat(document.getElementById("sl-err").value);
  const n0 = Math.ceil((z * z * 0.25) / (e * e));
  const totalReads = DATA
    ? DATA.stage13Partitioning.buckets.reduce((acc, b) => acc + b.reads, 0)
    : 171503169;
  const strata = 200;
  const totalSampled = n0 * strata;
  const pct = Math.min(100, (totalSampled / totalReads) * 100);

  document.getElementById("val-err").textContent = `${(e * 100).toFixed(1)}%`;
  document.getElementById("cochran-n0").textContent = fmtNum(n0);
  document.getElementById("cochran-pct").textContent = `${pct.toFixed(2)}% (${fmtNum(totalSampled)} reads)`;
}

function updateHlptWhatIf() {
  if (!DATA) return;
  const s1 = parseFloat(document.getElementById("sl-n1").value);
  const s2 = parseFloat(document.getElementById("sl-n2").value);
  const s3 = parseFloat(document.getElementById("sl-n3").value);
  document.getElementById("val-n1").textContent = `${s1.toFixed(1)}x`;
  document.getElementById("val-n2").textContent = `${s2.toFixed(1)}x`;
  document.getElementById("val-n3").textContent = `${s3.toFixed(1)}x`;

  const baseScores = DATA.cluster.nodes.map((n) => toFiniteNumber(n.speedScore, 7.83) * 1000);
  const mults = [s1, s2, s3];
  const nodes = DATA.cluster.nodes.map((n, idx) => ({
    label: idx === 0 ? "Master" : `Slave ${idx}`,
    mult: mults[idx],
    effSpeed: baseScores[idx] * mults[idx],
    hlptLoad: 0,
    rrLoad: 0,
    assigned: []
  }));

  const sortedNodes = nodes.slice().sort((a, b) => b.effSpeed - a.effSpeed);
  const buckets = DATA.stage13Partitioning.buckets.slice().sort((a, b) => b.reads - a.reads);

  buckets.forEach((bk, idx) => {
    const rrNode = sortedNodes[idx % sortedNodes.length];
    rrNode.rrLoad += bk.reads / rrNode.effSpeed;

    let best = sortedNodes[0];
    let bestFin = Infinity;
    for (const nd of sortedNodes) {
      const fin = nd.hlptLoad + bk.reads / nd.effSpeed;
      if (fin < bestFin) {
        bestFin = fin;
        best = nd;
      }
    }
    best.hlptLoad = bestFin;
    best.assigned.push(bk.mapper);
  });

  const rrMax = Math.max(...nodes.map((n) => n.rrLoad));
  const hlptMax = Math.max(...nodes.map((n) => n.hlptLoad));
  const sp = (rrMax / hlptMax).toFixed(3);
  const summary = nodes
    .map((n) => `${escapeHtml(n.label)} (${n.mult.toFixed(1)}x): ${escapeHtml(n.assigned.join(", ") || "—")}`)
    .join(" · ");

  document.getElementById("hlpt-whatif-out").innerHTML = `
    <div>Round-Robin: <strong>${rrMax.toFixed(1)} u</strong> · HLPT Makespan: <strong class="impact-pos">${hlptMax.toFixed(1)} u</strong> · Speedup: <strong class="impact-teal">${sp}x</strong></div>
    <div style="font-size:0.79rem;color:var(--muted);margin-top:6px">${summary}</div>
  `;
}

function updateJpCalc() {
  const sq = parseInt(document.getElementById("sl-sq").value, 10);
  const mq = parseInt(document.getElementById("sl-mq").value, 10);
  document.getElementById("val-sq").textContent = sq;
  document.getElementById("val-mq").textContent = mq;

  const ps = Math.pow(10, -sq / 10);
  const pm = Math.pow(10, -mq / 10);
  const pJoint = (sq === 0 || mq === 0) ? 1 : (1 - (1 - ps) * (1 - pm));
  const qJoint = pJoint >= 1 ? 0 : (pJoint <= 0 ? 99 : -10 * Math.log10(pJoint));
  const bin = qJoint <= 10 ? 0 : qJoint <= 20 ? 1 : qJoint <= 30 ? 2 : 3;
  document.getElementById("jp-out").innerHTML = `
    P(error) = <code>${pJoint.toExponential(2)}</code> · Joint Phred Q = <code>${qJoint.toFixed(1)}</code> → Discrete Bin: <strong class="impact-teal">qual${bin}</strong>
  `;
}

function openMobileSidebar() {
  const sb = document.getElementById("sidebar");
  const bd = document.getElementById("sidebar-backdrop");
  sb.classList.add("open");
  bd.classList.add("open");
  document.body.classList.add("drawer-open");
  document.getElementById("menu-toggle").setAttribute("aria-expanded", "true");
}

function closeMobileSidebar() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebar-backdrop").classList.remove("open");
  document.body.classList.remove("drawer-open");
  document.getElementById("menu-toggle").setAttribute("aria-expanded", "false");
}

function activateTab(tabName, updateHash = true) {
  const targetTab = PAGE_META[tabName] ? tabName : "cluster";
  const tabs = document.querySelectorAll(".side-link");
  const mobileTabs = document.querySelectorAll(".mnav-btn[data-tab]");
  const moreBtn = document.getElementById("mnav-more");
  const panels = document.querySelectorAll(".panel");
  tabs.forEach((b) => {
    const isActive = b.dataset.tab === targetTab;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-selected", String(isActive));
    b.setAttribute("tabindex", isActive ? "0" : "-1");
  });
  let matchedMobile = false;
  mobileTabs.forEach((b) => {
    const isActive = b.dataset.tab === targetTab;
    b.classList.toggle("active", isActive);
    if (isActive) {
      b.setAttribute("aria-current", "page");
      matchedMobile = true;
    } else {
      b.removeAttribute("aria-current");
    }
  });
  if (moreBtn) {
    moreBtn.classList.toggle("active", !matchedMobile);
  }
  panels.forEach((p) => p.classList.toggle("active", p.id === `tab-${targetTab}`));
  renderTopbarForTab(targetTab);
  closeMobileSidebar();
  if (updateHash && window.history && typeof window.history.replaceState === "function") {
    window.history.replaceState(null, "", `#${targetTab}`);
  }
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });

  if (targetTab === "cluster") {
    requestAnimationFrame(() => animateStage15Chart(true));
    animateBarsIn(document.getElementById("sec-reducers"));
  }
  if (targetTab === "partitioning") {
    animateBarsIn(document.getElementById("s13-bars"));
  }
  if (targetTab === "baseprofiler") {
    animateBarsIn(document.getElementById("storage-bars"));
    requestAnimationFrame(() => renderWindowChart());
  }
  if (targetTab === "sandbox") {
    animateBarsIn(document.getElementById("lab-bars-wrap"));
  }
  if (targetTab === "xai") {
    animateBarsIn(document.getElementById("xai-global-bars"));
  }
}

function setupCanvasTooltips() {
  const mrCanvas = document.getElementById("mr-chart");
  const mrTip = document.getElementById("mr-tooltip");
  const inspectMrAt = (clientX, clientY) => {
    const rect = mrCanvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const hit = mrBarRects.find((b) => x >= b.x1 && x <= b.x2);
    if (!hit) {
      mrTip.hidden = true;
      renderStage15Chart(1, -1);
      return;
    }
    renderStage15Chart(1, hit.idx);
    const g = hit.group;
    const deltaPct = (((g.adap - g.stat) / Math.max(0.01, g.stat)) * 100).toFixed(1);
    const sign = Number(deltaPct) > 0 ? "+" : "";
    mrTip.innerHTML = `
      <strong>${escapeHtml(g.name)}</strong>
      Static: ${Number(g.stat).toFixed(2)} s<br />
      Adaptive: ${Number(g.adap).toFixed(2)} s (${sign}${deltaPct}%)
    `;
    mrTip.hidden = false;
    const left = Math.max(8, Math.min(rect.width - mrTip.offsetWidth - 8, x + 10));
    const top = Math.max(8, clientY - rect.top - 56);
    mrTip.style.left = `${left}px`;
    mrTip.style.top = `${top}px`;
  };
  mrCanvas.addEventListener("mousemove", (e) => inspectMrAt(e.clientX, e.clientY));
  mrCanvas.addEventListener("touchstart", (e) => {
    if (e.touches[0]) inspectMrAt(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  mrCanvas.addEventListener("mouseleave", () => {
    mrTip.hidden = true;
    renderStage15Chart(1, -1);
  });

  const winCanvas = document.getElementById("window-canvas");
  const winTip = document.getElementById("win-tooltip");
  const inspectWinAt = (clientX, clientY) => {
    if (!winChartMeta || !winChartMeta.rows.length) {
      winTip.hidden = true;
      return;
    }
    const rect = winCanvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const { rows, padL, plotW } = winChartMeta;
    const frac = Math.min(1, Math.max(0, (x - padL) / Math.max(1, plotW)));
    const idx = Math.round(frac * (rows.length - 1));
    const r = rows[idx];
    renderWindowChart(idx);
    const winEnd = Number.isFinite(r.end) ? r.end : r.start + 9999;
    winTip.innerHTML = `
      <strong>${escapeHtml(formatChromLabel(r.chrom))}:${fmtNum(r.start)}–${fmtNum(winEnd)}</strong>
      Mean Depth: ${r.depth.toFixed(2)}x<br />
      GC Content: ${r.gc.toFixed(1)}%
    `;
    winTip.hidden = false;
    const left = Math.max(8, Math.min(rect.width - winTip.offsetWidth - 8, x + 10));
    const top = Math.max(8, clientY - rect.top - 58);
    winTip.style.left = `${left}px`;
    winTip.style.top = `${top}px`;
  };
  winCanvas.addEventListener("mousemove", (e) => inspectWinAt(e.clientX, e.clientY));
  winCanvas.addEventListener("touchmove", (e) => {
    if (e.touches[0]) inspectWinAt(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  winCanvas.addEventListener("touchstart", (e) => {
    if (e.touches[0]) inspectWinAt(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  winCanvas.addEventListener("mouseleave", () => {
    winTip.hidden = true;
    renderWindowChart(-1);
  });
}

function setupControls() {
  const tabButtons = Array.from(document.querySelectorAll(".side-link"));
  tabButtons.forEach((btn, idx) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const nextIdx = (idx + (e.key === "ArrowDown" ? 1 : -1) + tabButtons.length) % tabButtons.length;
        tabButtons[nextIdx].focus();
        activateTab(tabButtons[nextIdx].dataset.tab);
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        const nextIdx = e.key === "Home" ? 0 : tabButtons.length - 1;
        tabButtons[nextIdx].focus();
        activateTab(tabButtons[nextIdx].dataset.tab);
      }
    });
  });

  document.querySelectorAll(".mnav-btn[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });

  const mnavMore = document.getElementById("mnav-more");
  if (mnavMore) {
    mnavMore.addEventListener("click", () => {
      const sb = document.getElementById("sidebar");
      if (sb.classList.contains("open")) closeMobileSidebar();
      else openMobileSidebar();
    });
  }

  document.getElementById("menu-toggle").addEventListener("click", () => {
    const sb = document.getElementById("sidebar");
    if (sb.classList.contains("open")) closeMobileSidebar();
    else openMobileSidebar();
  });
  document.getElementById("sidebar-close").addEventListener("click", closeMobileSidebar);
  document.getElementById("sidebar-backdrop").addEventListener("click", closeMobileSidebar);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMobileSidebar();
  });

  document.getElementById("btn-play-stat").addEventListener("click", () => startReplay("static"));
  document.getElementById("btn-play-adap").addEventListener("click", () => startReplay("adaptive"));
  document.getElementById("btn-play-race").addEventListener("click", () => startReplay("race"));
  document.getElementById("btn-demo-tsv").addEventListener("click", () => {
    populateWindowSelector(buildDemoBenchmarkProfile(), "Benchmark Preview");
    showToast("Loaded 177-window benchmark region preview (hover chart to inspect)");
  });

  document.getElementById("sl-z").addEventListener("change", updateCochranCalc);
  document.getElementById("sl-err").addEventListener("input", updateCochranCalc);
  ["sl-n1", "sl-n2", "sl-n3"].forEach((id) => document.getElementById(id).addEventListener("input", updateHlptWhatIf));
  ["sl-sq", "sl-mq"].forEach((id) => document.getElementById(id).addEventListener("input", updateJpCalc));
  document.getElementById("chrom-select").addEventListener("change", () => renderWindowChart(-1));

  setupCanvasTooltips();

  let resizeTimer = null;
  const scheduleChartReflow = () => {
    if (window.innerWidth > 960) closeMobileSidebar();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      renderStage15Chart(1, -1);
      renderWindowChart(-1);
    }, 80);
  };
  window.addEventListener("resize", scheduleChartReflow);
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(scheduleChartReflow);
    document.querySelectorAll(".chart-box").forEach((box) => ro.observe(box));
  }

  const bindImportInput = (inputId, preferredPhase = null) => {
    const el = document.getElementById(inputId);
    if (!el) return;
    el.addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onerror = () => {
        setStatus("File read error", true);
        showToast(`Could not read ${file.name}`, true);
        e.target.value = "";
      };
      reader.onload = (ev) => {
        try {
          handleImportedClusterText(String(ev.target.result || ""), file.name, preferredPhase);
        } finally {
          e.target.value = "";
        }
      };
      reader.readAsText(file);
    });
  };
  bindImportInput("cluster-file-input", null);
  bindImportInput("p2-file-input", "phase2");
  bindImportInput("p3-file-input", "phase3");
  bindImportInput("xai-file-input", "xai");
}

function parseWindowAnalyticsTsv(txt) {
  const lines = String(txt || "").trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const firstCols = lines[0].split("\t").map((c) => c.trim().toLowerCase());

  // Reject Phase 2 / Phase 3 / XAI tables so they route to their dedicated parsers
  if (
    firstCols.includes("pattern_id")
    || firstCols.includes("contig_id")
    || firstCols.some((c) => c.startsWith("shap_") || c.startsWith("phi_"))
  ) return [];

  let chromIdx = 0;
  let startIdx = 1;
  let endIdx = 2;
  let depthIdx = 4;
  let gcIdx = 5;
  let startLine = 0;

  if (firstCols.includes("win_start") || firstCols.includes("window_mean_depth") || firstCols.includes("mean_depth")) {
    startLine = 1;
    chromIdx = firstCols.indexOf("chrom");
    startIdx = firstCols.indexOf("win_start");
    endIdx = firstCols.indexOf("win_end");
    depthIdx = firstCols.indexOf("window_mean_depth");
    if (depthIdx < 0) depthIdx = firstCols.indexOf("mean_depth");
    if (depthIdx < 0) depthIdx = firstCols.indexOf("covered_mean_depth");
    gcIdx = firstCols.indexOf("gc_pct");
    if (chromIdx < 0 || startIdx < 0 || depthIdx < 0 || gcIdx < 0) return [];
  }

  const rows = [];
  for (let i = startLine; i < lines.length; i++) {
    const cols = lines[i].split("\t");
    if (cols.length < 6) continue;
    const chrom = (cols[chromIdx] || "").trim();
    const start = Number(cols[startIdx]);
    const end = endIdx >= 0 && cols[endIdx] !== undefined ? Number(cols[endIdx]) : start + 9999;
    const depth = Number(cols[depthIdx]);
    const gc = Number(cols[gcIdx]);
    if (i === 0 && (!Number.isFinite(start) || !Number.isFinite(depth))) continue;
    if (!chrom || !Number.isFinite(start) || !Number.isFinite(depth) || !Number.isFinite(gc)) continue;
    rows.push({ chrom, start, end: Number.isFinite(end) ? end : start + 9999, depth, gc });
  }
  return rows;
}

function handleImportedClusterText(txt, fileName, preferredPhase = null) {
  if (fileName.toLowerCase().endsWith(".json")) {
    try {
      const obj = JSON.parse(txt);
      const mr = obj.stage_1_5_hadoop_mapreduce;
      const ver = obj.stage_1_6_verification;
      const staticRec = mr && (mr.static_samaddar || mr.static_baseline);
      if (mr && staticRec && mr.adaptive_proposed && ver) {
        if (!DATA) {
          setStatus("Base telemetry not loaded", true);
          showToast("Wait for base telemetry to load (or run via local HTTP server) before importing Phase 1 JSON.", true);
          return;
        }
        const c = DATA.stage15Experiments.contiguousFinalRun;
        c.staticWallClockSec = toFiniteNumber(staticRec.wall_clock_sec, c.staticWallClockSec);
        c.adaptiveWallClockSec = toFiniteNumber(mr.adaptive_proposed.wall_clock_sec, c.adaptiveWallClockSec);
        c.speedup = toFiniteNumber(mr.speedup, +(c.staticWallClockSec / Math.max(0.01, c.adaptiveWallClockSec)).toFixed(4));
        c.makespanReductionPct = +(((c.staticWallClockSec - c.adaptiveWallClockSec) / Math.max(0.01, c.staticWallClockSec)) * 100).toFixed(2);
        if (mr.n_maps != null) c.nMaps = toFiniteNumber(mr.n_maps, 8);
        if (staticRec.counters && mr.adaptive_proposed.counters) {
          c.staticMapMs = toFiniteNumber(staticRec.counters.map_time_ms, c.staticMapMs);
          c.adaptiveMapMs = toFiniteNumber(mr.adaptive_proposed.counters.map_time_ms, c.adaptiveMapMs);
          c.staticReduceMs = toFiniteNumber(staticRec.counters.reduce_time_ms, c.staticReduceMs);
          c.adaptiveReduceMs = toFiniteNumber(mr.adaptive_proposed.counters.reduce_time_ms, c.adaptiveReduceMs);
          c.mapTimeReductionPct = +(((c.staticMapMs - c.adaptiveMapMs) / Math.max(1, c.staticMapMs)) * 100).toFixed(2);
          c.reduceTimeReductionPct = +(((c.staticReduceMs - c.adaptiveReduceMs) / Math.max(1, c.staticReduceMs)) * 100).toFixed(2);
        }
        if (Array.isArray(staticRec.reducer_part_bytes)) {
          c.staticReducerBytes = staticRec.reducer_part_bytes.map((x) => toFiniteNumber(x, 0));
        }
        if (Array.isArray(mr.adaptive_proposed.reducer_part_bytes)) {
          c.adaptiveReducerBytes = mr.adaptive_proposed.reducer_part_bytes.map((x) => toFiniteNumber(x, 0));
        }
        if (staticRec.reducer_straggler_factor != null) c.staticReducerSf = toFiniteNumber(staticRec.reducer_straggler_factor, c.staticReducerSf);
        if (staticRec.reducer_cv_pct != null) c.staticReducerCvPct = toFiniteNumber(staticRec.reducer_cv_pct, c.staticReducerCvPct);
        if (mr.adaptive_proposed.reducer_straggler_factor != null) c.adaptiveReducerSf = toFiniteNumber(mr.adaptive_proposed.reducer_straggler_factor, c.adaptiveReducerSf);
        if (mr.adaptive_proposed.reducer_cv_pct != null) c.adaptiveReducerCvPct = toFiniteNumber(mr.adaptive_proposed.reducer_cv_pct, c.adaptiveReducerCvPct);
        if (ver.static_vs_adaptive) {
          DATA.stage16Verification.staticRows = toFiniteNumber(ver.static_vs_adaptive.static_rows, DATA.stage16Verification.staticRows);
          DATA.stage16Verification.adaptiveRows = toFiniteNumber(ver.static_vs_adaptive.adaptive_rows, DATA.stage16Verification.adaptiveRows);
          if (typeof ver.static_vs_adaptive.sha256_identical === "boolean") {
            DATA.stage16Verification.sha256Identical = ver.static_vs_adaptive.sha256_identical;
          }
        }
        if (ver.samtools_mpileup_ground_truth) {
          DATA.stage16Verification.samtoolsConcordanceCount = toFiniteNumber(ver.samtools_mpileup_ground_truth.exact_coverage_matches, DATA.stage16Verification.samtoolsConcordanceCount);
          DATA.stage16Verification.samtoolsConcordancePct = toFiniteNumber(ver.samtools_mpileup_ground_truth.concordance_pct, DATA.stage16Verification.samtoolsConcordancePct);
          DATA.stage16Verification.maxCoverageDiscrepancyReads = toFiniteNumber(ver.samtools_mpileup_ground_truth.max_abs_diff, DATA.stage16Verification.maxCoverageDiscrepancyReads);
        }
        const hdrStat = document.getElementById("hdr-red-static");
        const hdrAdap = document.getElementById("hdr-red-adap");
        if (hdrStat && c.staticReducerSf != null && c.staticReducerCvPct != null) {
          hdrStat.textContent = `Static (SF ${Number(c.staticReducerSf).toFixed(2)}, CV ${Number(c.staticReducerCvPct).toFixed(1)}%)`;
        }
        if (hdrAdap) {
          hdrAdap.textContent = `Adaptive (${formatReductionPct(c.reduceTimeReductionPct)} Reduce Slot Time)`;
        }
        renderAll(false);
        startReplay("adaptive");
        setStatus(`Loaded ${fileName}`);
        showToast(`Loaded live cluster telemetry from ${fileName}`);
        activateTab("cluster");
      } else if ((preferredPhase === "xai" || preferredPhase === null) && tryImportXaiJson(obj, fileName)) {
        setStatus(`Loaded ${fileName}`);
        showToast(`Imported Explainable AI (XAI) audit from ${fileName}`);
        activateTab("xai");
      } else if (preferredPhase !== "phase3" && tryImportPhase2Json(obj, fileName)) {
        setStatus(`Loaded ${fileName}`);
        showToast(`Imported Phase 2 SeqClust output from ${fileName}`);
        activateTab("phase2");
      } else if (preferredPhase !== "phase2" && tryImportPhase3Json(obj, fileName)) {
        setStatus(`Loaded ${fileName}`);
        showToast(`Imported Phase 3 ContigClust output from ${fileName}`);
        activateTab("phase3");
      } else if (tryImportXaiJson(obj, fileName)) {
        setStatus(`Loaded ${fileName}`);
        showToast(`Imported Explainable AI (XAI) audit from ${fileName}`);
        activateTab("xai");
      } else if (tryImportPhase2Json(obj, fileName)) {
        setStatus(`Loaded ${fileName}`);
        showToast(`Imported Phase 2 SeqClust output from ${fileName}`);
        activateTab("phase2");
      } else if (tryImportPhase3Json(obj, fileName)) {
        setStatus(`Loaded ${fileName}`);
        showToast(`Imported Phase 3 ContigClust output from ${fileName}`);
        activateTab("phase3");
      } else {
        setStatus("Unsupported JSON schema", true);
        showToast(`Unsupported JSON schema in ${fileName}`, true);
      }
    } catch (err) {
      setStatus("Invalid JSON", true);
      showToast(`Could not parse JSON: ${err.message}`, true);
    }
    return;
  }

  // TSV routing: XAI TSV -> Phase 2 TSV -> Phase 3 TSV -> Phase 1 10-kb Window TSV -> Sandbox 4-col TSV
  if (tryImportXaiTsv(txt, fileName)) {
    setStatus(`Loaded ${fileName}`);
    showToast(`Imported Explainable AI SHAP values from ${fileName}`);
    activateTab("xai");
    return;
  }
  if (tryImportPhase2Tsv(txt, fileName)) {
    setStatus(`Loaded ${fileName}`);
    showToast(`Imported Phase 2 SeqClust patterns from ${fileName}`);
    activateTab("phase2");
    return;
  }
  if (tryImportPhase3Tsv(txt, fileName)) {
    setStatus(`Loaded ${fileName}`);
    showToast(`Imported Phase 3 ContigClust contigs from ${fileName}`);
    activateTab("phase3");
    return;
  }
  const winRows = parseWindowAnalyticsTsv(txt);
  if (winRows.length > 0) {
    populateWindowSelector(winRows, `HDFS TSV (${fileName})`);
    setStatus(`Loaded ${fmtNum(winRows.length)} windows`);
    showToast(`Loaded ${fmtNum(winRows.length)} real 10-kb windows from ${fileName}`);
    activateTab("baseprofiler");
    return;
  }
  const parsedLab = parseLabInput(txt);
  if (parsedLab.bins.length > 0) {
    document.getElementById("lab-input-text").value = txt;
    runLabPartitioning();
    setStatus(`Loaded ${fileName}`);
    showToast(`Loaded ${fmtNum(parsedLab.bins.length)} genomic bins into Partitioning Sandbox from ${fileName}`);
    activateTab("sandbox");
    return;
  }
  setStatus("Empty or unrecognized TSV", true);
  showToast(`No valid Phase 1–3 or XAI genomic rows found in ${fileName}`, true);
}

/* ============================================================================
 * PAGE 4: LIVE LAB & PHASE 2–3 EXPLORERS
 * ============================================================================ */

const DEMO_SKEWED_TSV = [
  "chrom\tstart\tend\tread_depth",
  "chr1\t2000001\t2100000\t4.4",
  "chr1\t2100001\t2200000\t24.5",
  "chr1\t2200001\t2300000\t36.2",
  "chr1\t2300001\t2400000\t34.8",
  "chr1\t2400001\t2500000\t25.4",
  "chr1\t2500001\t3000000\t4.3",
  "chr1\t3000001\t3500000\t4.1",
  "chr1\t121000001\t121500000\t0.6",
  "chr1\t121500001\t122000000\t0.4",
  "chr1\t122000001\t122500000\t0.3",
  "chr1\t122500001\t123000000\t0.4",
  "chr1\t123000001\t123500000\t0.5",
  "chr1\t123500001\t124000000\t0.7",
  "chr20\t1000001\t1500000\t4.5",
  "chr20\t1500001\t2000000\t4.9",
  "chr20\t2000001\t2500000\t4.4",
  "chr20\t2500001\t3000000\t4.7",
  "chr20\t3000001\t3500000\t4.6",
  "chr22\t16000001\t16500000\t5.1",
  "chr22\t16500001\t17000000\t5.4",
  "chr22\t17000001\t17500000\t4.9",
  "chr22\t17500001\t18000000\t5.2",
  "chr22\t18000001\t18500000\t5.0",
  "MT\t1\t4142\t1140.0",
  "MT\t4143\t8284\t1085.0",
  "MT\t8285\t12426\t1120.0",
  "MT\t12427\t16569\t1040.0"
].join("\n");

const DEMO_SAMPLE_SAM = [
  "@HD\tVN:1.6\tSO:coordinate",
  "@SQ\tSN:chr1\tLN:249250621",
  "@SQ\tSN:chr20\tLN:63025520",
  "@SQ\tSN:chr22\tLN:51304566",
  "@SQ\tSN:MT\tLN:16569",
  "R01\t99\tchr1\t2012400\t60\t100M\t=\t2012600\t300\tACGT\tIIII",
  "R02\t99\tchr1\t2064100\t60\t100M\t=\t2064300\t300\tACGT\tIIII",
  "R03\t99\tchr1\t2105200\t60\t100M\t=\t2105400\t300\tACGT\tIIII",
  "R04\t147\tchr1\t2111800\t60\t100M\t=\t2111600\t-300\tACGT\tIIII",
  "R05\t99\tchr1\t2119300\t60\t100M\t=\t2119500\t300\tACGT\tIIII",
  "R06\t147\tchr1\t2125400\t60\t100M\t=\t2125200\t-300\tACGT\tIIII",
  "R07\t99\tchr1\t2131900\t60\t100M\t=\t2132100\t300\tACGT\tIIII",
  "R08\t99\tchr1\t2142000\t60\t100M\t=\t2142200\t300\tACGT\tIIII",
  "R09\t99\tchr1\t2158100\t60\t100M\t=\t2158300\t300\tACGT\tIIII",
  "R10\t147\tchr1\t2162900\t60\t100M\t=\t2162700\t-300\tACGT\tIIII",
  "R11\t99\tchr1\t2174000\t60\t100M\t=\t2174200\t300\tACGT\tIIII",
  "R12\t99\tchr1\t2181500\t60\t100M\t=\t2181700\t300\tACGT\tIIII",
  "R13\t99\tchr1\t2193000\t60\t100M\t=\t2193200\t300\tACGT\tIIII",
  "R14\t99\tchr1\t121510000\t42\t100M\t=\t121510200\t300\tACGT\tIIII",
  "R15\t99\tchr20\t1010500\t60\t100M\t=\t1010700\t300\tACGT\tIIII",
  "R16\t147\tchr20\t1035200\t60\t100M\t=\t1035000\t-300\tACGT\tIIII",
  "R17\t99\tchr20\t1061800\t60\t100M\t=\t1062000\t300\tACGT\tIIII",
  "R18\t99\tchr20\t1114000\t60\t100M\t=\t1114200\t300\tACGT\tIIII",
  "R19\t99\tchr22\t16012000\t60\t100M\t=\t16012200\t300\tACGT\tIIII",
  "R20\t147\tchr22\t16039000\t60\t100M\t=\t16038800\t-300\tACGT\tIIII",
  "R21\t99\tchr22\t16068000\t60\t100M\t=\t16068200\t300\tACGT\tIIII",
  "R22\t99\tchr22\t16115000\t60\t100M\t=\t16115200\t300\tACGT\tIIII",
  "R23\t99\tMT\t420\t60\t100M\t=\t620\t300\tACGT\tIIII",
  "R24\t147\tMT\t980\t60\t100M\t=\t780\t-300\tACGT\tIIII",
  "R25\t99\tMT\t1540\t60\t100M\t=\t1740\t300\tACGT\tIIII",
  "R26\t99\tMT\t2310\t60\t100M\t=\t2510\t300\tACGT\tIIII",
  "R27\t147\tMT\t3190\t60\t100M\t=\t2990\t-300\tACGT\tIIII",
  "R28\t99\tMT\t4450\t60\t100M\t=\t4650\t300\tACGT\tIIII",
  "R29\t99\tMT\t5820\t60\t100M\t=\t6020\t300\tACGT\tIIII",
  "R30\t147\tMT\t6910\t60\t100M\t=\t6710\t-300\tACGT\tIIII",
  "R31\t99\tMT\t7480\t60\t100M\t=\t7680\t300\tACGT\tIIII",
  "R32\t99\tMT\t8910\t60\t100M\t=\t9110\t300\tACGT\tIIII",
  "R33\t99\tMT\t10240\t60\t100M\t=\t10440\t300\tACGT\tIIII",
  "R34\t147\tMT\t11650\t60\t100M\t=\t11450\t-300\tACGT\tIIII",
  "R35\t99\tMT\t13120\t60\t100M\t=\t13320\t300\tACGT\tIIII",
  "R36\t99\tMT\t14880\t60\t100M\t=\t15080\t300\tACGT\tIIII",
  "R37\t147\tMT\t15620\t60\t100M\t=\t15420\t-300\tACGT\tIIII",
  "R38\t99\tMT\t16100\t60\t100M\t=\t16300\t300\tACGT\tIIII"
].join("\n");

const SEQCLUST_SAMPLES = [
  { id: "NA12878", bit: 1, cls: "s0" },
  { id: "NA12891", bit: 2, cls: "s1" },
  { id: "NA12892", bit: 4, cls: "s2" },
  { id: "HG00096", bit: 8, cls: "s3" }
];

const CONTIG_CLASS_META = {
  CONSERVED_MATCH: { badge: "cc-conserved", seg: "seg-conserved", short: "Conserved" },
  HIGH_GC_CONSERVED: { badge: "cc-highgc", seg: "seg-highgc", short: "High-GC" },
  VARIANT_MISMATCH_RICH: { badge: "cc-variant", seg: "seg-variant", short: "Variant" },
  INDEL_ENRICHED: { badge: "cc-indel", seg: "seg-indel", short: "Indel" },
  LOW_QUALITY_COMPLEX: { badge: "cc-lowqual", seg: "seg-lowqual", short: "Low-Qual" },
  MIXED_FEATURE: { badge: "cc-mixed", seg: "seg-mixed", short: "Mixed" }
};

function fmtCompactLoad(val, unit) {
  if (unit === "reads") return `${fmtNum(Math.round(val))} reads`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2)}M obs`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K obs`;
  return `${Math.round(val)} obs`;
}

function parseLabInput(rawText) {
  const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) {
    return { format: "EMPTY", bins: [], readCount: 0, unit: "base-obs" };
  }

  let looksLikeSam = lines.some((l) => /^@(HD|SQ|RG|PG|CO)\b/.test(l));
  if (!looksLikeSam) {
    for (const l of lines) {
      if (l.startsWith("#")) continue;
      const cols = l.split("\t");
      if (cols.length >= 10 && /^\d+$/.test(cols[1]) && /^\d+$/.test(cols[3]) && /^(\*|[0-9]+[MIDNSHP=X]+)$/.test(cols[5])) {
        looksLikeSam = true;
        break;
      }
    }
  }

  if (looksLikeSam) {
    const chromOrder = [];
    const chromLenMap = new Map();
    const binMap = new Map();
    let readCount = 0;
    const binSize = 50000;

    for (const line of lines) {
      if (line.startsWith("@SQ")) {
        const snMatch = line.match(/\bSN:([^\t\s]+)/);
        const lnMatch = line.match(/\bLN:(\d+)/);
        if (snMatch && lnMatch) chromLenMap.set(snMatch[1], parseInt(lnMatch[1], 10));
        continue;
      }
      if (line.startsWith("@")) continue;
      const cols = line.split("\t");
      if (cols.length < 4) continue;
      const flag = parseInt(cols[1], 10);
      const chrom = cols[2];
      const pos = parseInt(cols[3], 10);
      if (!Number.isFinite(flag) || (flag & 4) !== 0) continue;
      if (!chrom || chrom === "*" || !Number.isFinite(pos) || pos < 1) continue;

      readCount += 1;
      const binIdx = Math.floor((pos - 1) / binSize);
      if (!binMap.has(chrom)) {
        chromOrder.push(chrom);
        binMap.set(chrom, new Map());
      }
      const cMap = binMap.get(chrom);
      const existing = cMap.get(binIdx);
      if (existing) {
        existing.reads += 1;
      } else {
        const start = binIdx * binSize + 1;
        const maxLen = chromLenMap.get(chrom);
        const rawEnd = (binIdx + 1) * binSize;
        const end = maxLen && maxLen >= start ? Math.min(rawEnd, maxLen) : rawEnd;
        cMap.set(binIdx, { chrom, binIdx, start, end, reads: 1 });
      }
    }

    const bins = [];
    for (const chrom of chromOrder) {
      const sorted = Array.from(binMap.get(chrom).values()).sort((a, b) => a.binIdx - b.binIdx);
      for (const b of sorted) {
        bins.push({
          chrom: b.chrom,
          start: b.start,
          end: b.end,
          spanBp: b.end - b.start + 1,
          depth: b.reads,
          weight: b.reads
        });
      }
    }
    return { format: "SAM", bins, readCount, unit: "reads" };
  }

  const bins = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) continue;
    const cols = line.includes("\t") ? line.split("\t") : line.split(/\s+/);
    if (cols.length < 4) continue;
    const chrom = cols[0];
    const start = Number(cols[1]);
    const end = Number(cols[2]);
    const depth = cols.length >= 6 && Number.isFinite(Number(cols[4])) ? Number(cols[4]) : Number(cols[3]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(depth)) continue;
    if (end < start || depth < 0) continue;
    const spanBp = Math.max(1, Math.round(end - start + 1));
    const weight = Math.max(1, Math.round(spanBp * depth));
    bins.push({ chrom, start: Math.round(start), end: Math.round(end), spanBp, depth, weight });
  }
  return { format: "TSV", bins, readCount: bins.length, unit: "base-obs" };
}

function refineBinsForK(bins, kParts, isSam) {
  const minBins = isSam ? kParts : Math.max(24, kParts * 4);
  if (bins.length >= minBins || bins.length === 0) return bins.slice();
  const subCount = Math.ceil(minBins / bins.length);
  const out = [];
  for (const b of bins) {
    const splits = Math.min(subCount, Math.max(1, b.spanBp));
    if (splits <= 1) {
      out.push(b);
      continue;
    }
    for (let s = 0; s < splits; s++) {
      const subStart = b.start + Math.floor((s * b.spanBp) / splits);
      const subEnd = s === splits - 1 ? b.end : b.start + Math.floor(((s + 1) * b.spanBp) / splits) - 1;
      const subSpan = Math.max(1, subEnd - subStart + 1);
      const subWeight = Math.max(1, (b.weight * subSpan) / b.spanBp);
      out.push({ chrom: b.chrom, start: subStart, end: subEnd, spanBp: subSpan, depth: b.depth, weight: subWeight });
    }
  }
  return out;
}

function mergeContiguousIntervals(regs) {
  const merged = [];
  for (const r of regs) {
    const prev = merged[merged.length - 1];
    if (prev && prev.chrom === r.chrom && prev.end + 1 >= r.start) {
      prev.end = Math.max(prev.end, r.end);
      prev.spanBp = prev.end - prev.start + 1;
    } else {
      merged.push({ chrom: r.chrom, start: r.start, end: r.end, spanBp: r.end - r.start + 1 });
    }
  }
  return merged;
}

function labSliceUniform(bins, kParts) {
  const totalBp = bins.reduce((acc, b) => acc + b.spanBp, 0);
  const targetBp = totalBp / kParts;
  const rem = bins.map((b) => ({ ...b }));
  const buckets = Array.from({ length: kParts }, () => []);
  const loads = new Array(kParts).fill(0);
  let idx = 0;

  for (let b = 0; b < kParts; b++) {
    let need = b < kParts - 1 ? targetBp : Number.MAX_SAFE_INTEGER;
    while (idx < rem.length && need > 0) {
      const cur = rem[idx];
      const avail = cur.end - cur.start + 1;
      if (avail <= need || avail <= 1 || b === kParts - 1) {
        buckets[b].push({ chrom: cur.chrom, start: cur.start, end: cur.end, spanBp: avail });
        loads[b] += cur.weight;
        need -= avail;
        idx += 1;
      } else {
        const take = Math.max(1, Math.min(avail - 1, Math.round(need)));
        const frac = take / avail;
        const wTake = cur.weight * frac;
        buckets[b].push({ chrom: cur.chrom, start: cur.start, end: cur.start + take - 1, spanBp: take });
        loads[b] += wTake;
        rem[idx] = {
          ...cur,
          start: cur.start + take,
          spanBp: avail - take,
          weight: Math.max(0, cur.weight - wTake)
        };
        need = 0;
      }
    }
  }
  return {
    buckets: buckets.map(mergeContiguousIntervals),
    loads
  };
}

function labContiguousPrefixPack(bins, kParts) {
  const n = bins.length;
  const buckets = Array.from({ length: kParts }, () => []);
  const loads = new Array(kParts).fill(0);
  let idx = 0;

  for (let b = 0; b < kParts; b++) {
    if (b === kParts - 1) {
      while (idx < n) {
        buckets[b].push(bins[idx]);
        loads[b] += bins[idx].weight;
        idx += 1;
      }
      break;
    }

    let remW = 0;
    for (let j = idx; j < n; j++) remW += bins[j].weight;
    const remBuckets = kParts - b;
    const targetW = remW / remBuckets;
    const reserve = kParts - 1 - b;
    let cur = 0;

    while (idx < n - reserve) {
      const w = bins[idx].weight;
      if (cur === 0 || Math.abs(cur + w - targetW) <= Math.abs(cur - targetW)) {
        buckets[b].push(bins[idx]);
        cur += w;
        idx += 1;
      } else {
        break;
      }
    }
    loads[b] = cur;
  }

  return {
    buckets: buckets.map(mergeContiguousIntervals),
    loads
  };
}

function computeLoadMetrics(loads) {
  const k = Math.max(1, loads.length);
  const total = loads.reduce((a, b) => a + b, 0);
  const mean = total / k;
  const max = Math.max(0, ...loads);
  const min = Math.min(...loads);
  const sf = mean > 0 ? max / mean : 1;
  const imbPct = mean > 0 ? ((max - min) / mean) * 100 : 0;
  const variance = k > 1
    ? loads.reduce((acc, x) => acc + Math.pow(x - mean, 2), 0) / (k - 1)
    : 0;
  const cvPct = mean > 0 ? (Math.sqrt(variance) / mean) * 100 : 0;
  return { total, mean, max, min, sf, imbPct, cvPct };
}

function runLabPartitioning() {
  const textEl = document.getElementById("lab-input-text");
  const mapperSlider = document.getElementById("lab-mappers");
  if (!textEl || !mapperSlider) return;

  const kParts = parseInt(mapperSlider.value, 10) || 4;
  document.getElementById("val-lab-mappers").textContent = `${kParts} Mappers`;

  const parsed = parseLabInput(textEl.value);
  const pill = document.getElementById("lab-format-pill");

  if (!parsed.bins.length) {
    if (pill) pill.textContent = "Awaiting Valid Input";
    document.getElementById("lab-kpi-static-sf").textContent = "—";
    document.getElementById("lab-kpi-static-sub").textContent = "Paste valid SAM or TSV rows";
    document.getElementById("lab-kpi-adap-sf").textContent = "—";
    document.getElementById("lab-kpi-adap-sub").textContent = "chrom, start, end, depth";
    document.getElementById("lab-kpi-drop").textContent = "—";
    document.getElementById("lab-kpi-drop-sub").textContent = "—";
    document.getElementById("lab-kpi-regions").textContent = "0";
    document.getElementById("lab-kpi-regions-sub").textContent = "No valid rows parsed";
    document.getElementById("lab-bars-static").innerHTML = "";
    document.getElementById("lab-bars-adap").innerHTML = "";
    document.getElementById("lab-splits-tbody").innerHTML = `<tr><td colspan="6" class="empty-row-cell">No valid SAM alignments or TSV intervals detected. Click "Load Skewed Demo Input" to reset.</td></tr>`;
    return;
  }

  const refined = refineBinsForK(parsed.bins, kParts, parsed.format === "SAM");
  const statRes = labSliceUniform(refined, kParts);
  const adapRes = labContiguousPrefixPack(refined, kParts);
  const statM = computeLoadMetrics(statRes.loads);
  const adapM = computeLoadMetrics(adapRes.loads);

  const imbDropPct = statM.imbPct > 0
    ? ((statM.imbPct - adapM.imbPct) / statM.imbPct) * 100
    : 0;
  const sfDropPct = statM.sf > 0
    ? ((statM.sf - adapM.sf) / statM.sf) * 100
    : 0;

  const uniqueChroms = new Set(parsed.bins.map((b) => formatChromLabel(b.chrom)));
  const totalBp = parsed.bins.reduce((acc, b) => acc + b.spanBp, 0);

  if (pill) {
    pill.textContent = parsed.format === "SAM"
      ? `SAM · ${fmtNum(parsed.readCount)} reads → ${fmtNum(parsed.bins.length)} 50-kb bins`
      : `TSV · ${fmtNum(parsed.bins.length)} regions`;
  }

  document.getElementById("lab-kpi-static-sf").textContent = `${statM.sf.toFixed(2)}x`;
  document.getElementById("lab-kpi-static-sub").textContent = `CV ${statM.cvPct.toFixed(1)}% · Imb ${statM.imbPct.toFixed(1)}%`;

  document.getElementById("lab-kpi-adap-sf").textContent = `${adapM.sf.toFixed(2)}x`;
  document.getElementById("lab-kpi-adap-sub").textContent = `CV ${adapM.cvPct.toFixed(1)}% · Imb ${adapM.imbPct.toFixed(1)}%`;

  const dropEl = document.getElementById("lab-kpi-drop");
  dropEl.textContent = `${imbDropPct >= 0 ? "-" : "+"}${Math.abs(imbDropPct).toFixed(1)}%`;
  dropEl.classList.toggle("positive", imbDropPct >= 0);
  document.getElementById("lab-kpi-drop-sub").textContent = `SF drop ${sfDropPct >= 0 ? "-" : "+"}${Math.abs(sfDropPct).toFixed(1)}%`;

  document.getElementById("lab-kpi-regions").textContent = `${fmtNum(parsed.bins.length)} ${parsed.format === "SAM" ? "bins" : "rows"}`;
  document.getElementById("lab-kpi-regions-sub").textContent = `${uniqueChroms.size} chroms · ${(totalBp / 1e6).toFixed(2)} Mbp`;

  document.getElementById("hdr-lab-static").textContent = `Static Uniform [p, q] (SF ${statM.sf.toFixed(2)}x, CV ${statM.cvPct.toFixed(1)}%)`;
  document.getElementById("hdr-lab-adap").textContent = `Adaptive Prefix-Sum (SF ${adapM.sf.toFixed(2)}x, CV ${adapM.cvPct.toFixed(1)}%)`;

  const maxLoad = Math.max(1, ...statRes.loads, ...adapRes.loads);
  const renderLabBars = (loads, cls, markStraggler) => {
    const localMax = Math.max(...loads);
    const total = Math.max(1, loads.reduce((a, b) => a + b, 0));
    return loads.map((ld, i) => {
      const share = ((ld / total) * 100).toFixed(1);
      const isStraggler = markStraggler && ld === localMax && statM.sf > 1.15;
      const tag = isStraggler ? `<span class="straggler-tag">Straggler</span>` : "";
      return `
        <div class="bar-row">
          <div class="bar-meta">
            <span><strong>Mapper ${i}</strong>${tag}</span>
            <span>${escapeHtml(fmtCompactLoad(ld, parsed.unit))} (<strong>${escapeHtml(share)}%</strong>)</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill ${cls}" data-target-w="${((ld / maxLoad) * 100).toFixed(1)}" style="width:0%"></div>
          </div>
        </div>
      `;
    }).join("");
  };

  document.getElementById("lab-bars-static").innerHTML = renderLabBars(statRes.loads, "fill-amber", true);
  document.getElementById("lab-bars-adap").innerHTML = renderLabBars(adapRes.loads, "fill-accent", false);
  animateBarsIn(document.getElementById("lab-bars-wrap"));

  const totalAdapW = Math.max(1, adapRes.loads.reduce((a, b) => a + b, 0));
  document.getElementById("lab-splits-tbody").innerHTML = adapRes.buckets.map((regs, i) => {
    const spanBp = regs.reduce((acc, r) => acc + r.spanBp, 0);
    const load = adapRes.loads[i];
    const share = ((load / totalAdapW) * 100).toFixed(1);
    const intervalsHtml = regs.length
      ? regs.map((r) => `<code>${escapeHtml(formatChromLabel(r.chrom))}:${fmtNum(r.start)}–${fmtNum(r.end)}</code>`).join(" ")
      : `<span class="sub-chrom">—</span>`;
    return `
      <tr>
        <td><strong>M${i}</strong></td>
        <td>${intervalsHtml}</td>
        <td class="num">${regs.length}</td>
        <td class="num">${fmtNum(spanBp)}</td>
        <td class="num">${escapeHtml(fmtCompactLoad(load, parsed.unit))}</td>
        <td class="num impact-col impact-teal">${escapeHtml(share)}%</td>
      </tr>
    `;
  }).join("");
}

/* --- Section B: Phase 2 (SeqClust) Bitmask Intersection + Bottom-Up Merging --- */

function buildSeqClustDataset() {
  const loci = [
    {
      chrom: "chr1",
      start: 2100001,
      seqs: {
        NA12878: "ACGTTAGCTAGCGTACGTAGTCATGTCGGAATTCCGGCGGAACCATGC",
        NA12891: "ACGTTAGCTAGCGTACGTAGTCATGCCGGAATTCCGGCTTCGAAATGC",
        NA12892: "ACGTTAGCTAGCGTACGTAGCGCTACCGGAATTCCGGCGGAACCATGC",
        HG00096: "ACGTTAGCTAACGTACGTAGCGCTACCGGAATTCCGGCGGAACCATGC"
      }
    },
    {
      chrom: "chr20",
      start: 1050001,
      seqs: {
        NA12878: "GGCTAGCTAAACGT" + "TTGGCCA" + "CCGA" + "GCTAG",
        NA12891: "GGCTAGCTAAACGT" + "TTGGCCA" + "AATC" + "GCTAG",
        NA12892: "GGCTAGCTATTGCA" + "TTGGCCA" + "CCGA" + "GCTAG",
        HG00096: "GGCTAGCTAAACGT" + "TTGGCCA" + "AATC" + "GCTAG"
      }
    }
  ];

  const positions = [];
  for (const locus of loci) {
    const len = locus.seqs.NA12878.length;
    for (let i = 0; i < len; i++) {
      const alleles = {};
      for (const s of SEQCLUST_SAMPLES) {
        const base = locus.seqs[s.id][i];
        alleles[base] = (alleles[base] || 0) | s.bit;
      }
      positions.push({ chrom: locus.chrom, pos: locus.start + i, alleles });
    }
  }
  return positions;
}

const SEQCLUST_DEMO_POSITIONS = buildSeqClustDataset();

function popcountBits(mask) {
  let m = mask >>> 0;
  let c = 0;
  while (m) {
    c += m & 1;
    m >>>= 1;
  }
  return c;
}

function parseGenomicRangeFilter(input) {
  const raw = String(input || "").trim();
  if (!raw || /^all$/i.test(raw)) return null;
  const cleaned = raw.replace(/,/g, "");
  const m = cleaned.match(/^([^:\s]+)(?::(\d+)(?:-(\d+))?)?$/);
  if (!m) return { invalid: true, raw };
  const chromNorm = formatChromLabel(m[1]).toLowerCase();
  const start = m[2] ? parseInt(m[2], 10) : 1;
  const end = m[3] ? parseInt(m[3], 10) : (m[2] ? start : Number.MAX_SAFE_INTEGER);
  return {
    invalid: false,
    chromNorm,
    start: Math.min(start, end),
    end: Math.max(start, end)
  };
}

function runSeqClustAlgorithm(positions, minShared, maxOverlap) {
  const byChrom = new Map();
  for (const p of positions) {
    if (!byChrom.has(p.chrom)) byChrom.set(p.chrom, []);
    byChrom.get(p.chrom).push(p);
  }

  const allPatterns = [];
  let bitmaskOps = 0;

  for (const [chrom, list] of byChrom.entries()) {
    list.sort((a, b) => a.pos - b.pos);

    // Level 0: Exact base-level bitmask runs (contiguous positions sharing identical mask)
    const exactRuns = [];
    const activeByMask = new Map();

    for (const p of list) {
      const nextActive = new Map();
      for (const [base, mask] of Object.entries(p.alleles)) {
        if (popcountBits(mask) < minShared) continue;
        const prev = activeByMask.get(mask);
        if (prev && prev.end + 1 === p.pos) {
          prev.end = p.pos;
          prev.seq += base;
          nextActive.set(mask, prev);
        } else {
          const seg = { chrom, start: p.pos, end: p.pos, seq: base, mask };
          exactRuns.push(seg);
          nextActive.set(mask, seg);
        }
      }
      activeByMask.clear();
      for (const [k, v] of nextActive.entries()) activeByMask.set(k, v);
    }

    exactRuns.sort((a, b) => a.start - b.start || b.mask - a.mask);

    // Level 1: Bottom-up pairwise contiguous bitmask intersection (A.end + 1 === B.start)
    const level1Map = new Map();
    const keyOf = (s) => `${s.start}:${s.end}:${s.mask}`;
    for (let i = 0; i < exactRuns.length; i++) {
      const a = exactRuns[i];
      for (let j = 0; j < exactRuns.length; j++) {
        if (i === j) continue;
        const b = exactRuns[j];
        if (a.end + 1 !== b.start) continue;
        bitmaskOps += 1;
        const inter = a.mask & b.mask;
        if (popcountBits(inter) >= minShared) {
          const merged = { chrom, start: a.start, end: b.end, seq: a.seq + b.seq, mask: inter };
          level1Map.set(keyOf(merged), merged);
        }
      }
    }

    // Level 2+: Iterative bottom-up consolidation to fixpoint for both 0-bp contiguous and overlap modes
    let changed = true;
    let guard = 0;
    const poolMap = new Map();
    for (const s of exactRuns) poolMap.set(keyOf(s), s);
    for (const s of level1Map.values()) poolMap.set(keyOf(s), s);
    while (changed && guard < 16) {
      changed = false;
      guard += 1;
      const arr = Array.from(poolMap.values());
      for (let i = 0; i < arr.length; i++) {
        const a = arr[i];
        for (let j = 0; j < arr.length; j++) {
          if (i === j) continue;
          const b = arr[j];
          if (a.start >= b.start || a.end >= b.end) continue;
          const ov = a.end - b.start + 1;
          if (ov < 0 || ov > maxOverlap) continue;
          if (ov > 0 && a.seq.slice(a.seq.length - ov) !== b.seq.slice(0, ov)) continue;
          bitmaskOps += 1;
          const inter = a.mask & b.mask;
          if (popcountBits(inter) < minShared) continue;
          const merged = {
            chrom,
            start: a.start,
            end: b.end,
            seq: a.seq + b.seq.slice(ov),
            mask: inter
          };
          const k = keyOf(merged);
          if (!poolMap.has(k)) {
            poolMap.set(k, merged);
            changed = true;
          }
        }
      }
    }

    const uniq = Array.from(poolMap.values());

    const maximal = uniq.filter((p) => {
      return !uniq.some((q) => {
        if (q === p) return false;
        const covers = q.start <= p.start && q.end >= p.end;
        const supersetMask = (q.mask & p.mask) === p.mask;
        const strictlyBetter = q.start < p.start || q.end > p.end || q.mask !== p.mask;
        return covers && supersetMask && strictlyBetter;
      });
    });

    maximal.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || b.mask - a.mask);
    allPatterns.push(...maximal);
  }

  return { patterns: allPatterns, bitmaskOps };
}

function normalizeBitmapHex(rawMask, rawHex) {
  if (typeof rawHex === "string" && rawHex.trim()) {
    const clean = rawHex.trim().replace(/^0x/i, "");
    if (/^[0-9a-fA-F]+$/.test(clean)) return `0x${clean.toUpperCase()}`;
  }
  if (typeof rawMask === "string" && rawMask.trim()) {
    const s = rawMask.trim();
    if (/^0x[0-9a-fA-F]+$/i.test(s)) return `0x${s.slice(2).toUpperCase()}`;
    if (/^[01]+$/.test(s)) {
      try { return `0x${BigInt(`0b${s}`).toString(16).toUpperCase()}`; } catch { /* fallback */ }
    }
    if (/^[0-9a-fA-F]+$/.test(s)) return `0x${s.toUpperCase()}`;
  }
  const n = Math.max(0, Math.floor(toFiniteNumber(rawMask, 0)));
  return `0x${n.toString(16).toUpperCase()}`;
}

function renderSampleBitmapChips(mask, customSamples, bitmapHex = null) {
  const hex = normalizeBitmapHex(mask, bitmapHex);
  const chips = [];
  if (Array.isArray(customSamples) && customSamples.length) {
    customSamples.slice(0, 8).forEach((name, idx) => {
      chips.push(`<span class="sample-chip s${idx % 4}">${escapeHtml(name)}</span>`);
    });
    if (customSamples.length > 8) {
      chips.push(`<span class="sample-chip">+${customSamples.length - 8} more</span>`);
    }
  } else {
    for (const s of SEQCLUST_SAMPLES) {
      if ((mask & s.bit) !== 0) {
        chips.push(`<span class="sample-chip ${s.cls}">${escapeHtml(s.id)}</span>`);
      }
    }
  }
  return `<div class="bitmap-cell"><code>${escapeHtml(hex)}</code>${chips.join("")}</div>`;
}

function updatePhase2Kpis(count, countSub, longestText, longestSub, conservedText, conservedSub, opsText, opsSub) {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set("p2-kpi-count", count);
  set("p2-kpi-count-sub", countSub);
  set("p2-kpi-longest", longestText);
  set("p2-kpi-longest-sub", longestSub);
  set("p2-kpi-conserved", conservedText);
  set("p2-kpi-conserved-sub", conservedSub);
  set("p2-kpi-ops", opsText);
  set("p2-kpi-ops-sub", opsSub);
}

function renderSeqClust() {
  const minSharedEl = document.getElementById("sc-min-shared");
  const maxOverlapEl = document.getElementById("sc-max-overlap");
  const rangeEl = document.getElementById("sc-range-filter");
  if (!minSharedEl || !maxOverlapEl || !rangeEl) return;

  const minShared = parseInt(minSharedEl.value, 10) || 2;
  const maxOverlap = parseInt(maxOverlapEl.value, 10) || 0;
  const rangeFilter = parseGenomicRangeFilter(rangeEl.value);
  maxOverlapEl.disabled = Boolean(importedSeqClust);

  document.querySelectorAll(".range-chip").forEach((chip) => {
    const active = chip.dataset.range.toLowerCase() === String(rangeEl.value || "All").trim().toLowerCase();
    chip.classList.toggle("active", active);
  });

  const tbody = document.getElementById("seqclust-tbody");
  const summaryEl = document.getElementById("seqclust-summary");

  if (rangeFilter && rangeFilter.invalid) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row-cell">Invalid range format "${escapeHtml(rangeFilter.raw)}". Use <code>All</code> or <code>chr1:2100001-2100030</code>.</td></tr>`;
    summaryEl.innerHTML = `<strong>Range Parser:</strong> Enter <code>All</code>, a chromosome (<code>chr1</code>), or an interval (<code>chr1:2100001-2100030</code>).`;
    updatePhase2Kpis("—", "Invalid range", "—", "Check syntax", "—", "—", "—", "—");
    return;
  }

  if (importedSeqClust) {
    const totalSamples = importedSeqClust.totalSamples || 4;
    const filtered = importedSeqClust.patterns.filter((p) => {
      if (p.sharedCount < minShared) return false;
      if (!rangeFilter) return true;
      const cNorm = formatChromLabel(p.chrom).toLowerCase();
      return cNorm === rangeFilter.chromNorm && p.end >= rangeFilter.start && p.start <= rangeFilter.end;
    });

    if (!filtered.length) {
      const emptyMsg = importedSeqClust.patterns.length === 0
        ? "Imported Phase 2 summary metrics (per-pattern array not embedded in file). See summary below or click Reset to Demo."
        : "No imported SeqClust patterns match the current filters.";
      tbody.innerHTML = `<tr><td colspan="6" class="empty-row-cell">${escapeHtml(emptyMsg)}</td></tr>`;
    } else {
      tbody.innerHTML = filtered.map((p, idx) => `
        <tr>
          <td><code>${escapeHtml(p.id || `P2-${String(idx + 1).padStart(3, "0")}`)}</code></td>
          <td><code>${escapeHtml(formatChromLabel(p.chrom))}:${fmtNum(p.start)}–${fmtNum(p.end)}</code></td>
          <td class="num">${fmtNum(p.lengthBp)} bp</td>
          <td><span class="seq-code">${escapeHtml(p.seq)}</span></td>
          <td>${renderSampleBitmapChips(p.mask, p.samples, p.bitmapHex)}</td>
          <td class="num impact-col ${p.sharedCount >= totalSamples ? "impact-pos" : "impact-teal"}">${escapeHtml(p.sharedCount)} / ${escapeHtml(totalSamples)}</td>
        </tr>
      `).join("");
    }
    const longestImp = filtered.reduce((best, p) => (!best || p.lengthBp > best.lengthBp ? p : best), null);
    const fullConserved = filtered.filter((p) => p.sharedCount >= totalSamples).reduce((acc, p) => acc + p.lengthBp, 0);
    updatePhase2Kpis(
      fmtNum(filtered.length),
      `of ${fmtNum(importedSeqClust.totalReported)} reported`,
      longestImp ? `${fmtNum(longestImp.lengthBp)} bp` : "—",
      longestImp ? `${formatChromLabel(longestImp.chrom)}:${fmtNum(longestImp.start)}` : "No matching motif",
      `${fmtNum(fullConserved)} bp`,
      `${totalSamples}/${totalSamples} cohort samples`,
      importedSeqClust.runtimeLabel || "Imported",
      importedSeqClust.fileName
    );
    summaryEl.innerHTML = `<strong>Imported Phase 2 Output (${escapeHtml(importedSeqClust.fileName)}):</strong> Showing <strong>${fmtNum(filtered.length)}</strong> of ${fmtNum(importedSeqClust.totalReported)} clustered patterns.${importedSeqClust.note ? ` ${escapeHtml(importedSeqClust.note)}` : ""}`;
    return;
  }

  const filteredPos = SEQCLUST_DEMO_POSITIONS.filter((p) => {
    if (!rangeFilter) return true;
    return formatChromLabel(p.chrom).toLowerCase() === rangeFilter.chromNorm
      && p.pos >= rangeFilter.start
      && p.pos <= rangeFilter.end;
  });

  if (!filteredPos.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row-cell">No profiled positions fall inside <code>${escapeHtml(rangeEl.value)}</code>. Try <code>chr1:2100001-2100030</code> or <code>All</code>.</td></tr>`;
    summaryEl.innerHTML = `<strong>SeqClust Output:</strong> 0 positions in selected genomic window.`;
    updatePhase2Kpis("0", "No positions in range", "—", "Adjust range filter", "0 bp", "4/4 samples", "0", "0 bp scanned");
    return;
  }

  const { patterns, bitmaskOps } = runSeqClustAlgorithm(filteredPos, minShared, maxOverlap);

  if (!patterns.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row-cell">No shared patterns meet Min Shared Samples = ${escapeHtml(minShared)}.</td></tr>`;
  } else {
    tbody.innerHTML = patterns.map((p, idx) => {
      const len = p.end - p.start + 1;
      const cnt = popcountBits(p.mask);
      return `
        <tr>
          <td><code>P2-${String(idx + 1).padStart(3, "0")}</code></td>
          <td><code>${escapeHtml(formatChromLabel(p.chrom))}:${fmtNum(p.start)}–${fmtNum(p.end)}</code></td>
          <td class="num">${fmtNum(len)} bp</td>
          <td><span class="seq-code">${escapeHtml(p.seq)}</span></td>
          <td>${renderSampleBitmapChips(p.mask)}</td>
          <td class="num impact-col ${cnt === 4 ? "impact-pos" : "impact-teal"}">${cnt} / 4</td>
        </tr>
      `;
    }).join("");
  }

  const longest = patterns.reduce((best, p) => (!best || (p.end - p.start) > (best.end - best.start) ? p : best), null);
  const conservedAll4 = patterns.filter((p) => p.mask === 15).reduce((acc, p) => acc + (p.end - p.start + 1), 0);
  const longestLen = longest ? longest.end - longest.start + 1 : 0;
  updatePhase2Kpis(
    fmtNum(patterns.length),
    `${maxOverlap === 0 ? "0 bp contiguous" : "1 bp overlap"} · min ${minShared}/4`,
    longest ? `${fmtNum(longestLen)} bp` : "—",
    longest ? `${formatChromLabel(longest.chrom)}:${fmtNum(longest.start)}–${fmtNum(longest.end)}` : "No pattern",
    `${fmtNum(conservedAll4)} bp`,
    `Strict 4/4 conserved (${fmtNum(filteredPos.length)} bp locus)`,
    fmtNum(bitmaskOps),
    "Integer bitwise AND ops"
  );
  const longestText = longest
    ? `<strong>${longestLen} bp</strong> (<code>${escapeHtml(formatChromLabel(longest.chrom))}:${fmtNum(longest.start)}–${fmtNum(longest.end)}</code>, <code>0x${longest.mask.toString(16).toUpperCase()}</code>)`
    : "—";
  summaryEl.innerHTML = `
    <strong>SeqClust Bitmask Summary:</strong> Discovered <strong>${fmtNum(patterns.length)}</strong> maximal shared patterns across <strong>${fmtNum(filteredPos.length)} bp</strong> (mode: <code>${maxOverlap === 0 ? "0 bp contiguous" : "1 bp overlap"}</code>, <code>${fmtNum(bitmaskOps)}</code> integer bitwise intersections). Longest shared motif: ${longestText} · Strict 4/4 conserved bases: <strong>${fmtNum(conservedAll4)} bp</strong>.
  `;
}

function normalizePhase2PatternList(rawList, fallbackSamples = 4) {
  return rawList.slice(0, 200).map((item, idx) => {
    const chrom = item.chrom || item.chromosome || "chr1";
    const start = toFiniteNumber(item.start ?? item.start_pos ?? item.pos, idx + 1);
    const end = toFiniteNumber(item.end ?? item.end_pos, start);
    const seq = String(item.pattern_seq || item.sequence || item.shared_sequence || item.consensus || item.seq || "—");
    const bitmapHex = normalizeBitmapHex(
      item.sample_bitmap ?? item.mask ?? item.bitmap,
      item.sample_bitmap_hex || item.bitmap_hex
    );
    const maskNum = parseInt(bitmapHex.slice(2), 16);
    const mask = Number.isSafeInteger(maskNum) ? maskNum : 0;
    const itemSamples = Array.isArray(item.sample_ids || item.samples)
      ? (item.sample_ids || item.samples)
      : (typeof item.sample_ids === "string" && item.sample_ids.trim() ? item.sample_ids.split(",").map((s) => s.trim()).filter(Boolean) : null);
    const sharedCount = toFiniteNumber(
      item.sample_count ?? item.shared_count ?? (itemSamples ? itemSamples.length : popcountBits(mask)),
      Math.min(2, fallbackSamples)
    );
    return {
      id: item.pattern_id || item.id || `P2-${String(idx + 1).padStart(3, "0")}`,
      chrom,
      start,
      end,
      lengthBp: toFiniteNumber(item.length_bp ?? item.length, Math.max(1, end - start + 1)),
      seq,
      mask,
      bitmapHex,
      samples: itemSamples,
      sharedCount
    };
  });
}

function tryImportPhase2Json(obj, fileName) {
  const lname = String(fileName || "").toLowerCase();
  const phaseStr = String(obj.pipeline_phase || obj.phase || obj.algorithm || obj.module || "").toLowerCase();
  let rawList = obj.top_patterns || obj.shared_patterns || obj.patterns || obj.clusters
    || (obj.seqclust && (obj.seqclust.top_patterns || obj.seqclust.shared_patterns || obj.seqclust.patterns));

  // Support real seqclust_interval_index.json ({ chromosomes: { chr1: { nodes: [...] } } })
  if (!Array.isArray(rawList) && obj.chromosomes && typeof obj.chromosomes === "object") {
    const extracted = [];
    for (const chromEntry of Object.values(obj.chromosomes)) {
      if (chromEntry && Array.isArray(chromEntry.nodes)) {
        for (const node of chromEntry.nodes) {
          if (node && (node.pattern_id || node.pattern_seq || node.sample_bitmap_hex)) extracted.push(node);
        }
      }
    }
    if (extracted.length) rawList = extracted;
  }

  const looksPhase2 = lname.includes("seqclust") || lname.includes("p2_")
    || phaseStr.includes("seqclust") || phaseStr.includes("phase2") || phaseStr.includes("phase 2")
    || Array.isArray(rawList) || obj.shared_patterns_count != null
    || (obj.seqclust && typeof obj.seqclust === "object");
  if (!looksPhase2) return false;

  const list = Array.isArray(rawList) ? rawList : [];
  const sampleNames = Array.isArray(obj.sample_ids || obj.samples)
    ? (obj.sample_ids || obj.samples)
    : (obj.sample_id_map && typeof obj.sample_id_map === "object" ? Object.keys(obj.sample_id_map) : []);
  const totalSamples = toFiniteNumber(
    obj.total_samples ?? obj.num_samples ?? obj.sample_count ?? (sampleNames.length || null),
    4
  );
  const normalized = normalizePhase2PatternList(list, totalSamples);
  const summaryObj = obj.summary || obj.seqclust || {};
  const paramsObj = obj.parameters || {};
  const totalReported = toFiniteNumber(
    obj.shared_patterns_count ?? obj.total_patterns ?? obj.pattern_count ?? summaryObj.shared_patterns_count ?? summaryObj.total_patterns,
    normalized.length
  );

  const noteParts = [];
  let runtimeLabel = "Imported";
  if (obj.runtime_ms != null) {
    const ms = toFiniteNumber(obj.runtime_ms, 0);
    runtimeLabel = `${ms.toFixed(1)} ms`;
    noteParts.push(`Runtime: ${runtimeLabel}`);
  } else if (obj.elapsed_sec != null || summaryObj.elapsed_sec != null || obj.wall_clock_sec != null) {
    const sec = toFiniteNumber(obj.elapsed_sec ?? summaryObj.elapsed_sec ?? obj.wall_clock_sec, 0);
    runtimeLabel = `${sec} s`;
    noteParts.push(`Runtime: ${runtimeLabel}`);
  }
  const minSh = paramsObj.min_samples ?? obj.min_shared_samples ?? summaryObj.min_shared_samples;
  const baseCnt = obj.total_input_rows ?? obj.total_bases_clustered ?? summaryObj.total_bases_clustered ?? obj.clustered_bases;
  if (minSh != null) noteParts.push(`Min Shared: ${toFiniteNumber(minSh)}`);
  if (baseCnt != null) noteParts.push(`Profiled Rows: ${fmtNum(toFiniteNumber(baseCnt))}`);

  importedSeqClust = {
    fileName,
    patterns: normalized,
    totalReported,
    totalSamples,
    runtimeLabel,
    note: noteParts.join(" · ")
  };

  const pill = document.getElementById("seqclust-source-pill");
  const resetBtn = document.getElementById("btn-seqclust-reset");
  if (pill) pill.textContent = `Imported (${fileName})`;
  if (resetBtn) resetBtn.hidden = false;
  renderSeqClust();
  return true;
}

function tryImportPhase2Tsv(txt, fileName) {
  const lines = String(txt || "").trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return false;
  const hdr = lines[0].split("\t").map((c) => c.trim().toLowerCase());
  if (!hdr.includes("pattern_id") && !hdr.includes("sample_bitmap_hex")) return false;
  const idxOf = (name) => hdr.indexOf(name);
  const items = [];
  let maxSamples = 2;
  for (let i = 1; i < lines.length && items.length < 200; i++) {
    const cols = lines[i].split("\t");
    const sampleCount = toFiniteNumber(cols[idxOf("sample_count")], 2);
    maxSamples = Math.max(maxSamples, sampleCount);
    items.push({
      pattern_id: cols[idxOf("pattern_id")],
      chrom: cols[idxOf("chrom")],
      start: cols[idxOf("start")],
      end: cols[idxOf("end")],
      length_bp: cols[idxOf("length_bp")],
      pattern_seq: cols[idxOf("pattern_seq")],
      sample_count: sampleCount,
      sample_bitmap_hex: cols[idxOf("sample_bitmap_hex")],
      sample_ids: idxOf("sample_ids") >= 0 ? cols[idxOf("sample_ids")] : ""
    });
  }
  if (!items.length) return false;
  importedSeqClust = {
    fileName,
    patterns: normalizePhase2PatternList(items, maxSamples),
    totalReported: lines.length - 1,
    totalSamples: maxSamples,
    runtimeLabel: "TSV Import",
    note: `Parsed ${fmtNum(items.length)} rows from TSV`
  };
  const pill = document.getElementById("seqclust-source-pill");
  const resetBtn = document.getElementById("btn-seqclust-reset");
  if (pill) pill.textContent = `Imported (${fileName})`;
  if (resetBtn) resetBtn.hidden = false;
  renderSeqClust();
  return true;
}

/* --- Section C: Phase 3 (ContigClust) Feature Classification & Single-Pass Segmentation --- */

function buildContigClustProfile() {
  const startPos = 2100101;
  const seqStr =
    "ATGCTAGCTAGCATCGATCG" + // 0..19   (20 bp) Conserved match
    "GCGGCGCGCCGCGGCGCG" +   // 20..37  (18 bp) High-GC conserved
    "ACTGCTAGTCAGTA" +       // 38..51  (14 bp) Borderline variant ramp (13% -> 26%)
    "GTCAGTCCAGTCAT" +       // 52..65  (14 bp) Strong variant hotspot (29% -> 36%)
    "TTTTTTTTAAAAAAAA" +     // 66..81  (16 bp) Indel-enriched homopolymer (10% -> 24%)
    "ATATCGATATCGATCG" +     // 82..97  (16 bp) Low-quality complex repeat
    "GCTAGCATGCAT" +         // 98..109 (12 bp) Conserved flank
    "CGGCCGCGCG";            // 110..119 (10 bp) High-GC motif

  const bases = [];
  for (let i = 0; i < 120; i++) {
    const refBase = seqStr[i] || "A";
    let depth = 32;
    let misRate = 0.03;
    let indelRate = 0.01;
    let lowQualPct = 4;

    if (i < 20) {
      depth = 30 + (i % 5);
      misRate = 0.02 + (i % 3) * 0.01;
      indelRate = 0.008;
      lowQualPct = 3;
    } else if (i < 38) {
      depth = 34 + (i % 6);
      misRate = 0.03 + (i % 3) * 0.01;
      indelRate = 0.01;
      lowQualPct = 4;
    } else if (i < 52) {
      // Smooth mismatch ramp across default 20% threshold
      const t = (i - 38) / 13;
      depth = 28 + (i % 4);
      misRate = 0.13 + t * 0.13;
      indelRate = 0.02;
      lowQualPct = 7;
    } else if (i < 66) {
      depth = 26 + (i % 5);
      misRate = 0.29 + ((i - 52) % 4) * 0.022;
      indelRate = 0.03;
      lowQualPct = 9;
    } else if (i < 82) {
      // Smooth indel ramp across default 15% threshold
      const t = (i - 66) / 15;
      depth = 24 + (i % 5);
      misRate = 0.05;
      indelRate = 0.10 + t * 0.15;
      lowQualPct = 11;
    } else if (i < 98) {
      depth = 15 + (i % 4);
      misRate = 0.08;
      indelRate = 0.05;
      lowQualPct = 38 + (i % 4) * 3;
    } else if (i < 110) {
      depth = 31 + (i % 4);
      misRate = 0.03;
      indelRate = 0.01;
      lowQualPct = 4;
    } else {
      depth = 35 + (i % 4);
      misRate = 0.03;
      indelRate = 0.01;
      lowQualPct = 5;
    }

    const cigarMismatch = Math.round(depth * misRate);
    const cigarIndelTotal = Math.round(depth * indelRate);
    const cigarDel = Math.ceil(cigarIndelTotal * 0.6);
    const cigarIns = cigarIndelTotal - cigarDel;
    const cigarMatch = Math.max(0, depth - cigarMismatch - cigarIndelTotal);

    bases.push({
      chrom: "chr1",
      pos: startPos + i,
      refBase,
      depth,
      cigarMatch,
      cigarMismatch,
      cigarDel,
      cigarIns,
      lowQualPct,
      gcPct: 50
    });
  }

  // Compute local 7-bp sliding GC% for accurate CpG / high-GC window detection
  for (let i = 0; i < bases.length; i++) {
    const lo = Math.max(0, i - 3);
    const hi = Math.min(bases.length - 1, i + 3);
    let gc = 0;
    for (let j = lo; j <= hi; j++) {
      if (bases[j].refBase === "G" || bases[j].refBase === "C") gc += 1;
    }
    bases[i].gcPct = +((gc / (hi - lo + 1)) * 100).toFixed(1);
  }
  return bases;
}

const CONTIGCLUST_DEMO_BASES = buildContigClustProfile();

function classifyContigBase(b, mismatchThresh, indelThresh) {
  const depth = Math.max(1, b.depth);
  const matchPct = (b.cigarMatch / depth) * 100;
  const misPct = (b.cigarMismatch / depth) * 100;
  const indelPct = ((b.cigarDel + b.cigarIns) / depth) * 100;
  if (indelPct >= indelThresh) return "INDEL_ENRICHED";
  if (misPct >= mismatchThresh) return "VARIANT_MISMATCH_RICH";
  if (b.lowQualPct >= 30 || b.depth < 8) return "LOW_QUALITY_COMPLEX";
  if (matchPct >= 85 && b.gcPct >= 60) return "HIGH_GC_CONSERVED";
  if (matchPct >= 85) return "CONSERVED_MATCH";
  return "MIXED_FEATURE";
}

function runContigClustSegmentation(bases, mismatchThresh, indelThresh) {
  const contigs = [];
  let cur = null;

  const finalize = (c) => {
    const n = c.bases.length;
    const sumDepth = c.bases.reduce((a, b) => a + b.depth, 0);
    const sumMatch = c.bases.reduce((a, b) => a + b.cigarMatch, 0);
    const sumMis = c.bases.reduce((a, b) => a + b.cigarMismatch, 0);
    const sumIndel = c.bases.reduce((a, b) => a + b.cigarDel + b.cigarIns, 0);
    const sumGc = c.bases.reduce((a, b) => a + b.gcPct, 0);
    const denom = Math.max(1, sumDepth);
    return {
      id: `CC-${String(contigs.length + 1).padStart(2, "0")}`,
      chrom: c.chrom,
      start: c.start,
      end: c.end,
      lengthBp: n,
      featureClass: c.featureClass,
      consensusSeq: c.bases.map((b) => b.refBase).join(""),
      meanDepth: +(sumDepth / n).toFixed(1),
      matchPct: +((sumMatch / denom) * 100).toFixed(1),
      mismatchPct: +((sumMis / denom) * 100).toFixed(1),
      indelPct: +((sumIndel / denom) * 100).toFixed(1),
      gcPct: +(sumGc / n).toFixed(1)
    };
  };

  for (const b of bases) {
    const cls = classifyContigBase(b, mismatchThresh, indelThresh);
    if (cur && cur.chrom === b.chrom && cur.end + 1 === b.pos && cur.featureClass === cls) {
      cur.end = b.pos;
      cur.bases.push(b);
    } else {
      if (cur) contigs.push(finalize(cur));
      cur = { chrom: b.chrom, start: b.pos, end: b.pos, featureClass: cls, bases: [b] };
    }
  }
  if (cur) contigs.push(finalize(cur));
  return contigs;
}

function updateContigDetailPanel(contig) {
  const detailEl = document.getElementById("contig-detail");
  if (!detailEl) return;
  if (!contig) {
    detailEl.textContent = "Hover or select any segment on the track to inspect consensus bases, depth, CIGAR ratios, and GC%.";
    return;
  }
  const meta = CONTIG_CLASS_META[contig.featureClass] || CONTIG_CLASS_META.CONSERVED_MATCH;
  detailEl.innerHTML = `
    <strong>${escapeHtml(contig.id)}</strong> ·
    <code>${escapeHtml(formatChromLabel(contig.chrom))}:${fmtNum(contig.start)}–${fmtNum(contig.end)}</code> (${fmtNum(contig.lengthBp)} bp) ·
    <span class="class-badge ${meta.badge}">${escapeHtml(contig.featureClass)}</span> ·
    Depth <strong>${contig.meanDepth.toFixed(1)}x</strong> ·
    Match <strong>${contig.matchPct.toFixed(1)}%</strong> / Mis <strong>${contig.mismatchPct.toFixed(1)}%</strong> / Indel <strong>${contig.indelPct.toFixed(1)}%</strong> ·
    GC <strong>${contig.gcPct.toFixed(1)}%</strong> ·
    Consensus: <span class="seq-code">${escapeHtml(contig.consensusSeq)}</span>
  `;
}

function selectContigById(id) {
  selectedContigId = id;
  document.querySelectorAll(".contig-seg").forEach((el) => {
    el.classList.toggle("selected", el.dataset.contigId === id);
  });
  document.querySelectorAll("tr.contig-row").forEach((el) => {
    const sel = el.dataset.contigId === id;
    el.classList.toggle("selected", sel);
    el.setAttribute("aria-selected", sel ? "true" : "false");
  });
  const found = currentContigs.find((c) => c.id === id) || null;
  updateContigDetailPanel(found);
}

function updatePhase3Kpis(count, countSub, meanLen, meanLenSub, comp, compSub, depth, depthSub) {
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set("p3-kpi-count", count);
  set("p3-kpi-count-sub", countSub);
  set("p3-kpi-meanlen", meanLen);
  set("p3-kpi-meanlen-sub", meanLenSub);
  set("p3-kpi-compaction", comp);
  set("p3-kpi-compaction-sub", compSub);
  set("p3-kpi-depth", depth);
  set("p3-kpi-depth-sub", depthSub);
}

function renderContigClust() {
  const misEl = document.getElementById("cc-mismatch");
  const indelEl = document.getElementById("cc-indel");
  const filterEl = document.getElementById("cc-class-filter");
  if (!misEl || !indelEl || !filterEl) return;

  const mismatchThresh = parseInt(misEl.value, 10) || 20;
  const indelThresh = parseInt(indelEl.value, 10) || 15;
  const classFilter = filterEl.value || "ALL";
  misEl.disabled = Boolean(importedContigClust);
  indelEl.disabled = Boolean(importedContigClust);
  document.getElementById("val-cc-mismatch").textContent = `${mismatchThresh}%`;
  document.getElementById("val-cc-indel").textContent = `${indelThresh}%`;

  const allContigs = importedContigClust
    ? importedContigClust.contigs
    : runContigClustSegmentation(CONTIGCLUST_DEMO_BASES, mismatchThresh, indelThresh);

  currentContigs = allContigs;
  const visibleContigs = classFilter === "ALL"
    ? allContigs
    : allContigs.filter((c) => c.featureClass === classFilter);

  const trackEl = document.getElementById("contig-track");
  const axisEl = document.getElementById("contig-axis");
  const tbody = document.getElementById("contigclust-tbody");
  const summaryEl = document.getElementById("contigclust-summary");
  const tipEl = document.getElementById("contig-tooltip");
  if (tipEl) tipEl.hidden = true;

  if (!allContigs.length) {
    trackEl.innerHTML = "";
    axisEl.innerHTML = "";
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row-cell">No contig segments available.</td></tr>`;
    summaryEl.innerHTML = importedContigClust
      ? `<strong>Imported Phase 3 Summary (${escapeHtml(importedContigClust.fileName)}):</strong> ${escapeHtml(importedContigClust.note || "Summary loaded.")}`
      : "No contigs segmented.";
    updatePhase3Kpis("0", "No segments loaded", "—", "—", "—", "—", "—", "—");
    updateContigDetailPanel(null);
    return;
  }

  const trackTotalBp = allContigs.reduce((acc, c) => acc + Math.max(1, c.lengthBp), 0);
  trackEl.innerHTML = allContigs.map((c) => {
    const meta = CONTIG_CLASS_META[c.featureClass] || CONTIG_CLASS_META.CONSERVED_MATCH;
    const dimmed = classFilter !== "ALL" && c.featureClass !== classFilter;
    const selected = selectedContigId === c.id;
    const share = Math.max(1, c.lengthBp) / Math.max(1, trackTotalBp);
    const label = share >= 0.07 ? c.id : "";
    const narrowMobile = share < 0.16 ? " seg-narrow-mobile" : "";
    return `
      <button
        type="button"
        class="contig-seg ${meta.seg}${narrowMobile}${dimmed ? " dimmed" : ""}${selected ? " selected" : ""}"
        style="flex:${Math.max(1, c.lengthBp)} 0 0"
        data-contig-id="${escapeHtml(c.id)}"
        role="listitem"
        aria-label="${escapeHtml(`${c.id} ${formatChromLabel(c.chrom)}:${c.start}-${c.end} ${c.featureClass} ${c.lengthBp} bp`)}"
      >${label ? `<span class="contig-seg-label">${escapeHtml(label)}</span>` : ""}</button>
    `;
  }).join("");

  const first = allContigs[0];
  const last = allContigs[allContigs.length - 1];
  const totalBp = allContigs.reduce((acc, c) => acc + Math.max(1, c.lengthBp), 0);
  const weightedDepthSum = allContigs.reduce((acc, c) => acc + c.meanDepth * Math.max(1, c.lengthBp), 0);
  const weightedMeanDepth = weightedDepthSum / Math.max(1, totalBp);
  const distinctClasses = new Set(allContigs.map((c) => c.featureClass)).size;
  const sameChrom = formatChromLabel(first.chrom) === formatChromLabel(last.chrom);
  const midLabel = sameChrom
    ? `Mid: ${fmtNum(Math.round((first.start + last.end) / 2))} (${fmtNum(totalBp)} bp · ${fmtNum(allContigs.length)} contigs)`
    : `Multi-Chrom Span (${fmtNum(totalBp)} bp · ${fmtNum(allContigs.length)} contigs)`;
  axisEl.innerHTML = `
    <span>${escapeHtml(formatChromLabel(first.chrom))}:${fmtNum(first.start)}</span>
    <span>${escapeHtml(midLabel)}</span>
    <span>${escapeHtml(formatChromLabel(last.chrom))}:${fmtNum(last.end)}</span>
  `;

  if (!visibleContigs.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row-cell">No contigs classified as <code>${escapeHtml(classFilter)}</code> under current thresholds (${mismatchThresh}% mismatch / ${indelThresh}% indel).</td></tr>`;
  } else {
    tbody.innerHTML = visibleContigs.map((c) => {
      const meta = CONTIG_CLASS_META[c.featureClass] || CONTIG_CLASS_META.CONSERVED_MATCH;
      const selected = selectedContigId === c.id;
      return `
        <tr class="contig-row${selected ? " selected" : ""}" data-contig-id="${escapeHtml(c.id)}" tabindex="0" aria-selected="${selected ? "true" : "false"}">
          <td><code>${escapeHtml(c.id)}</code></td>
          <td><code>${escapeHtml(formatChromLabel(c.chrom))}:${fmtNum(c.start)}–${fmtNum(c.end)}</code></td>
          <td class="num">${fmtNum(c.lengthBp)} bp</td>
          <td><span class="class-badge ${meta.badge}">${escapeHtml(c.featureClass)}</span></td>
          <td><span class="seq-code">${escapeHtml(c.consensusSeq)}</span></td>
          <td class="num">${c.meanDepth.toFixed(1)}x</td>
          <td class="num">${c.matchPct.toFixed(1)}% / ${c.mismatchPct.toFixed(1)}% / ${c.indelPct.toFixed(1)}%</td>
          <td class="num">${c.gcPct.toFixed(1)}%</td>
        </tr>
      `;
    }).join("");
  }

  // Bind hover tooltip + click/keyboard selection on track segments & table rows
  const wrap = document.getElementById("contig-track-wrap");
  const showSegTip = (segBtn) => {
    const c = allContigs.find((x) => x.id === segBtn.dataset.contigId);
    if (!c || !tipEl || !wrap) return;
    const seqPreview = c.consensusSeq.length > 24 ? `${c.consensusSeq.slice(0, 24)}…` : c.consensusSeq;
    tipEl.innerHTML = `
      <strong>${escapeHtml(c.id)} · ${escapeHtml(c.featureClass)}</strong>
      ${escapeHtml(formatChromLabel(c.chrom))}:${fmtNum(c.start)}–${fmtNum(c.end)} (${fmtNum(c.lengthBp)} bp)<br />
      Depth: ${c.meanDepth.toFixed(1)}x · GC: ${c.gcPct.toFixed(1)}%<br />
      Match ${c.matchPct.toFixed(1)}% · Mis ${c.mismatchPct.toFixed(1)}% · Indel ${c.indelPct.toFixed(1)}%<br />
      Seq: ${escapeHtml(seqPreview)}
    `;
    tipEl.hidden = false;
    const wRect = wrap.getBoundingClientRect();
    const sRect = segBtn.getBoundingClientRect();
    const center = sRect.left - wRect.left + sRect.width / 2;
    const left = Math.max(6, Math.min(wRect.width - tipEl.offsetWidth - 6, center - tipEl.offsetWidth / 2));
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${sRect.height + 10}px`;
  };

  trackEl.querySelectorAll(".contig-seg").forEach((segBtn) => {
    segBtn.addEventListener("mouseenter", () => showSegTip(segBtn));
    segBtn.addEventListener("focus", () => showSegTip(segBtn));
    segBtn.addEventListener("mouseleave", () => { if (tipEl) tipEl.hidden = true; });
    segBtn.addEventListener("blur", () => { if (tipEl) tipEl.hidden = true; });
    segBtn.addEventListener("click", () => {
      selectContigById(segBtn.dataset.contigId);
      showSegTip(segBtn);
    });
  });

  tbody.querySelectorAll("tr.contig-row").forEach((row) => {
    row.addEventListener("click", () => selectContigById(row.dataset.contigId));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectContigById(row.dataset.contigId);
      }
    });
  });

  const activeSelection = visibleContigs.find((c) => c.id === selectedContigId) || visibleContigs[0] || allContigs[0];
  if (activeSelection) {
    selectedContigId = activeSelection.id;
    trackEl.querySelectorAll(".contig-seg").forEach((el) => el.classList.toggle("selected", el.dataset.contigId === selectedContigId));
    tbody.querySelectorAll("tr.contig-row").forEach((el) => {
      const sel = el.dataset.contigId === selectedContigId;
      el.classList.toggle("selected", sel);
      el.setAttribute("aria-selected", sel ? "true" : "false");
    });
    updateContigDetailPanel(activeSelection);
  }

  const compression = (totalBp / Math.max(1, allContigs.length)).toFixed(1);
  updatePhase3Kpis(
    fmtNum(visibleContigs.length),
    classFilter === "ALL" ? `${distinctClasses} active feature classes` : `Filtered from ${fmtNum(allContigs.length)} total`,
    `${compression} bp`,
    `${fmtNum(totalBp)} profiled bases`,
    `${compression}x`,
    "Base-to-contig compaction",
    `${weightedMeanDepth.toFixed(1)}x`,
    importedContigClust ? importedContigClust.fileName : "Base-weighted depth"
  );

  if (importedContigClust) {
    summaryEl.innerHTML = `<strong>Imported Phase 3 Output (${escapeHtml(importedContigClust.fileName)}):</strong> Showing <strong>${fmtNum(visibleContigs.length)}</strong> of ${fmtNum(allContigs.length)} contigs (mean length <strong>${compression} bp</strong>).${importedContigClust.note ? ` ${escapeHtml(importedContigClust.note)}` : ""}`;
  } else {
    summaryEl.innerHTML = `<strong>ContigClust Single-Pass Summary:</strong> Segmented <strong>${fmtNum(totalBp)} profiled bases</strong> into <strong>${fmtNum(allContigs.length)}</strong> contiguous feature contigs (mean <strong>${compression} bp/contig</strong>, ${compression}x interval compaction) at <code>mismatch ≥ ${mismatchThresh}%</code> and <code>indel ≥ ${indelThresh}%</code>.`;
  }
}

function normalizePhase3ContigList(list) {
  const validClasses = new Set(Object.keys(CONTIG_CLASS_META));
  const normalizeClass = (raw) => {
    const up = String(raw || "CONSERVED_MATCH").toUpperCase().trim();
    if (validClasses.has(up)) return up;
    if (up.includes("MIXED")) return "MIXED_FEATURE";
    if (up.includes("GC")) return "HIGH_GC_CONSERVED";
    if (up.includes("INDEL")) return "INDEL_ENRICHED";
    if (up.includes("VAR") || up.includes("MISMATCH")) return "VARIANT_MISMATCH_RICH";
    if (up.includes("LOW") || up.includes("COMPLEX")) return "LOW_QUALITY_COMPLEX";
    return "CONSERVED_MATCH";
  };

  return list.slice(0, 200).map((item, idx) => {
    const chrom = item.chrom || item.chromosome || "chr1";
    const start = toFiniteNumber(item.start ?? item.start_pos, idx + 1);
    const end = toFiniteNumber(item.end ?? item.end_pos, start);
    const matchPct = toFiniteNumber(
      item.mean_match_pct ?? item.match_pct ?? (item.match_rate != null ? item.match_rate * 100 : null),
      95
    );
    const mismatchPct = toFiniteNumber(
      item.mean_mismatch_pct ?? item.mismatch_pct ?? (item.mismatch_rate != null ? item.mismatch_rate * 100 : null),
      3
    );
    const indelPct = toFiniteNumber(
      item.mean_indel_pct ?? item.indel_pct ?? (item.indel_rate != null ? item.indel_rate * 100 : null),
      1
    );
    return {
      id: item.contig_id || item.id || `CC-${String(idx + 1).padStart(2, "0")}`,
      chrom,
      start,
      end,
      lengthBp: toFiniteNumber(item.length_bp ?? item.length, Math.max(1, end - start + 1)),
      featureClass: normalizeClass(item.class_label || item.feature_class || item.contig_class || item.class || item.label),
      consensusSeq: String(item.consensus_seq || item.consensus || item.sequence || "—"),
      meanDepth: toFiniteNumber(item.mean_cov ?? item.mean_depth ?? item.avg_depth ?? item.depth, 0),
      matchPct,
      mismatchPct,
      indelPct,
      gcPct: toFiniteNumber(item.mean_gc_pct ?? item.gc_pct, 50)
    };
  });
}

function tryImportPhase3Json(obj, fileName) {
  const lname = String(fileName || "").toLowerCase();
  const phaseStr = String(obj.pipeline_phase || obj.phase || obj.algorithm || obj.module || "").toLowerCase();
  let rawList = obj.contigs || obj.segments || (obj.contigclust && (obj.contigclust.contigs || obj.contigclust.segments));

  // Support real contigclust_index.json ({ chromosomes: { chr1: { leaf_blocks: [{ entries: [...] }] } } })
  if (!Array.isArray(rawList) && obj.chromosomes && typeof obj.chromosomes === "object") {
    const extracted = [];
    for (const chromEntry of Object.values(obj.chromosomes)) {
      if (chromEntry && Array.isArray(chromEntry.leaf_blocks)) {
        for (const blk of chromEntry.leaf_blocks) {
          if (blk && Array.isArray(blk.entries)) {
            for (const entry of blk.entries) extracted.push(entry);
          }
        }
      }
    }
    if (extracted.length) rawList = extracted;
  }

  // Support real p3_contigclust_summary.json ({ longest_contig: {...}, class_counts: {...} })
  if (!Array.isArray(rawList) && obj.longest_contig && typeof obj.longest_contig === "object") {
    rawList = [obj.longest_contig];
  }

  const summaryObj = obj.summary || obj.contigclust || {};
  const classDist = obj.class_counts || obj.class_distribution || summaryObj.class_counts || summaryObj.class_distribution;
  const looksPhase3 = lname.includes("contigclust") || lname.includes("p3_")
    || phaseStr.includes("contigclust") || phaseStr.includes("phase3") || phaseStr.includes("phase 3")
    || Array.isArray(rawList) || (obj.contigclust && typeof obj.contigclust === "object")
    || (classDist && typeof classDist === "object");
  if (!looksPhase3) return false;

  const list = Array.isArray(rawList) ? rawList : [];
  const normalized = normalizePhase3ContigList(list);

  const noteParts = [];
  const totalContigs = toFiniteNumber(obj.total_contigs ?? obj.contig_count ?? summaryObj.total_contigs ?? summaryObj.contig_count, normalized.length);
  if (totalContigs) noteParts.push(`Total Contigs: ${fmtNum(totalContigs)}`);
  if (obj.runtime_ms != null) {
    noteParts.push(`Runtime: ${toFiniteNumber(obj.runtime_ms, 0).toFixed(1)} ms`);
  } else {
    const elapsed = obj.elapsed_sec ?? summaryObj.elapsed_sec ?? obj.wall_clock_sec;
    if (elapsed != null) noteParts.push(`Runtime: ${toFiniteNumber(elapsed)} s`);
  }
  if (classDist && typeof classDist === "object") {
    const dist = Object.entries(classDist).map(([k, v]) => `${k}=${v}`).join(", ");
    if (dist) noteParts.push(`Classes: ${dist}`);
  }

  importedContigClust = {
    fileName,
    contigs: normalized,
    note: noteParts.join(" · ")
  };
  selectedContigId = normalized[0] ? normalized[0].id : null;

  const pill = document.getElementById("contigclust-source-pill");
  const resetBtn = document.getElementById("btn-contigclust-reset");
  if (pill) pill.textContent = `Imported (${fileName})`;
  if (resetBtn) resetBtn.hidden = false;
  renderContigClust();
  return true;
}

function tryImportPhase3Tsv(txt, fileName) {
  const lines = String(txt || "").trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return false;
  const hdr = lines[0].split("\t").map((c) => c.trim().toLowerCase());
  if (!hdr.includes("contig_id") && !hdr.includes("class_label")) return false;
  const idxOf = (name) => hdr.indexOf(name);
  const items = [];
  for (let i = 1; i < lines.length && items.length < 200; i++) {
    const cols = lines[i].split("\t");
    items.push({
      contig_id: cols[idxOf("contig_id")],
      chrom: cols[idxOf("chrom")],
      start: cols[idxOf("start")],
      end: cols[idxOf("end")],
      length_bp: cols[idxOf("length_bp")],
      class_label: cols[idxOf("class_label")],
      mean_cov: cols[idxOf("mean_cov")],
      mean_match_pct: cols[idxOf("mean_match_pct")],
      mean_mismatch_pct: cols[idxOf("mean_mismatch_pct")],
      mean_indel_pct: cols[idxOf("mean_indel_pct")],
      mean_gc_pct: cols[idxOf("mean_gc_pct")],
      consensus_seq: idxOf("consensus_seq") >= 0 ? cols[idxOf("consensus_seq")] : "—"
    });
  }
  if (!items.length) return false;
  const normalized = normalizePhase3ContigList(items);
  importedContigClust = {
    fileName,
    contigs: normalized,
    note: `Parsed ${fmtNum(normalized.length)} of ${fmtNum(lines.length - 1)} contigs from TSV`
  };
  selectedContigId = normalized[0] ? normalized[0].id : null;
  const pill = document.getElementById("contigclust-source-pill");
  const resetBtn = document.getElementById("btn-contigclust-reset");
  if (pill) pill.textContent = `Imported (${fileName})`;
  if (resetBtn) resetBtn.hidden = false;
  renderContigClust();
  return true;
}

function initLiveLab() {
  const inputText = document.getElementById("lab-input-text");
  const mapperSlider = document.getElementById("lab-mappers");
  if (!inputText || !mapperSlider) return;

  // Pre-load skewed demo dataset on first visit
  inputText.value = DEMO_SKEWED_TSV;
  runLabPartitioning();

  document.getElementById("btn-lab-demo").addEventListener("click", () => {
    inputText.value = DEMO_SKEWED_TSV;
    runLabPartitioning();
    showToast("Loaded multi-chromosome skewed demo dataset (chr1 CNV, centromere, chr20, chr22, MT)");
  });

  document.getElementById("btn-lab-demo-sam").addEventListener("click", () => {
    inputText.value = DEMO_SAMPLE_SAM;
    runLabPartitioning();
    showToast("Loaded sample SAM alignments (binned into 50-kb windows)");
  });

  document.getElementById("btn-lab-run").addEventListener("click", () => {
    runLabPartitioning();
    showToast("Recomputed Static vs. Adaptive partitioning");
  });

  mapperSlider.addEventListener("input", runLabPartitioning);

  document.getElementById("lab-file-input").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => {
      showToast(`Could not read ${file.name}`, true);
      e.target.value = "";
    };
    reader.onload = (ev) => {
      try {
        inputText.value = String(ev.target.result || "");
        runLabPartitioning();
        showToast(`Loaded ${file.name} into Partitioning Sandbox`);
      } finally {
        e.target.value = "";
      }
    };
    reader.readAsText(file);
  });

  // Phase 2 SeqClust controls
  document.getElementById("sc-min-shared").addEventListener("change", renderSeqClust);
  document.getElementById("sc-max-overlap").addEventListener("change", renderSeqClust);
  document.getElementById("sc-range-filter").addEventListener("input", renderSeqClust);
  document.querySelectorAll(".range-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.getElementById("sc-range-filter").value = chip.dataset.range;
      renderSeqClust();
    });
  });
  document.getElementById("btn-seqclust-reset").addEventListener("click", () => {
    importedSeqClust = null;
    document.getElementById("seqclust-source-pill").textContent = "Live Bitmask Engine";
    document.getElementById("btn-seqclust-reset").hidden = true;
    renderSeqClust();
    showToast("Reset Phase 2 SeqClust explorer to interactive 4-sample cohort");
  });
  renderSeqClust();

  // Phase 3 ContigClust controls
  document.getElementById("cc-mismatch").addEventListener("input", renderContigClust);
  document.getElementById("cc-indel").addEventListener("input", renderContigClust);
  document.getElementById("cc-class-filter").addEventListener("change", renderContigClust);
  document.getElementById("btn-contigclust-reset").addEventListener("click", () => {
    importedContigClust = null;
    selectedContigId = null;
    document.getElementById("contigclust-source-pill").textContent = "Live Segmenter";
    document.getElementById("btn-contigclust-reset").hidden = true;
    renderContigClust();
    showToast("Reset Phase 3 ContigClust explorer to interactive 120-bp locus");
  });
  renderContigClust();
}

/* ============================================================================
 * EXPLAINABLE AI (XAI) WORKBENCH: SHAP, DECISION TRACE & PHASE 3 RULES
 * ============================================================================ */

const XAI_FEATURE_LABELS = {
  log_len: "Log Chromosome Length",
  mean_depth: "Mean Read Depth",
  breadth_pct: "Coverage Breadth (%)",
  mapped_ratio: "Mapped Read Ratio"
};

const XAI_SHORT_LABELS = {
  log_len: "Log Length",
  mean_depth: "Mean Depth",
  breadth_pct: "Breadth %",
  mapped_ratio: "Mapped Ratio"
};

function getXaiFeatureLabel(featKey, shortForm = false) {
  const key = String(featKey || "").trim();
  if (!key) return "—";
  if (shortForm && XAI_SHORT_LABELS[key]) return XAI_SHORT_LABELS[key];
  if (XAI_DATA && Array.isArray(XAI_DATA.global_importance)) {
    const match = XAI_DATA.global_importance.find((g) => g && g.feature === key);
    if (match && match.label && !shortForm) return String(match.label);
  }
  if (XAI_FEATURE_LABELS[key]) return XAI_FEATURE_LABELS[key];
  return key.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
}

function fmtCompactReads(val) {
  const n = toFiniteNumber(val, 0);
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return `${Math.round(n)}`;
}

function fmtSignedReads(val) {
  const n = toFiniteNumber(val, 0);
  if (Math.abs(n) < 0.5) return "0";
  return `${n >= 0 ? "+" : "−"}${fmtCompactReads(Math.abs(n))}`;
}

function fmtSignedNum(val, digits = 3) {
  const n = toFiniteNumber(val, 0);
  if (Math.abs(n) < Math.pow(10, -(digits + 1))) return `0.${"0".repeat(digits)}`;
  return `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}`;
}

function fmtMultFactor(val) {
  const f = toFiniteNumber(val, 1);
  if (f >= 100) return `×${f.toFixed(0)}`;
  if (f >= 10) return `×${f.toFixed(1)}`;
  return `×${f.toFixed(2)}`;
}

function fmtCompactBp(val) {
  const n = toFiniteNumber(val, 0);
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} Mb`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} kb`;
  return `${fmtNum(Math.round(n))} bp`;
}

function fmtSciErr(val) {
  const v = Math.abs(toFiniteNumber(val, 0));
  if (v === 0) return "0.0e+0";
  if (v < 1e-3) return v.toExponential(1);
  return v.toFixed(4);
}

function normalizeChromKey(chrom) {
  return String(chrom || "").trim().replace(/^chr/i, "").toUpperCase();
}

function formatXaiFeatureValue(featKey, entry) {
  const feats = (entry && entry.features) || {};
  const raw = feats[featKey];
  if (raw == null || !Number.isFinite(Number(raw))) return "—";
  const v = Number(raw);
  if (featKey === "log_len") {
    const bp = entry && Number.isFinite(Number(entry.length_bp)) && Number(entry.length_bp) > 0
      ? ` (${fmtCompactBp(entry.length_bp)})`
      : "";
    const logLabel = v < 11 ? "log₁₀(bp)" : "ln(bp)";
    return `${logLabel} = ${v.toFixed(2)}${bp}`;
  }
  if (featKey === "mean_depth") {
    return v >= 100 ? `${fmtNum(Number(v.toFixed(1)))}x` : `${v.toFixed(2)}x`;
  }
  if (featKey === "breadth_pct") {
    return `${v.toFixed(1)}%`;
  }
  if (featKey === "mapped_ratio") {
    return v <= 1.01 ? `${(v * 100).toFixed(2)}%` : `${v.toFixed(2)}%`;
  }
  return `${v.toFixed(3)}`;
}

function getTierBadgeClass(tier) {
  const t = String(tier || "").toLowerCase();
  if (t.includes("heavy") || t.includes("high")) return "tier-heavy";
  if (t.includes("med") || t.includes("mod")) return "tier-medium";
  return "tier-light";
}

function formatRuleMetricVal(metric, val) {
  const m = String(metric || "").toLowerCase();
  const n = toFiniteNumber(val, 0);
  if (m.includes("pct")) return `${n.toFixed(1)}%`;
  if (m.includes("cov") || m.includes("depth")) return `${n.toFixed(1)}x`;
  if (m.includes("bin")) return `bin ${Math.round(n)}`;
  return n.toFixed(1);
}

function formatRuleSignedMargin(metric, margin) {
  const m = String(metric || "").toLowerCase();
  const n = toFiniteNumber(margin, 0);
  const sign = n >= 0 ? "+" : "−";
  const abs = Math.abs(n);
  if (m.includes("pct")) return `${sign}${abs.toFixed(1)}%`;
  if (m.includes("cov") || m.includes("depth")) return `${sign}${abs.toFixed(1)}x`;
  if (m.includes("bin")) return `${sign}${abs.toFixed(1)} bin`;
  return `${sign}${abs.toFixed(1)}`;
}

function computeSpearmanCorr(xs, ys) {
  const pairs = [];
  for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
    const x = Number(xs[i]);
    const y = Number(ys[i]);
    if (Number.isFinite(x) && Number.isFinite(y)) pairs.push([x, y]);
  }
  const n = pairs.length;
  if (n < 3) return null;
  const rankify = (arr) => {
    const sorted = arr.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
    const ranks = new Array(arr.length);
    let i = 0;
    while (i < sorted.length) {
      let j = i;
      while (j + 1 < sorted.length && sorted[j + 1].v === sorted[i].v) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) ranks[sorted[k].idx] = avg;
      i = j + 1;
    }
    return ranks;
  };
  const rx = rankify(pairs.map((p) => p[0]));
  const ry = rankify(pairs.map((p) => p[1]));
  const meanX = rx.reduce((a, b) => a + b, 0) / n;
  const meanY = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = rx[i] - meanX;
    const dy = ry[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  if (denX <= 0 || denY <= 0) return 0;
  return num / Math.sqrt(denX * denY);
}

function syncXaiDefaultSelections() {
  const local = (XAI_DATA && Array.isArray(XAI_DATA.local_explanations)) ? XAI_DATA.local_explanations : [];
  const p3 = (XAI_DATA && Array.isArray(XAI_DATA.phase3_explanations)) ? XAI_DATA.phase3_explanations : [];
  if (local.length) {
    const keep = selectedXaiChrom && local.some((e) => e.chrom === selectedXaiChrom);
    if (!keep) {
      const pref = local.find((e) => normalizeChromKey(e.chrom) === "2") || local[0];
      selectedXaiChrom = pref.chrom;
    }
  } else {
    selectedXaiChrom = null;
  }
  if (p3.length) {
    const keepP3 = selectedXaiP3Id && p3.some((c) => c.contig_id === selectedXaiP3Id);
    if (!keepP3) selectedXaiP3Id = p3[0].contig_id;
  } else {
    selectedXaiP3Id = null;
  }
}

function renderXaiEmptyState(message) {
  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  set("xai-kpi-additivity", "—");
  set("xai-kpi-additivity-sub", "Awaiting XAI audit");
  set("xai-kpi-driver", "—");
  set("xai-kpi-driver-sub", "Import JSON or TSV");
  set("xai-kpi-r2", "—");
  set("xai-kpi-r2-sub", "LOO CV R²");
  set("xai-kpi-scope", "—");
  set("xai-kpi-scope-sub", "No audit loaded");
  const pill = document.getElementById("xai-source-pill");
  if (pill) pill.textContent = "Awaiting XAI File";
  const msgHtml = `<div class="xai-empty-state">${escapeHtml(message)}</div>`;
  const gb = document.getElementById("xai-global-bars");
  const wf = document.getElementById("xai-waterfall-chart");
  const st = document.getElementById("xai-decision-stepper");
  const tb = document.getElementById("xai-audit-tbody");
  const p3r = document.getElementById("xai-p3-rules");
  const p3cf = document.getElementById("xai-p3-counterfactual");
  if (gb) gb.innerHTML = msgHtml;
  if (wf) wf.innerHTML = msgHtml;
  if (st) st.innerHTML = "";
  if (tb) tb.innerHTML = `<tr><td colspan="8" class="empty-row-cell">${escapeHtml(message)}</td></tr>`;
  if (p3r) p3r.innerHTML = msgHtml;
  if (p3cf) p3cf.innerHTML = "";
  set("xai-local-rationale", "—");
  set("xai-p3-rationale", "—");
}

function renderXaiKpis() {
  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  const ms = (XAI_DATA && XAI_DATA.model_summary) || {};
  const audit = (XAI_DATA && XAI_DATA.efficiency_audit) || {};
  const globals = (XAI_DATA && Array.isArray(XAI_DATA.global_importance)) ? XAI_DATA.global_importance : [];
  const locals = (XAI_DATA && Array.isArray(XAI_DATA.local_explanations)) ? XAI_DATA.local_explanations : [];
  const p3 = (XAI_DATA && Array.isArray(XAI_DATA.phase3_explanations)) ? XAI_DATA.phase3_explanations : [];

  // KPI 1: Shapley Additivity Proof
  const passed = audit.all_axioms_passed !== false;
  const addEl = document.getElementById("xai-kpi-additivity");
  if (addEl) {
    addEl.textContent = passed ? "100.0%" : "Audit Check";
    addEl.classList.toggle("positive", passed);
  }
  const errStr = audit.tree_shap_max_abs_err_log != null
    ? `Max err ${fmtSciErr(audit.tree_shap_max_abs_err_log)} · Exact TreeSHAP`
    : "Exact Shapley efficiency verified";
  set("xai-kpi-additivity-sub", errStr);

  // KPI 2: Top Workload Driver
  const topDriver = globals.slice().sort(
    (a, b) => toFiniteNumber(b.mean_abs_shap_log, 0) - toFiniteNumber(a.mean_abs_shap_log, 0)
  )[0];
  if (topDriver) {
    set("xai-kpi-driver", topDriver.label || getXaiFeatureLabel(topDriver.feature));
    const share = toFiniteNumber(topDriver.shap_log_share_pct, 0).toFixed(1);
    const rhoPart = topDriver.spearman_corr != null && Number.isFinite(Number(topDriver.spearman_corr))
      ? ` · ρ = ${fmtSignedNum(topDriver.spearman_corr, 2)}`
      : "";
    set("xai-kpi-driver-sub", `${share}% Mean |SHAP|${rhoPart}`);
  } else {
    set("xai-kpi-driver", "—");
    set("xai-kpi-driver-sub", "No global attributions");
  }

  // KPI 3: OOF Model Fidelity
  const r2Cv = ms.r2_cv != null && Number.isFinite(Number(ms.r2_cv)) ? Number(ms.r2_cv) : null;
  const r2Train = ms.r2_train != null && Number.isFinite(Number(ms.r2_train)) ? Number(ms.r2_train) : null;
  const baseR2 = ms.baseline_linear_cv_r2 != null && Number.isFinite(Number(ms.baseline_linear_cv_r2))
    ? Number(ms.baseline_linear_cv_r2)
    : null;
  if (r2Cv !== null) {
    set("xai-kpi-r2", `R² ${r2Cv.toFixed(3)}`);
    const subParts = [];
    if (baseR2 !== null) {
      const baseFmt = Math.abs(baseR2) >= 10 ? baseR2.toFixed(1) : baseR2.toFixed(3);
      subParts.push(`vs Linear ${baseFmt}`);
    }
    if (ms.mae_cv_reads != null && Number.isFinite(Number(ms.mae_cv_reads))) {
      subParts.push(`MAE ${fmtCompactReads(ms.mae_cv_reads)}`);
    } else {
      subParts.push(ms.cv_strategy || "LOO CV");
    }
    set("xai-kpi-r2-sub", subParts.join(" · "));
  } else if (r2Train !== null) {
    set("xai-kpi-r2", `R² ${r2Train.toFixed(3)}`);
    set("xai-kpi-r2-sub", "In-sample fit (TSV import)");
  } else {
    set("xai-kpi-r2", "—");
    set("xai-kpi-r2-sub", "CV metrics in xai_report.json");
  }

  // KPI 4: Explainability Scope
  set("xai-kpi-scope", p3.length > 0 ? "Ph 1.2–1.4 + Ph 3" : "Ph 1.2–1.4");
  set("xai-kpi-scope-sub", `${fmtNum(locals.length)} chroms · ${fmtNum(p3.length)} contigs audited`);
}

function renderXaiGlobal() {
  const barsWrap = document.getElementById("xai-global-bars");
  const metaWrap = document.getElementById("xai-model-meta");
  if (!barsWrap) return;

  document.querySelectorAll("#xai-metric-tabs .xai-seg-btn").forEach((btn) => {
    const active = btn.dataset.xaiMetric === xaiGlobalMetric;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  const globals = (XAI_DATA && Array.isArray(XAI_DATA.global_importance)) ? XAI_DATA.global_importance : [];
  if (!globals.length) {
    barsWrap.innerHTML = `<div class="xai-empty-state">No global feature attribution rows present.</div>`;
    if (metaWrap) metaWrap.innerHTML = "";
    return;
  }

  const metricKeyMap = {
    shap_log: "mean_abs_shap_log",
    shap_reads: "mean_abs_shap_reads",
    perm: "perm_importance_r2_drop",
    mdi: "mdi_importance"
  };
  const primaryKey = metricKeyMap[xaiGlobalMetric] || "mean_abs_shap_log";
  const hasMetric = globals.some((g) => g && g[primaryKey] != null && Number.isFinite(Number(g[primaryKey])));

  if (!hasMetric) {
    barsWrap.innerHTML = `<div class="xai-empty-state">This secondary importance metric is not embedded in the imported TSV file. Switch to <strong>TreeSHAP (Log)</strong> or import a full <code>xai_report.json</code>.</div>`;
  } else {
    const rows = globals.map((g) => {
      const val = toFiniteNumber(g[primaryKey], 0);
      let valText = "";
      let shareText = "";
      let barCls = "fill-accent";
      if (xaiGlobalMetric === "shap_log") {
        valText = `${val.toFixed(3)} log`;
        shareText = `${toFiniteNumber(g.shap_log_share_pct, 0).toFixed(1)}%`;
        barCls = "fill-accent";
      } else if (xaiGlobalMetric === "shap_reads") {
        valText = `${fmtCompactReads(val)} reads`;
        shareText = `${toFiniteNumber(g.shap_reads_share_pct, 0).toFixed(1)}%`;
        barCls = "fill-accent";
      } else if (xaiGlobalMetric === "perm") {
        const stdPart = g.perm_importance_std != null && Number.isFinite(Number(g.perm_importance_std))
          ? ` ± ${toFiniteNumber(g.perm_importance_std, 0).toFixed(3)}`
          : "";
        valText = `ΔR² ${val.toFixed(3)}${stdPart}`;
        shareText = "";
        barCls = "fill-positive";
      } else {
        valText = val.toFixed(3);
        shareText = `${toFiniteNumber(g.mdi_share_pct, 0).toFixed(1)}%`;
        barCls = "fill-amber";
      }
      return { g, val, valText, shareText, barCls };
    }).sort((a, b) => b.val - a.val);

    const maxV = Math.max(1e-9, ...rows.map((r) => Math.max(0, r.val)));

    barsWrap.innerHTML = rows.map(({ g, val, valText, shareText, barCls }) => {
      const widthPct = Math.min(100, Math.max(0, (Math.max(0, val) / maxV) * 100));
      const dirRaw = String(g.direction || "mixed").toLowerCase();
      const dirCls = dirRaw.startsWith("pos") ? "dir-pos" : dirRaw.startsWith("neg") ? "dir-neg" : "dir-mix";
      const dirLabel = dirRaw.startsWith("pos") ? "+ Positive" : dirRaw.startsWith("neg") ? "− Negative" : "~ Mixed";
      const rhoHtml = g.spearman_corr != null && Number.isFinite(Number(g.spearman_corr))
        ? `<span class="xai-rho-tag">ρ = ${escapeHtml(fmtSignedNum(g.spearman_corr, 2))}</span>`
        : "";
      const shareHtml = shareText ? `<strong>${escapeHtml(shareText)}</strong>` : "";
      return `
        <div class="xai-feat-row">
          <div class="xai-feat-head">
            <div class="xai-feat-title">
              <span>${escapeHtml(g.label || getXaiFeatureLabel(g.feature))}</span>
              <code>${escapeHtml(g.feature)}</code>
              <span class="xai-dir-pill ${dirCls}">${dirLabel}</span>
              ${rhoHtml}
            </div>
            <div class="xai-feat-stats">
              <span>${escapeHtml(valText)}</span>
              ${shareHtml}
            </div>
          </div>
          <div class="bar-track">
            <div class="bar-fill ${barCls}" data-target-w="${widthPct.toFixed(1)}" style="width:0%"></div>
          </div>
        </div>
      `;
    }).join("");
    animateBarsIn(barsWrap);
  }

  if (metaWrap) {
    const ms = (XAI_DATA && XAI_DATA.model_summary) || {};
    const chips = [];
    if (ms.model) {
      chips.push(`Model: <strong>${escapeHtml(ms.model)}${ms.n_estimators ? ` (${fmtNum(ms.n_estimators)} trees)` : ""}</strong>`);
    }
    if (ms.target_transform) chips.push(`Target: <strong>${escapeHtml(ms.target_transform)}(reads)</strong>`);
    if (ms.cv_strategy) chips.push(`CV: <strong>${escapeHtml(ms.cv_strategy)}</strong>`);
    if (ms.n_samples != null) chips.push(`Samples: <strong>${fmtNum(ms.n_samples)} chroms</strong>`);
    if (ms.base_value_reads != null && Number.isFinite(Number(ms.base_value_reads))) {
      chips.push(`Base E[f(X)]: <strong>${escapeHtml(fmtCompactReads(ms.base_value_reads))} reads</strong>`);
    }
    metaWrap.innerHTML = chips.map((c) => `<span class="xai-meta-chip">${c}</span>`).join("");
  }
}

function resolveQuickXaiChroms(locals) {
  const preferred = ["2", "1", "20", "MT", "Y"];
  const picked = [];
  const used = new Set();
  for (const target of preferred) {
    const found = locals.find((e) => normalizeChromKey(e.chrom) === target);
    if (found && !used.has(found.chrom)) {
      picked.push(found.chrom);
      used.add(found.chrom);
    }
  }
  for (const entry of locals) {
    if (picked.length >= 5) break;
    if (!used.has(entry.chrom)) {
      picked.push(entry.chrom);
      used.add(entry.chrom);
    }
  }
  return picked;
}

function getSelectedXaiEntry() {
  const locals = (XAI_DATA && Array.isArray(XAI_DATA.local_explanations)) ? XAI_DATA.local_explanations : [];
  if (!locals.length) return null;
  return locals.find((e) => e.chrom === selectedXaiChrom) || locals[0];
}

function renderXaiWaterfall() {
  const selectEl = document.getElementById("xai-chrom-select");
  const chipsEl = document.getElementById("xai-quick-chips");
  const chartEl = document.getElementById("xai-waterfall-chart");
  const tierPill = document.getElementById("xai-local-tier-pill");
  const rationaleEl = document.getElementById("xai-local-rationale");
  if (!chartEl) return;

  document.querySelectorAll("#xai-space-tabs .xai-seg-btn").forEach((btn) => {
    const active = btn.dataset.xaiSpace === xaiSpaceMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const locals = (XAI_DATA && Array.isArray(XAI_DATA.local_explanations)) ? XAI_DATA.local_explanations : [];
  if (!locals.length) {
    if (selectEl) selectEl.textContent = "";
    if (chipsEl) chipsEl.textContent = "";
    chartEl.innerHTML = `<div class="xai-empty-state">No per-chromosome local explanations available.</div>`;
    if (tierPill) tierPill.textContent = "—";
    if (rationaleEl) rationaleEl.textContent = "—";
    return;
  }

  const entry = getSelectedXaiEntry();
  selectedXaiChrom = entry.chrom;

  // Populate chromosome dropdown safely
  if (selectEl) {
    selectEl.textContent = "";
    locals.forEach((e) => {
      const opt = document.createElement("option");
      opt.value = e.chrom;
      const tierTag = e.group ? ` · ${e.group}` : "";
      opt.textContent = `${formatChromLabel(e.chrom)} (${fmtCompactReads(e.mapped_reads)} reads${tierTag})`;
      if (e.chrom === selectedXaiChrom) opt.selected = true;
      selectEl.appendChild(opt);
    });
  }

  // Quick highlight chips bound dynamically to loaded chroms
  if (chipsEl) {
    const quickChroms = resolveQuickXaiChroms(locals);
    chipsEl.innerHTML = `<span class="meta-label">Quick Inspect:</span>` + quickChroms.map((ch) => {
      const isAct = ch === selectedXaiChrom;
      return `<button type="button" class="range-chip xai-chrom-chip${isAct ? " active" : ""}" data-chrom="${escapeHtml(ch)}">${escapeHtml(formatChromLabel(ch))}</button>`;
    }).join("");
    chipsEl.querySelectorAll(".xai-chrom-chip").forEach((btn) => {
      btn.addEventListener("click", () => selectXaiChrom(btn.dataset.chrom));
    });
  }

  if (tierPill) {
    tierPill.textContent = `${formatChromLabel(entry.chrom)} · ${entry.group || "Audited"}`;
  }

  const ms = (XAI_DATA && XAI_DATA.model_summary) || {};
  const isLog = xaiSpaceMode === "log";
  const shapObj = isLog ? (entry.shap_log || {}) : (entry.shap_reads || {});
  const multObj = entry.multiplicative_factors || {};
  const featureKeys = Object.keys(shapObj);

  if (!featureKeys.length) {
    chartEl.innerHTML = `<div class="xai-empty-state">Selected attribution space (${escapeHtml(isLog ? "log" : "reads")}) is not present in this file.</div>`;
    if (rationaleEl) rationaleEl.textContent = entry.rationale || "—";
    return;
  }

  const rows = featureKeys.map((k) => {
    const phi = toFiniteNumber(shapObj[k], 0);
    const mult = multObj[k] != null && Number.isFinite(Number(multObj[k]))
      ? Number(multObj[k])
      : Math.exp(toFiniteNumber((entry.shap_log || {})[k], 0));
    return { key: k, phi, mult };
  }).sort((a, b) => Math.abs(b.phi) - Math.abs(a.phi));

  const sumPhi = rows.reduce((acc, r) => acc + r.phi, 0);
  const sumAbsPhi = Math.max(1e-9, rows.reduce((acc, r) => acc + Math.abs(r.phi), 0));
  const maxAbs = Math.max(1e-9, ...rows.map((r) => Math.abs(r.phi)));

  const baseVal = isLog
    ? toFiniteNumber(entry.base_value_log, toFiniteNumber(ms.base_value_log, 0))
    : toFiniteNumber(entry.base_value_reads, toFiniteNumber(ms.base_value_reads, 0));
  const predVal = isLog
    ? toFiniteNumber(entry.pred_log, baseVal + sumPhi)
    : (entry.model_fit_reads != null ? toFiniteNumber(entry.model_fit_reads, baseVal + sumPhi) : toFiniteNumber(entry.pred_cost_reads, baseVal + sumPhi));
  const rowErr = Math.abs((baseVal + sumPhi) - predVal);

  const baseDisplay = isLog
    ? `${baseVal.toFixed(3)} log (${fmtCompactReads(entry.base_value_reads ?? ms.base_value_reads ?? Math.expm1(baseVal))} reads)`
    : `${fmtCompactReads(baseVal)} reads`;

  const predReadsShown = entry.pred_cost_reads != null ? fmtCompactReads(entry.pred_cost_reads) : fmtCompactReads(Math.expm1(predVal));
  const actualReadsShown = entry.mapped_reads != null ? fmtCompactReads(entry.mapped_reads) : "—";
  const predDisplay = isLog
    ? `${predVal.toFixed(3)} log · Pred ${predReadsShown} · Actual ${actualReadsShown}`
    : `${fmtCompactReads(predVal)} fit · CV Pred ${predReadsShown} · Actual ${actualReadsShown}`;

  const featureRowsHtml = rows.map((r) => {
    const isPos = r.phi > 1e-12;
    const isNeg = r.phi < -1e-12;
    const halfWidthPct = Math.min(49, (Math.abs(r.phi) / maxAbs) * 48);
    const barHtml = isPos
      ? `<div class="wf-bar-pos" style="width:${halfWidthPct.toFixed(1)}%"></div>`
      : isNeg
        ? `<div class="wf-bar-neg" style="width:${halfWidthPct.toFixed(1)}%"></div>`
        : "";
    const phiCls = isPos ? "pos" : isNeg ? "neg" : "zero";
    const phiText = isLog ? fmtSignedNum(r.phi, 3) : `${fmtSignedReads(r.phi)}`;
    const badgeCls = isPos ? "pos" : isNeg ? "neg" : "neu";
    const badgeText = isLog
      ? fmtMultFactor(r.mult)
      : `${((Math.abs(r.phi) / sumAbsPhi) * 100).toFixed(0)}% share`;

    return `
      <div class="wf-row">
        <div class="wf-label-col">
          <span class="wf-feat-name">${escapeHtml(getXaiFeatureLabel(r.key))}</span>
          <span class="wf-feat-val">${escapeHtml(formatXaiFeatureValue(r.key, entry))}</span>
        </div>
        <div class="wf-diverging-track" aria-hidden="true">
          <div class="wf-axis"></div>
          ${barHtml}
        </div>
        <div class="wf-val-col">
          <span class="wf-phi ${phiCls}">${escapeHtml(phiText)}</span>
          <span class="xai-mult-badge ${badgeCls}">${escapeHtml(badgeText)}</span>
        </div>
      </div>
    `;
  }).join("");

  const unc = entry.uncertainty;
  let uncHtml = "";
  if (unc && (unc.p10_reads != null || unc.p90_reads != null)) {
    const p10 = fmtCompactReads(unc.p10_reads);
    const p90 = fmtCompactReads(unc.p90_reads);
    const med = unc.median_reads != null ? ` · median <strong>${escapeHtml(fmtCompactReads(unc.median_reads))}</strong>` : "";
    const std = unc.std_reads != null ? ` · σ = <strong>${escapeHtml(fmtCompactReads(unc.std_reads))}</strong>` : "";
    uncHtml = `
      <div class="wf-uncertainty">
        <span>Ensemble Uncertainty [p10 – p90]: <strong>${escapeHtml(p10)} – ${escapeHtml(p90)} reads</strong>${med}${std}</span>
        <span class="wf-axiom-ok">Additivity err ${escapeHtml(fmtSciErr(rowErr))}</span>
      </div>
    `;
  } else {
    uncHtml = `
      <div class="wf-uncertainty">
        <span>Exact Shapley Check: <code>E[f(X)] + Σφᵢ = f(x)</code></span>
        <span class="wf-axiom-ok">Err ${escapeHtml(fmtSciErr(rowErr))}</span>
      </div>
    `;
  }

  chartEl.innerHTML = `
    <div class="wf-anchor-row wf-base">
      <span class="wf-anchor-label">Baseline <code>E[f(X)]</code></span>
      <span class="wf-anchor-val">${escapeHtml(baseDisplay)}</span>
    </div>
    ${featureRowsHtml}
    <div class="wf-anchor-row wf-pred">
      <span class="wf-anchor-label">Prediction <code>f(x) = E[f(X)] + Σφᵢ</code></span>
      <span class="wf-anchor-val">${escapeHtml(predDisplay)}</span>
    </div>
    ${uncHtml}
  `;

  if (rationaleEl) {
    const fallbackRat = `${formatChromLabel(entry.chrom)} (${entry.group || "Audited"}): primary upward push from ${getXaiFeatureLabel(rows[0].key)} (${isLog ? fmtMultFactor(rows[0].mult) : fmtSignedReads(rows[0].phi)}).`;
    rationaleEl.innerHTML = `<strong>${escapeHtml(formatChromLabel(entry.chrom))} Attribution Rationale:</strong> ${escapeHtml(entry.rationale || fallbackRat)}`;
  }
}

function getExtremeDriver(entry, positive) {
  const explicit = positive ? entry.top_positive_driver : entry.top_negative_driver;
  const shapLog = entry.shap_log || {};
  const mults = entry.multiplicative_factors || {};
  let key = explicit;
  if (!key || !(key in shapLog)) {
    let bestKey = null;
    let bestVal = positive ? 0 : 0;
    for (const [k, rawV] of Object.entries(shapLog)) {
      const v = toFiniteNumber(rawV, 0);
      if (positive ? (v > bestVal) : (v < bestVal)) {
        bestVal = v;
        bestKey = k;
      }
    }
    key = bestKey;
  }
  if (!key) return null;
  const phi = toFiniteNumber(shapLog[key], 0);
  if (positive && phi <= 0 && !explicit) return null;
  if (!positive && phi >= 0 && !explicit) return null;
  const mult = mults[key] != null && Number.isFinite(Number(mults[key]))
    ? Number(mults[key])
    : Math.exp(phi);
  return { key, phi, mult };
}

function renderXaiDecisionTrace() {
  const pill = document.getElementById("xai-trace-chrom-pill");
  const stepperEl = document.getElementById("xai-decision-stepper");
  const tbody = document.getElementById("xai-audit-tbody");
  if (!stepperEl || !tbody) return;

  const locals = (XAI_DATA && Array.isArray(XAI_DATA.local_explanations)) ? XAI_DATA.local_explanations : [];
  if (!locals.length) {
    if (pill) pill.textContent = "Selected: —";
    stepperEl.innerHTML = "";
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row-cell">No chromosome SHAP audit records loaded.</td></tr>`;
    return;
  }

  const entry = getSelectedXaiEntry();
  const dt = (entry && entry.decision_trace) || {};
  if (pill) pill.textContent = `Selected: ${formatChromLabel(entry.chrom)}`;

  const tier = dt.stage_1_2_tier || entry.group || "Audited";
  const rankStr = dt.stage_1_2_rank != null ? `Rank #${fmtNum(dt.stage_1_2_rank)} of ${fmtNum(locals.length)}` : `${fmtNum(locals.length)} chroms`;
  const beforeStr = dt.stage_1_3_bucket_load_before != null ? fmtCompactReads(dt.stage_1_3_bucket_load_before) : "—";
  const afterStr = dt.stage_1_3_bucket_load_after != null ? fmtCompactReads(dt.stage_1_3_bucket_load_after) : "—";
  const marginStr = dt.stage_1_3_margin_vs_next_bucket != null ? fmtCompactReads(dt.stage_1_3_margin_vs_next_bucket) : "—";
  const speedStr = dt.stage_1_4_speed_score != null ? toFiniteNumber(dt.stage_1_4_speed_score, 0).toFixed(2) : "—";
  const estTimeStr = dt.stage_1_4_est_time != null ? `${fmtNum(Math.round(toFiniteNumber(dt.stage_1_4_est_time, 0)))} u` : "—";

  stepperEl.innerHTML = `
    <article class="xai-step-card">
      <div class="xai-step-top">
        <span class="xai-step-badge">Stage 1.2</span>
        <span class="xai-step-title">Tier &amp; Cost Rank</span>
      </div>
      <div class="xai-step-val">
        <span class="xai-tier-badge ${getTierBadgeClass(tier)}">${escapeHtml(tier)}</span>
        <span style="margin-left:6px">${escapeHtml(rankStr)}</span>
      </div>
      <div class="xai-step-meta">
        Predicted cost <strong>${escapeHtml(fmtCompactReads(entry.pred_cost_reads))}</strong> vs. actual <strong>${escapeHtml(fmtCompactReads(entry.mapped_reads))}</strong> reads
      </div>
    </article>

    <article class="xai-step-card">
      <div class="xai-step-top">
        <span class="xai-step-badge">Stage 1.3</span>
        <span class="xai-step-title">LPT Mapper Packing</span>
      </div>
      <div class="xai-step-val"><code>${escapeHtml(dt.stage_1_3_mapper || "Unassigned")}</code></div>
      <div class="xai-step-meta">
        Bucket load: <strong>${escapeHtml(beforeStr)} → ${escapeHtml(afterStr)}</strong><br />
        Margin vs. next bucket: <strong>${escapeHtml(marginStr)}</strong>
      </div>
    </article>

    <article class="xai-step-card">
      <div class="xai-step-top">
        <span class="xai-step-badge">Stage 1.4</span>
        <span class="xai-step-title">HLPT Node Schedule</span>
      </div>
      <div class="xai-step-val"><code>${escapeHtml(dt.stage_1_4_node || "Unassigned")}</code></div>
      <div class="xai-step-meta">
        Node speed score: <strong>${escapeHtml(speedStr)}</strong><br />
        Est. node time: <strong>${escapeHtml(estTimeStr)}</strong>
      </div>
    </article>

    <article class="xai-step-card">
      <div class="xai-step-top">
        <span class="xai-step-badge">Stage 1.5</span>
        <span class="xai-step-title">YARN Execution Strategy</span>
      </div>
      <div class="xai-step-val">Contiguous Slicing</div>
      <div class="xai-step-meta">${escapeHtml(dt.stage_1_5_note || "Scheduled via Stage 1.4 HLPT bucket plan with exact boundary clipping.")}</div>
    </article>
  `;

  tbody.innerHTML = locals.map((e) => {
    const isSel = e.chrom === selectedXaiChrom;
    const ed = e.decision_trace || {};
    const tierVal = ed.stage_1_2_tier || e.group || "—";
    const posDrv = getExtremeDriver(e, true);
    const negDrv = getExtremeDriver(e, false);
    const posHtml = posDrv
      ? `<span class="xai-driver-cell"><span>${escapeHtml(getXaiFeatureLabel(posDrv.key, true))}</span><span class="xai-mult-badge pos">${escapeHtml(fmtMultFactor(posDrv.mult))}</span></span>`
      : `<span class="sub-chrom">—</span>`;
    const negHtml = negDrv
      ? `<span class="xai-driver-cell"><span>${escapeHtml(getXaiFeatureLabel(negDrv.key, true))}</span><span class="xai-mult-badge neg">${escapeHtml(fmtMultFactor(negDrv.mult))}</span></span>`
      : `<span class="sub-chrom">None</span>`;
    return `
      <tr class="xai-chrom-row${isSel ? " selected" : ""}" data-chrom="${escapeHtml(e.chrom)}" tabindex="0" aria-selected="${isSel ? "true" : "false"}">
        <td><code>${escapeHtml(formatChromLabel(e.chrom))}</code></td>
        <td><span class="xai-tier-badge ${getTierBadgeClass(tierVal)}">${escapeHtml(tierVal)}</span></td>
        <td class="num">${fmtNum(Math.round(toFiniteNumber(e.mapped_reads, 0)))}</td>
        <td class="num"><strong>${fmtNum(Math.round(toFiniteNumber(e.pred_cost_reads, 0)))}</strong></td>
        <td>${posHtml}</td>
        <td>${negHtml}</td>
        <td><code>${escapeHtml(ed.stage_1_3_mapper || "—")}</code></td>
        <td><code>${escapeHtml(ed.stage_1_4_node || "—")}</code></td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll("tr.xai-chrom-row").forEach((row) => {
    row.addEventListener("click", () => selectXaiChrom(row.dataset.chrom));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectXaiChrom(row.dataset.chrom);
      }
    });
  });
}

function selectXaiChrom(chrom) {
  if (!chrom) return;
  selectedXaiChrom = chrom;
  renderXaiWaterfall();
  renderXaiDecisionTrace();
}

function renderXaiPhase3() {
  const selectEl = document.getElementById("xai-p3-select");
  const countPill = document.getElementById("xai-p3-count-pill");
  const metaEl = document.getElementById("xai-p3-meta");
  const rulesEl = document.getElementById("xai-p3-rules");
  const cfEl = document.getElementById("xai-p3-counterfactual");
  const ratEl = document.getElementById("xai-p3-rationale");
  if (!rulesEl || !cfEl) return;

  const p3List = (XAI_DATA && Array.isArray(XAI_DATA.phase3_explanations)) ? XAI_DATA.phase3_explanations : [];
  if (countPill) countPill.textContent = `${fmtNum(p3List.length)} Contigs Audited`;

  if (!p3List.length) {
    if (selectEl) selectEl.textContent = "";
    if (metaEl) metaEl.innerHTML = "";
    rulesEl.innerHTML = `<div class="xai-empty-state">No Phase 3 contig rule-margin audits present in this file. Import <code>xai_report.json</code> or click Reset to view the verified Phase 3 ContigClust rules.</div>`;
    cfEl.innerHTML = "";
    if (ratEl) ratEl.textContent = "—";
    return;
  }

  const contig = p3List.find((c) => c.contig_id === selectedXaiP3Id) || p3List[0];
  selectedXaiP3Id = contig.contig_id;

  if (selectEl) {
    selectEl.textContent = "";
    p3List.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.contig_id;
      opt.textContent = `${c.contig_id} · ${formatChromLabel(c.chrom)}:${fmtNum(c.start)}–${fmtNum(c.end)} (${c.class_label})`;
      if (c.contig_id === selectedXaiP3Id) opt.selected = true;
      selectEl.appendChild(opt);
    });
  }

  const clsMeta = CONTIG_CLASS_META[contig.class_label] || CONTIG_CLASS_META.MIXED_FEATURE;
  const m = contig.metrics || {};

  if (metaEl) {
    const metricChips = [];
    const matchPctVal = m.match_pct ?? m.mean_match_pct;
    const misPctVal = m.mismatch_pct ?? m.mean_mismatch_pct;
    const indelPctVal = m.indel_pct ?? m.mean_indel_pct;
    const gcPctVal = m.gc_pct ?? m.mean_gc_pct;
    if (m.mean_cov != null) metricChips.push(`Cov <strong>${toFiniteNumber(m.mean_cov, 0).toFixed(1)}x</strong>`);
    if (matchPctVal != null) metricChips.push(`Match <strong>${toFiniteNumber(matchPctVal, 0).toFixed(1)}%</strong>`);
    if (misPctVal != null) metricChips.push(`Mis <strong>${toFiniteNumber(misPctVal, 0).toFixed(1)}%</strong>`);
    if (indelPctVal != null) metricChips.push(`Indel <strong>${toFiniteNumber(indelPctVal, 0).toFixed(1)}%</strong>`);
    if (gcPctVal != null) metricChips.push(`GC <strong>${toFiniteNumber(gcPctVal, 0).toFixed(1)}%</strong>`);
    if (m.dominant_qual_bin != null) metricChips.push(`Qual <strong>bin ${Math.round(toFiniteNumber(m.dominant_qual_bin, 0))}</strong>`);

    metaEl.innerHTML = `
      <div class="xai-p3-id-group">
        <code>${escapeHtml(contig.contig_id)}</code>
        <code>${escapeHtml(formatChromLabel(contig.chrom))}:${fmtNum(toFiniteNumber(contig.start, 0))}–${fmtNum(toFiniteNumber(contig.end, 0))}</code>
        <span class="xai-meta-chip">${fmtNum(toFiniteNumber(contig.length_bp, 0))} bp</span>
        <span class="class-badge ${clsMeta.badge}">${escapeHtml(contig.class_label)}</span>
        <span class="pill pill-neutral">Priority #${escapeHtml(contig.priority_rank != null ? contig.priority_rank : "—")}</span>
        <span class="xai-meta-chip">Rule: <strong>${escapeHtml(contig.triggered_rule || "—")}</strong></span>
      </div>
      <div class="xai-p3-metrics-strip">
        ${metricChips.map((ch) => `<span class="xai-meta-chip">${ch}</span>`).join("")}
      </div>
    `;
  }

  const rules = Array.isArray(contig.rule_margins) ? contig.rule_margins : [];
  if (!rules.length) {
    rulesEl.innerHTML = `<div class="xai-empty-state">No rule margin vector embedded for this contig.</div>`;
  } else {
    rulesEl.innerHTML = rules.map((r, idx) => {
      const rMeta = CONTIG_CLASS_META[r.rule] || CONTIG_CLASS_META.MIXED_FEATURE;
      const val = toFiniteNumber(r.value, 0);
      const thresh = toFiniteNumber(r.threshold, 0);
      const margin = toFiniteNumber(r.margin, 0);
      const isTrig = Boolean(r.triggered);
      const metricLower = String(r.metric || "").toLowerCase();
      const maxScale = metricLower.includes("pct")
        ? 100
        : Math.max(thresh * 2, val * 1.25, 4);
      const fillPct = Math.min(100, Math.max(0, (val / Math.max(1e-6, maxScale)) * 100));
      const threshPct = Math.min(99, Math.max(1, (thresh / Math.max(1e-6, maxScale)) * 100));
      const marginCls = (isTrig || margin >= 0) ? "pos" : "neg";

      return `
        <div class="xai-rule-item${isTrig ? " triggered" : ""}">
          <div class="xai-rule-top">
            <div class="xai-rule-name">
              <span>#${idx + 1}</span>
              <span class="class-badge ${rMeta.badge}">${escapeHtml(r.rule)}</span>
            </div>
            <span class="xai-rule-status ${isTrig ? "triggered" : "not-met"}">${isTrig ? "TRIGGERED" : "NOT MET"}</span>
          </div>
          <div class="xai-rule-nums">
            <span><code>${escapeHtml(r.metric)}</code> = <strong>${escapeHtml(formatRuleMetricVal(r.metric, val))}</strong> (rule ${escapeHtml(r.op || ">=")} ${escapeHtml(formatRuleMetricVal(r.metric, thresh))})</span>
            <span class="xai-margin-tag ${marginCls}">Margin ${escapeHtml(formatRuleSignedMargin(r.metric, margin))}</span>
          </div>
          <div class="xai-rule-track" aria-hidden="true">
            <div class="xai-rule-fill ${isTrig ? "fill-accent" : "fill-baseline"}" style="width:${fillPct.toFixed(1)}%"></div>
            <div class="xai-rule-thresh" style="left:${threshPct.toFixed(1)}%" title="Threshold ${escapeHtml(formatRuleMetricVal(r.metric, thresh))}"></div>
          </div>
        </div>
      `;
    }).join("");
  }

  const nf = contig.nearest_flip;
  if (nf && typeof nf === "object") {
    const tgtMeta = CONTIG_CLASS_META[nf.target_class] || CONTIG_CLASS_META.MIXED_FEATURE;
    const deltaStr = nf.delta != null && Number.isFinite(Number(nf.delta))
      ? formatRuleSignedMargin(nf.metric, nf.delta)
      : "—";
    cfEl.innerHTML = `
      <div class="xai-cf-card">
        <div class="xai-cf-head">
          <span class="class-badge ${clsMeta.badge}">${escapeHtml(contig.class_label)}</span>
          <span class="xai-cf-arrow" aria-hidden="true">→</span>
          <span class="class-badge ${tgtMeta.badge}">${escapeHtml(nf.target_class || "Alternate Class")}</span>
        </div>
        <div class="xai-cf-delta">
          <span>Smallest Flip:</span>
          <code>${escapeHtml(nf.metric || "metric")}</code>
          <span>${escapeHtml(deltaStr)}</span>
        </div>
        <p class="xai-cf-text">${escapeHtml(nf.summary || "Minimum threshold perturbation required to reclassify this contig.")}</p>
      </div>
    `;
  } else {
    cfEl.innerHTML = `<div class="xai-empty-state">No nearest class-flip counterfactual recorded for this contig.</div>`;
  }

  if (ratEl) {
    ratEl.innerHTML = `<strong>Biological &amp; Rule Rationale:</strong> ${escapeHtml(contig.rationale || contig.triggered_rule || "Deterministic rule classification verified.")}`;
  }
}

function renderXaiAll() {
  if (!XAI_DATA) return;
  renderXaiKpis();
  renderXaiGlobal();
  renderXaiWaterfall();
  renderXaiDecisionTrace();
  renderXaiPhase3();
}

function tryImportXaiJson(obj, fileName) {
  if (!obj || typeof obj !== "object") return false;
  const modStr = String(obj.module || "").toLowerCase();
  const lname = String(fileName || "").toLowerCase();
  const hasLocals = Array.isArray(obj.local_explanations) && obj.local_explanations.length > 0;
  const hasGlobals = Array.isArray(obj.global_importance) && obj.global_importance.length > 0;
  const hasP3 = Array.isArray(obj.phase3_explanations) && obj.phase3_explanations.length > 0;
  const looksXai = modStr.includes("xai")
    || (hasLocals && (hasGlobals || Boolean(obj.model_summary) || Boolean(obj.efficiency_audit)))
    || (lname.includes("xai") && (hasLocals || hasP3));
  if (!looksXai) return false;

  XAI_DATA = obj;
  isImportedXai = true;
  selectedXaiChrom = null;
  selectedXaiP3Id = null;
  syncXaiDefaultSelections();

  const pill = document.getElementById("xai-source-pill");
  const resetBtn = document.getElementById("btn-xai-reset");
  if (pill) pill.textContent = `Imported (${fileName})`;
  if (resetBtn) resetBtn.hidden = !VERIFIED_XAI_DATA;
  renderXaiAll();
  return true;
}

function tryImportXaiTsv(txt, fileName) {
  const lines = String(txt || "").trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return false;
  const rawHdr = lines[0].split("\t").map((c) => c.trim());
  const hdr = rawHdr.map((c) => c.toLowerCase());
  const chromIdx = hdr.indexOf("chrom");
  if (chromIdx < 0) return false;

  const logShapCols = [];
  const readShapCols = [];
  const multCols = new Map();

  hdr.forEach((col, idx) => {
    if (col.startsWith("shap_log_")) {
      logShapCols.push({ feat: col.slice("shap_log_".length), idx });
    } else if (col.startsWith("shap_reads_")) {
      readShapCols.push({ feat: col.slice("shap_reads_".length), idx });
    } else if (col.startsWith("shap_read_")) {
      readShapCols.push({ feat: col.slice("shap_read_".length), idx });
    } else if (col.startsWith("phi_log_")) {
      logShapCols.push({ feat: col.slice("phi_log_".length), idx });
    } else if (col.startsWith("shap_") && !/^shap_(sum|err|error|total|base|pred|check|abs_err)/.test(col)) {
      logShapCols.push({ feat: col.slice("shap_".length), idx });
    } else if (col.startsWith("phi_") && !/^phi_(sum|err|error|total|base|pred|check)/.test(col)) {
      logShapCols.push({ feat: col.slice("phi_".length), idx });
    } else if (col.startsWith("mult_")) {
      multCols.set(col.slice("mult_".length), idx);
    } else if (col.startsWith("factor_")) {
      multCols.set(col.slice("factor_".length), idx);
    }
  });

  if (!logShapCols.length && !readShapCols.length) return false;

  const idxOfAny = (...names) => {
    for (const nm of names) {
      const i = hdr.indexOf(nm);
      if (i >= 0) return i;
    }
    return -1;
  };

  const featureNames = Array.from(new Set([
    ...logShapCols.map((c) => c.feat),
    ...readShapCols.map((c) => c.feat)
  ]));

  const locals = [];
  let maxErrLog = 0;
  let maxErrReads = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split("\t");
    const chrom = (cols[chromIdx] || "").trim();
    if (!chrom) continue;

    const getNum = (idx, fallback = null) => {
      if (idx < 0 || cols[idx] === undefined || cols[idx].trim() === "") return fallback;
      const n = Number(cols[idx]);
      return Number.isFinite(n) ? n : fallback;
    };
    const getStr = (idx, fallback = "") => (idx >= 0 && cols[idx] !== undefined ? cols[idx].trim() : fallback);

    const features = {};
    featureNames.forEach((fn) => {
      const fi = hdr.indexOf(fn.toLowerCase());
      const v = getNum(fi, null);
      if (v !== null) features[fn] = v;
    });

    const shapLog = {};
    const multFactors = {};
    logShapCols.forEach(({ feat, idx }) => {
      const phi = getNum(idx, 0);
      shapLog[feat] = phi;
      const mIdx = multCols.has(feat) ? multCols.get(feat) : -1;
      multFactors[feat] = getNum(mIdx, Math.exp(phi));
    });

    const shapReads = {};
    readShapCols.forEach(({ feat, idx }) => {
      shapReads[feat] = getNum(idx, 0);
    });

    const sumLogPhi = Object.values(shapLog).reduce((a, b) => a + b, 0);
    const sumReadPhi = Object.values(shapReads).reduce((a, b) => a + b, 0);

    const baseLog = getNum(idxOfAny("base_value_log", "base_log", "expected_value_log"), 0);
    const predLog = getNum(idxOfAny("pred_log", "prediction_log", "f_x_log"), baseLog + sumLogPhi);
    const baseReads = getNum(idxOfAny("base_value_reads", "base_reads", "expected_value_reads"), Math.expm1(baseLog));
    const mappedReads = getNum(idxOfAny("mapped_reads", "actual_reads", "reads"), 0);
    const predReads = getNum(idxOfAny("pred_cost_reads", "pred_reads", "predicted_cost", "pred_cost"), Math.expm1(predLog));
    const modelFitReads = getNum(idxOfAny("model_fit_reads", "fit_reads"), readShapCols.length ? baseReads + sumReadPhi : predReads);

    if (logShapCols.length) maxErrLog = Math.max(maxErrLog, Math.abs((baseLog + sumLogPhi) - predLog));
    if (readShapCols.length) maxErrReads = Math.max(maxErrReads, Math.abs((baseReads + sumReadPhi) - modelFitReads));

    const inferredBp = features.log_len != null
      ? Math.round(features.log_len < 11 ? Math.pow(10, features.log_len) : Math.exp(features.log_len))
      : 0;
    const lengthBp = getNum(idxOfAny("length_bp", "chrom_len", "length"), inferredBp);
    const group = getStr(idxOfAny("group", "tier", "stage_1_2_tier"), "Audited");
    const mapper = getStr(idxOfAny("stage_1_3_mapper", "mapper", "lpt_mapper"), "—");
    const node = getStr(idxOfAny("stage_1_4_node", "node", "hlpt_node"), "—");
    const rationale = getStr(idxOfAny("rationale", "explanation"), "");

    const uncP10 = getNum(idxOfAny("p10_reads", "unc_p10"), null);
    const uncP90 = getNum(idxOfAny("p90_reads", "unc_p90"), null);
    const uncMed = getNum(idxOfAny("median_reads", "p50_reads"), null);
    const uncStd = getNum(idxOfAny("std_reads", "unc_std"), null);
    const uncertainty = (uncP10 !== null || uncP90 !== null)
      ? { p10_reads: uncP10 ?? predReads, median_reads: uncMed ?? predReads, p90_reads: uncP90 ?? predReads, std_reads: uncStd ?? 0 }
      : null;

    const entry = {
      chrom,
      length_bp: lengthBp,
      mapped_reads: mappedReads,
      pred_cost_reads: predReads,
      model_fit_reads: modelFitReads,
      group,
      features,
      base_value_log: baseLog,
      pred_log: predLog,
      shap_log: shapLog,
      multiplicative_factors: multFactors,
      base_value_reads: baseReads,
      shap_reads: shapReads,
      uncertainty,
      decision_trace: {
        stage_1_2_tier: group,
        stage_1_2_rank: getNum(idxOfAny("stage_1_2_rank", "rank"), locals.length + 1),
        stage_1_3_mapper: mapper,
        stage_1_3_bucket_load_before: getNum(idxOfAny("stage_1_3_bucket_load_before", "bucket_load_before"), null),
        stage_1_3_bucket_load_after: getNum(idxOfAny("stage_1_3_bucket_load_after", "bucket_load_after"), null),
        stage_1_3_margin_vs_next_bucket: getNum(idxOfAny("stage_1_3_margin_vs_next_bucket", "bucket_margin"), null),
        stage_1_4_node: node,
        stage_1_4_speed_score: getNum(idxOfAny("stage_1_4_speed_score", "speed_score"), null),
        stage_1_4_est_time: getNum(idxOfAny("stage_1_4_est_time", "est_time"), null),
        stage_1_5_note: getStr(idxOfAny("stage_1_5_note"), `Imported from ${fileName} for Stage 1.2–1.4 attribution audit.`)
      },
      rationale
    };
    const posDrv = getExtremeDriver(entry, true);
    const negDrv = getExtremeDriver(entry, false);
    entry.top_positive_driver = posDrv ? posDrv.key : null;
    entry.top_negative_driver = negDrv ? negDrv.key : null;
    if (!entry.rationale) {
      const posTxt = posDrv ? `${getXaiFeatureLabel(posDrv.key)} (${fmtMultFactor(posDrv.mult)})` : "baseline";
      const negTxt = negDrv ? ` offset by ${getXaiFeatureLabel(negDrv.key)} (${fmtMultFactor(negDrv.mult)})` : "";
      entry.rationale = `${formatChromLabel(chrom)} workload prediction (${fmtCompactReads(predReads)} reads) is primarily driven by ${posTxt}${negTxt}.`;
    }
    locals.push(entry);
  }

  if (!locals.length) return false;

  // Compute global mean |SHAP| and Spearman correlation automatically from TSV rows
  const meanAbsLogMap = {};
  const meanAbsReadMap = {};
  let totalAbsLog = 0;
  let totalAbsReads = 0;
  featureNames.forEach((fn) => {
    const logVals = locals.map((e) => Math.abs(toFiniteNumber(e.shap_log[fn], 0)));
    const readVals = locals.map((e) => Math.abs(toFiniteNumber(e.shap_reads[fn], 0)));
    const mLog = logVals.reduce((a, b) => a + b, 0) / locals.length;
    const mRead = readVals.reduce((a, b) => a + b, 0) / locals.length;
    meanAbsLogMap[fn] = mLog;
    meanAbsReadMap[fn] = mRead;
    totalAbsLog += mLog;
    totalAbsReads += mRead;
  });

  const globalImportance = featureNames.map((fn) => {
    const xs = locals.map((e) => e.features[fn]);
    const ys = locals.map((e) => (logShapCols.length ? e.shap_log[fn] : e.shap_reads[fn]));
    const rho = computeSpearmanCorr(xs, ys);
    const direction = rho == null ? "mixed" : (rho >= 0.2 ? "positive" : rho <= -0.2 ? "negative" : "mixed");
    return {
      feature: fn,
      label: XAI_FEATURE_LABELS[fn] || fn.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()),
      mean_abs_shap_log: logShapCols.length ? meanAbsLogMap[fn] : null,
      shap_log_share_pct: logShapCols.length && totalAbsLog > 0 ? (meanAbsLogMap[fn] / totalAbsLog) * 100 : null,
      mean_abs_shap_reads: readShapCols.length ? meanAbsReadMap[fn] : null,
      shap_reads_share_pct: readShapCols.length && totalAbsReads > 0 ? (meanAbsReadMap[fn] / totalAbsReads) * 100 : null,
      mdi_importance: null,
      mdi_share_pct: null,
      perm_importance_r2_drop: null,
      perm_importance_std: null,
      direction,
      spearman_corr: rho
    };
  });

  // Compute empirical R² across imported rows when actual & predicted reads are present
  let r2Train = null;
  const actuals = locals.map((e) => Math.log1p(Math.max(0, e.mapped_reads)));
  const preds = locals.map((e) => Math.log1p(Math.max(0, e.pred_cost_reads)));
  const meanAct = actuals.reduce((a, b) => a + b, 0) / locals.length;
  const ssTot = actuals.reduce((a, y) => a + Math.pow(y - meanAct, 2), 0);
  const ssRes = actuals.reduce((a, y, idx) => a + Math.pow(y - preds[idx], 2), 0);
  if (ssTot > 1e-9) r2Train = 1 - ssRes / ssTot;

  XAI_DATA = {
    schema_version: "1.0",
    module: "genobalance_xai",
    title: `Imported SHAP Table (${fileName})`,
    provenance: `Imported TSV (${fileName})`,
    model_summary: {
      model: "RandomForestRegressor",
      target_transform: "log1p",
      n_samples: locals.length,
      features: featureNames,
      cv_strategy: "TSV Import",
      r2_cv: null,
      r2_train: r2Train,
      base_value_log: locals[0].base_value_log,
      base_value_reads: locals[0].base_value_reads
    },
    efficiency_audit: {
      tree_shap_max_abs_err_log: logShapCols.length ? maxErrLog : null,
      coalition_shap_max_abs_err_reads: readShapCols.length ? maxErrReads : null,
      all_axioms_passed: maxErrLog < 1e-4 && maxErrReads < 1
    },
    global_importance: globalImportance,
    local_explanations: locals,
    phase3_explanations: (VERIFIED_XAI_DATA && Array.isArray(VERIFIED_XAI_DATA.phase3_explanations))
      ? VERIFIED_XAI_DATA.phase3_explanations
      : []
  };

  isImportedXai = true;
  xaiGlobalMetric = logShapCols.length ? "shap_log" : "shap_reads";
  xaiSpaceMode = logShapCols.length ? "log" : "reads";
  selectedXaiChrom = null;
  selectedXaiP3Id = null;
  syncXaiDefaultSelections();

  const pill = document.getElementById("xai-source-pill");
  const resetBtn = document.getElementById("btn-xai-reset");
  if (pill) pill.textContent = `Imported TSV (${fileName})`;
  if (resetBtn) resetBtn.hidden = !VERIFIED_XAI_DATA;
  renderXaiAll();
  return true;
}

function initXaiControls() {
  const metricBtns = document.querySelectorAll("#xai-metric-tabs .xai-seg-btn");
  metricBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      xaiGlobalMetric = btn.dataset.xaiMetric || "shap_log";
      renderXaiGlobal();
    });
  });

  const spaceBtns = document.querySelectorAll("#xai-space-tabs .xai-seg-btn");
  spaceBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      xaiSpaceMode = btn.dataset.xaiSpace || "log";
      renderXaiWaterfall();
    });
  });

  const chromSel = document.getElementById("xai-chrom-select");
  if (chromSel) {
    chromSel.addEventListener("change", () => selectXaiChrom(chromSel.value));
  }

  const p3Sel = document.getElementById("xai-p3-select");
  if (p3Sel) {
    p3Sel.addEventListener("change", () => {
      selectedXaiP3Id = p3Sel.value;
      renderXaiPhase3();
    });
  }

  const resetBtn = document.getElementById("btn-xai-reset");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      if (!VERIFIED_XAI_DATA) return;
      XAI_DATA = VERIFIED_XAI_DATA;
      isImportedXai = false;
      xaiGlobalMetric = "shap_log";
      xaiSpaceMode = "log";
      selectedXaiChrom = null;
      selectedXaiP3Id = null;
      syncXaiDefaultSelections();
      const pill = document.getElementById("xai-source-pill");
      if (pill) pill.textContent = "Verified XAI Audit";
      resetBtn.hidden = true;
      renderXaiAll();
      showToast("Reset Explainable AI view to verified GenoBalance XAI audit");
    });
  }
}

window.addEventListener("DOMContentLoaded", init);
