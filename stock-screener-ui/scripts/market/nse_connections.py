#!/usr/bin/env python3
"""Build the NSE index/sector/theme connection graph from the live app API.

Nodes: 52 indices + snapshot sectors + live themes (slugs from data/themes.json).
Edges: cross-kind pairs only (index-sector, index-theme, sector-theme) sharing
snapshot symbols; no intra-kind edges (sector-sector is structurally 0 because
sector is single-valued per symbol).

Usage:
    .venv/bin/python scripts/market/nse_connections.py [--out-dir DIR] [--min-shared N] [--html]
    .venv/bin/python scripts/market/nse_connections.py --html-only   # regenerate index.html from graph.json
"""

from __future__ import annotations

import argparse
import csv
import importlib.util
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
IST = ZoneInfo("Asia/Kolkata")
DEFAULT_BASE_URL = os.environ.get("NSE_CONNECTIONS_BASE_URL", "http://127.0.0.1:8765")
PACING_SEC = 0.1


def load_aliases() -> dict[str, str]:
    aliases = {"M_M": "M&M"}
    path = ROOT / "data" / "symbol_aliases.json"
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        src = raw.get("aliases", raw) if isinstance(raw, dict) else {}
        if isinstance(src, dict):
            for key, value in src.items():
                if isinstance(key, str) and isinstance(value, str):
                    aliases[key.strip().upper()] = value.strip().upper()
    except Exception:
        pass
    return aliases


ALIASES = load_aliases()


def norm(symbol: object) -> str:
    return str(symbol or "").strip().upper()


def load_index_defs() -> list[dict]:
    path = ROOT / "chart_patterns" / "indices.py"
    spec = importlib.util.spec_from_file_location("nse_connections_indices", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load index definitions from {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return list(mod.INDIAN_INDICES)


def load_theme_slugs() -> list[str]:
    path = ROOT / "data" / "themes.json"
    raw = json.loads(path.read_text(encoding="utf-8"))
    items = raw if isinstance(raw, list) else raw.get("themes", []) if isinstance(raw, dict) else []
    slugs = [str(x.get("slug")).strip() for x in items if isinstance(x, dict) and x.get("slug")]
    if not slugs:
        raise RuntimeError(f"no theme slugs in {path}")
    return slugs


def req(base: str, method: str, path: str, token: str | None = None, body: dict | None = None, timeout: float = 90):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(base.rstrip("/") + path, data=data, method=method)
    if data:
        request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            text = resp.read().decode()
            return resp.status, json.loads(text) if text else None
    except urllib.error.HTTPError as e:
        text = e.read().decode(errors="replace")
        try:
            parsed = json.loads(text)
        except Exception:
            parsed = text[:300]
        return e.code, parsed
    except Exception as e:
        return None, f"{type(e).__name__}: {e}"[:300]


def mcap_of(row: dict) -> float | None:
    for key in ("market_cap_cr", "marketCapCr"):
        value = row.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            return float(value)
    return None


def _html_palette() -> tuple[str, dict]:
    """CSS vars + hex dict for the HTML report, from report_viz.theme if present."""
    fallback = {
        "bg": "#000000", "surface": "#13161C", "raised": "#1F242D", "border": "#2C313B",
        "text": "#E8E8E8", "muted": "#9B9B9B", "amber": "#D9902A", "blue": "#4A8FD8",
        "violet": "#8E80B8", "green": "#2FA36B", "red": "#E5606A",
    }
    try:
        from report_viz.theme import palette, palette_css

        p = palette()
        colors = {k: p[k] for k in fallback}
        return palette_css(), colors
    except Exception:
        css = "\n".join(f"--rv-{k}:{v};" for k, v in fallback.items())
        css += "\n--rv-mono:ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,monospace;"
        return css, fallback


_HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>NSE connections — index / sector / theme graph</title>
<style>
:root{
__PALETTE_CSS__
--rv-mono:ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
html{background:var(--rv-bg);color-scheme:dark}
body{margin:0;background:var(--rv-bg);color:var(--rv-text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:1600px;margin:0 auto;padding:18px 22px 28px}
.eyebrow{margin:0 0 6px;color:var(--rv-amber);font:600 10px/1.4 var(--rv-mono);letter-spacing:.16em;text-transform:uppercase}
h1{margin:0;font-size:24px;line-height:1.2;letter-spacing:-.01em}
.meta{margin-top:8px;display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--rv-muted);font:12px/1.5 var(--rv-mono)}
.meta b{color:var(--rv-text);font-weight:600}
.caveat{margin:8px 0 0;color:var(--rv-muted);font-size:12.5px;max-width:115ch}
.caveat b{color:var(--rv-text)}
.controls{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;margin-top:14px;padding:10px 12px;background:var(--rv-surface);border:1px solid var(--rv-border);border-radius:8px}
.seg{display:inline-flex;border:1px solid var(--rv-border);border-radius:6px;overflow:hidden}
.seg button{appearance:none;border:0;background:transparent;color:var(--rv-muted);font:600 12px system-ui,sans-serif;padding:7px 16px;cursor:pointer}
.seg button[aria-pressed="true"]{background:var(--rv-raised);color:var(--rv-amber)}
.kind-pill{appearance:none;display:inline-flex;align-items:center;gap:7px;border:1px solid var(--rv-border);background:var(--rv-raised);color:var(--rv-text);border-radius:999px;padding:6px 12px;font:600 12px system-ui,sans-serif;cursor:pointer}
.kind-pill[aria-pressed="false"]{opacity:.42}
.kind-dot{width:9px;height:9px;border-radius:50%;flex:0 0 auto}
.dot-index{background:var(--rv-amber)}
.dot-sector{background:var(--rv-blue)}
.dot-theme{background:var(--rv-violet)}
.slider-wrap{display:flex;align-items:center;gap:8px;color:var(--rv-muted);font-size:12px}
.slider-wrap b{color:var(--rv-text);font-family:var(--rv-mono)}
input[type="range"]{accent-color:var(--rv-amber);width:150px}
.readout{font:12px var(--rv-mono);color:var(--rv-text)}
.search-wrap{position:relative;margin-left:auto}
.search-wrap input{background:var(--rv-bg);border:1px solid var(--rv-border);color:var(--rv-text);border-radius:6px;padding:7px 10px;font-size:12px;width:240px}
.search-wrap input:focus{outline:1px solid var(--rv-amber);outline-offset:1px}
.search-results{position:absolute;right:0;top:calc(100% + 4px);z-index:30;min-width:260px;max-width:340px;background:var(--rv-raised);border:1px solid var(--rv-border);border-radius:6px;overflow:hidden;box-shadow:0 10px 28px rgba(0,0,0,.5)}
.search-results button{display:block;width:100%;text-align:left;background:none;border:0;color:var(--rv-text);padding:7px 10px;font-size:12px;cursor:pointer}
.search-results button:hover,.search-results button:focus{background:var(--rv-surface)}
.search-results .sr-kind{color:var(--rv-muted);font-family:var(--rv-mono);font-size:10px;margin-left:8px;text-transform:uppercase;letter-spacing:.08em}
.focus-bar{display:flex;align-items:center;gap:10px;margin-top:10px;color:var(--rv-text);font-size:12px}
.focus-bar[hidden]{display:none}
.focus-bar button{appearance:none;border:1px solid var(--rv-amber);background:rgba(217,144,42,.12);color:var(--rv-amber);border-radius:6px;padding:4px 10px;font:600 12px system-ui,sans-serif;cursor:pointer}
.chart-panel{margin-top:12px;border:1px solid var(--rv-border);background:var(--rv-surface);border-radius:8px;padding:6px}
#graphChart{width:100%;height:min(66vh,720px);min-height:440px}
#matrixChart{width:100%;height:min(76vh,880px);min-height:600px}
.fallback{padding:28px;color:var(--rv-muted);font-size:13px}
.footer{margin-top:12px;color:var(--rv-muted);font-size:12px;line-height:1.65;max-width:115ch}
.footer a{color:var(--rv-blue)}
.footer code,.caveat code{font-family:var(--rv-mono);font-size:11.5px;color:var(--rv-text)}
@media (max-width:900px){.search-wrap{margin-left:0}#graphChart{height:56vh;min-height:380px}#matrixChart{height:74vh;min-height:560px}}
</style>
</head>
<body>
<div class="wrap">
<header>
  <p class="eyebrow">NSE cross-section · membership overlap</p>
  <h1>NSE connections — index / sector / theme graph</h1>
  <div class="meta">
    <span>Generated <b>__GEN_DATE__</b></span>
    <span>Snapshot as of <b>__SNAP_DATE__</b></span>
    <span><b>__NODE_COUNT__</b> nodes (__KIND_COUNTS__)</span>
    <span><b>__EDGE_COUNT__</b> cross-kind edges</span>
  </div>
  <p class="caveat"><b>How to read:</b> an edge joins two categories that share listed symbols (cross-kind only: index–sector, index–theme, sector–theme). Node size ∝ √mcap_cr; edge width ∝ shared mcap_cr; the edge label shown on hover/focus is the shared-symbol count. This is <b>membership overlap, not correlation or causation</b>.</p>
</header>

<div class="controls" role="group" aria-label="Graph controls">
  <div class="seg" role="group" aria-label="View">
    <button type="button" id="viewGraphBtn" aria-pressed="true">Graph</button>
    <button type="button" id="viewMatrixBtn" aria-pressed="false">Matrix</button>
  </div>
  <button type="button" class="kind-pill" data-kind="index" aria-pressed="true"><span class="kind-dot dot-index"></span>Indices</button>
  <button type="button" class="kind-pill" data-kind="sector" aria-pressed="true"><span class="kind-dot dot-sector"></span>Sectors</button>
  <button type="button" class="kind-pill" data-kind="theme" aria-pressed="true"><span class="kind-dot dot-theme"></span>Themes</button>
  <span class="slider-wrap"><label for="minShared">Min shared symbols <b id="minSharedVal">1</b></label><input type="range" id="minShared" min="1" max="20" step="1" value="1" aria-label="Minimum shared symbols"><span class="readout" id="edgeReadout">Showing __EDGE_COUNT__ of __EDGE_COUNT__ edges</span></span>
  <div class="search-wrap">
    <input type="search" id="searchBox" placeholder="Search node label…" aria-label="Search node label" autocomplete="off">
    <div class="search-results" id="searchResults" hidden></div>
  </div>
</div>
<div class="focus-bar" id="focusBar" hidden><span id="focusText"></span><button type="button" id="clearFocus">Clear focus</button></div>

<div class="chart-panel">
  <div id="graphChart" role="img" aria-label="Force graph of index, sector and theme membership overlap"></div>
  <div id="matrixChart" role="img" aria-label="Adjacency matrix of shared symbol counts" hidden></div>
  <div class="fallback" id="chartFallback" hidden>ECharts library failed to load, so the graph cannot be drawn. The underlying data is in <code>graph.json</code>, <code>nodes.csv</code> and <code>edges.csv</code> in this folder.</div>
</div>

<footer class="footer">
  <p>INDIA VIX has no constituent stocks by design — shown greyed with a “(no members)” label and no edges; its matrix row and column are 0. Sector–sector pairs share no symbols (sector is single-valued per symbol), so those matrix blocks are 0 and no intra-kind edges are drawn. Drag to move a node, scroll to zoom, hover for adjacency.</p>
  <p>Data siblings in this folder: <a href="graph.json">graph.json</a> · <a href="nodes.csv">nodes.csv</a> · <a href="edges.csv">edges.csv</a> (same snapshot, not fetched by this page). Generated by <code>scripts/market/nse_connections.py --html</code>; ECharts 6.0.0 inlined from <code>node_modules/echarts/dist/</code>, single file, no network requests.</p>
</footer>
</div>

<script>__ECHARTS_JS__</script>
<script type="application/json" id="nse-graph-data">__PAYLOAD_JSON__</script>
<script>
(function(){
"use strict";
var PALETTE = __PALETTE_JSON__;
var KIND_ORDER = ["index","sector","theme"];
var KIND_SING = {index:"Index", sector:"Sector", theme:"Theme"};
var KIND_COLORS = {index:PALETTE.amber, sector:PALETTE.blue, theme:PALETTE.violet};
var DATA = JSON.parse(document.getElementById("nse-graph-data").textContent);
var nodesById = new Map();
DATA.nodes.forEach(function(n){ nodesById.set(n.id, n); });
var MAX_MCAP = Math.max.apply(null, DATA.nodes.map(function(n){return n.mcap_cr||0;}).concat([1]));
var MAX_SHARED_MCAP = Math.max.apply(null, DATA.edges.map(function(e){return e.shared_mcap_cr||0;}).concat([1]));
var MAX_SHARED = Math.max.apply(null, DATA.edges.map(function(e){return e.shared_symbols||0;}).concat([1]));
function pairKey(a,b){ return a<b ? a+"\u0000"+b : b+"\u0000"+a; }
var edgeByPair = new Map();
DATA.edges.forEach(function(e){ edgeByPair.set(pairKey(e.source,e.target), e); });

var state = { view:"graph", visibleKinds:new Set(KIND_ORDER), minShared:1, focusId:null, focusCenter:null, matrixNodes:null };

function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
function fmtInt(n){ return Number(n||0).toLocaleString("en-IN"); }
function fmtCr(n){ return Number(n||0).toLocaleString("en-IN",{maximumFractionDigits:0}); }
function nodeSize(n){ if(n.empty) return 12; var s = 8 + 30*Math.sqrt((n.mcap_cr||0)/MAX_MCAP); return Math.max(8, Math.min(38, s)); }
function edgeWidth(e){ return 0.7 + 4.3*Math.sqrt((e.shared_mcap_cr||0)/MAX_SHARED_MCAP); }
function visibleNodes(){ return DATA.nodes.filter(function(n){ return state.visibleKinds.has(n.kind); }); }
function filteredEdges(){
  return DATA.edges.filter(function(e){
    if(e.shared_symbols < state.minShared) return false;
    var a=nodesById.get(e.source), b=nodesById.get(e.target);
    return a && b && state.visibleKinds.has(a.kind) && state.visibleKinds.has(b.kind);
  });
}
function neighboursOf(id){
  var s = new Set();
  filteredEdges().forEach(function(e){ if(e.source===id) s.add(e.target); if(e.target===id) s.add(e.source); });
  return s;
}
function nodeTip(d){
  var kind = KIND_SING[d.kind]||d.kind;
  var html = "<b>"+esc(d.displayLabel||d.name)+"</b><br>"+esc(kind)+" · "+esc(d.name||d.id);
  html += "<br>Members in snapshot: "+fmtInt(d.in_snapshot_count)+" of "+fmtInt(d.members_count);
  html += "<br>Market cap: ₹"+fmtCr(d.mcap_cr)+" Cr";
  if(d.empty) html += "<br>(no members)";
  if(d.note) html += "<br>"+esc(d.note);
  return html;
}
function edgeTip(d){
  var a=nodesById.get(d.source), b=nodesById.get(d.target);
  var an=a?a.label:d.source, bn=b?b.label:d.target;
  var html = "<b>"+esc(an)+" ↔ "+esc(bn)+"</b><br>"+esc(d.pair||"");
  html += "<br>Shared symbols: "+fmtInt(d.shared_symbols);
  html += "<br>Shared mcap: ₹"+fmtCr(d.shared_mcap_cr)+" Cr";
  if(d.top_symbols && d.top_symbols.length) html += "<br>Top symbols: "+esc(d.top_symbols.join(", "));
  return html;
}
function itemTip(p){ return p.dataType==="edge" ? edgeTip(p.data) : nodeTip(p.data); }

var graphEl = document.getElementById("graphChart");
var matrixEl = document.getElementById("matrixChart");
var graphChart = null, matrixChart = null;
if(typeof echarts === "undefined"){
  graphEl.hidden = true;
  document.getElementById("chartFallback").hidden = false;
  return;
}
var TOOLTIP = { trigger:"item", confine:true, backgroundColor:PALETTE.raised, borderColor:PALETTE.border, borderWidth:1,
  textStyle:{color:PALETTE.text, fontSize:12}, extraCssText:"max-width:340px;white-space:normal;line-height:1.5;", formatter:itemTip };

function buildGraphOption(){
  var vis = visibleNodes();
  var edges = filteredEdges();
  var nbrs = state.focusId ? neighboursOf(state.focusId) : null;
  var data = vis.map(function(n){
    var dim = !!state.focusId && n.id!==state.focusId && !nbrs.has(n.id);
    var base = { name:n.id, displayLabel:n.label+(n.empty?" (no members)":""), category:KIND_ORDER.indexOf(n.kind),
      fixed: !!state.focusId && n.id===state.focusId,
      symbolSize:nodeSize(n), value:n.mcap_cr, kind:n.kind,
      members_count:n.members_count, in_snapshot_count:n.in_snapshot_count, mcap_cr:n.mcap_cr, empty:!!n.empty, note:n.note||"" };
    if(n.empty){
      base.itemStyle = { color:PALETTE.muted, borderColor:PALETTE.muted, borderWidth:1, opacity: dim?0.25:0.55 };
      base.label = { color:PALETTE.muted, opacity: dim?0.25:0.85 };
    } else {
      base.itemStyle = { color:KIND_COLORS[n.kind], borderColor:PALETTE.bg, borderWidth:1, opacity: dim?0.12:1 };
      base.label = { color: dim?PALETTE.muted:PALETTE.text, opacity: dim?0.18:1 };
    }
    return base;
  });
  var links = edges.map(function(e){
    var incident = !state.focusId || e.source===state.focusId || e.target===state.focusId;
    return { source:e.source, target:e.target, value:e.shared_symbols, pair:e.pair,
      shared_symbols:e.shared_symbols, shared_mcap_cr:e.shared_mcap_cr, top_symbols:e.top_symbols||[],
      label:{ show: !!state.focusId && incident, fontSize:10, color:PALETTE.text, backgroundColor:PALETTE.bg, padding:[1,3], borderRadius:2, formatter:function(p){ return p.data.shared_symbols; } },
      lineStyle:{ width: incident?edgeWidth(e):0.6, opacity: incident?(state.focusId?0.9:0.32):0.05 } };
  });
  var series = {
    type:"graph", layout:"force", roam:true, draggable:true, symbol:"circle",
    categories:KIND_ORDER.map(function(k){ return { name:KIND_SING[k], itemStyle:{ color:KIND_COLORS[k], borderColor:PALETTE.bg, borderWidth:1 } }; }),
    data:data, links:links,
    scaleLimit:{min:0.3, max:4},
    label:{ show:true, position:"right", distance:4, fontSize:10, color:PALETTE.text, formatter:function(p){ return p.data.displayLabel || p.name; } },
    labelLayout:{ hideOverlap:true },
    edgeLabel:{ show:false, fontSize:10, color:PALETTE.text, backgroundColor:PALETTE.bg, padding:[1,3], borderRadius:2, formatter:function(p){ return p.data.shared_symbols; } },
    lineStyle:{ color:PALETTE.muted, opacity:0.32, curveness:0 },
    itemStyle:{ borderColor:PALETTE.bg, borderWidth:1 },
    emphasis:{ focus:"adjacency", scale:1.15, label:{fontWeight:700},
      edgeLabel:{ show:true, fontSize:10, color:PALETTE.text, backgroundColor:PALETTE.bg, padding:[1,3], borderRadius:2, formatter:function(p){ return p.data.shared_symbols; } },
      lineStyle:{ width:3, opacity:0.95 } },
    blur:{ label:{opacity:0.08}, edgeLabel:{show:false}, itemStyle:{opacity:0.12}, lineStyle:{opacity:0.05} },
    force:{ repulsion:420, gravity:0.045, edgeLength:[70,190], layoutAnimation:true, friction:0.6 }
  };
  return {
    backgroundColor:"transparent",
    tooltip:TOOLTIP,
    legend:{ show:false },
    animationDurationUpdate:600,
    series:[series]
  };
}
function renderGraph(notMerge){
  if(!graphChart) graphChart = echarts.init(graphEl, null, {renderer:"canvas"});
  graphChart.setOption(buildGraphOption(), !!notMerge);
  updateReadout();
}
function graphNodesModel(){
  try{
    if(!graphChart) return null;
    var model = graphChart.getModel().getComponent("series", 0);
    return { model:model, nodes:model.getGraph().nodes, data:model.getData() };
  }catch(e){ return null; }
}
function tryNodeLayout(id){
  var gm = graphNodesModel();
  if(!gm) return null;
  for(var i=0;i<gm.nodes.length;i++){
    var gn = gm.nodes[i];
    var nm = null;
    try{ nm = gm.data.getName(gn.dataIndex); }catch(e){}
    if(nm===id || gn.id===id){
      var lay = gn.getLayout();
      if(lay && isFinite(lay[0]) && isFinite(lay[1])) return [lay[0], lay[1]];
    }
  }
  return null;
}
function layoutBBoxCenter(){
  var gm = graphNodesModel();
  if(!gm) return null;
  var minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity, seen=false;
  gm.nodes.forEach(function(gn){
    var lay = gn.getLayout();
    if(lay && isFinite(lay[0]) && isFinite(lay[1])){
      seen = true;
      if(lay[0]<minX) minX=lay[0]; if(lay[0]>maxX) maxX=lay[0];
      if(lay[1]<minY) minY=lay[1]; if(lay[1]>maxY) maxY=lay[1];
    }
  });
  return seen ? [(minX+maxX)/2, (minY+maxY)/2] : null;
}
function applyViewCenter(){
  try{
    if(!graphChart) return;
    if(state.focusId && state.focusCenter){
      var fresh = tryNodeLayout(state.focusId);
      graphChart.setOption({series:[{center:fresh||state.focusCenter, zoom:1.25}]});
    } else if(!state.focusId){
      var c = layoutBBoxCenter();
      if(c) graphChart.setOption({series:[{center:c, zoom:1}]});
    }
  }catch(e){}
}
function focusNode(id){
  var n = nodesById.get(id);
  if(!n) return;
  if(!state.visibleKinds.has(n.kind)){
    state.visibleKinds.add(n.kind);
    document.querySelectorAll(".kind-pill").forEach(function(b){
      if(b.dataset.kind===n.kind) b.setAttribute("aria-pressed","true");
    });
  }
  state.focusCenter = tryNodeLayout(id);
  state.focusId = id;
  if(state.view!=="graph") setView("graph"); else renderGraph(false);
  applyViewCenter();
  var bar = document.getElementById("focusBar");
  document.getElementById("focusText").textContent = "Focused: "+n.label+" ("+(KIND_SING[n.kind]||n.kind)+") — neighbours highlighted, others dimmed.";
  bar.hidden = false;
}
function clearFocus(){
  state.focusId = null; state.focusCenter = null;
  document.getElementById("focusBar").hidden = true;
  if(state.view==="graph"){ renderGraph(false); applyViewCenter(); }
}
function buildMatrixOption(){
  var vis = visibleNodes();
  state.matrixNodes = vis;
  var idxById = new Map();
  vis.forEach(function(n,i){ idxById.set(n.id,i); });
  var filtered = new Map();
  filteredEdges().forEach(function(e){
    if(idxById.has(e.source) && idxById.has(e.target)) filtered.set(pairKey(e.source,e.target), e.shared_symbols);
  });
  var labels = vis.map(function(n){ return n.label; });
  var data = [];
  for(var i=0;i<vis.length;i++){
    for(var j=0;j<vis.length;j++){
      var v = 0;
      if(i!==j){
        var e = filtered.get(pairKey(vis[i].id, vis[j].id));
        if(e!=null) v = e;
      }
      data.push([j,i,v]);
    }
  }
  return {
    backgroundColor:"transparent",
    tooltip:{ trigger:"item", confine:true, backgroundColor:PALETTE.raised, borderColor:PALETTE.border, borderWidth:1,
      textStyle:{color:PALETTE.text, fontSize:12}, extraCssText:"max-width:340px;white-space:normal;line-height:1.5;",
      formatter:function(p){
        var a = state.matrixNodes[p.value[1]], b = state.matrixNodes[p.value[0]];
        if(!a || !b) return "";
        if(a.id===b.id){
          var self = "<b>"+esc(a.label)+"</b><br>Self (diagonal)<br>Members in snapshot: "+fmtInt(a.in_snapshot_count)+" of "+fmtInt(a.members_count)+"<br>Market cap: ₹"+fmtCr(a.mcap_cr)+" Cr";
          return self;
        }
        var e = edgeByPair.get(pairKey(a.id,b.id));
        var head = "<b>"+esc(a.label)+" ↔ "+esc(b.label)+"</b><br>";
        if(e){
          var below = p.value[2]===0 && e.shared_symbols>0 && e.shared_symbols<state.minShared;
          var body = "Shared symbols: "+fmtInt(e.shared_symbols)+"<br>Shared mcap: ₹"+fmtCr(e.shared_mcap_cr)+" Cr";
          if(e.top_symbols && e.top_symbols.length) body += "<br>Top symbols: "+esc(e.top_symbols.join(", "));
          if(below) body += "<br>Below the min-shared filter ("+state.minShared+") — cell shown as 0.";
          return head+body;
        }
        if(a.empty || b.empty) return head+"No shared symbols — "+esc((a.empty?a:b).label)+" has no members, so this row/column is 0.";
        return head+"Shared symbols: 0<br>No listed symbol is in both categories.";
      } },
    visualMap:{ min:0, max:MAX_SHARED, calculable:true, orient:"horizontal", right:24, top:6,
      textStyle:{color:PALETTE.muted, fontSize:11}, itemWidth:14, itemHeight:110,
      inRange:{ color:PALETTE.heat }, formatter:function(v){ return fmtInt(v); } },
    grid:{ left:185, right:24, top:52, bottom:175 },
    xAxis:{ type:"category", data:labels, splitArea:{show:false}, axisTick:{show:false},
      axisLine:{lineStyle:{color:PALETTE.border}}, axisLabel:{rotate:90, fontSize:8, color:PALETTE.muted, interval:0} },
    yAxis:{ type:"category", data:labels, inverse:true, splitArea:{show:false}, axisTick:{show:false},
      axisLine:{lineStyle:{color:PALETTE.border}}, axisLabel:{fontSize:8, color:PALETTE.muted, interval:0} },
    series:[{ type:"heatmap", data:data, label:{show:false}, animation:false,
      itemStyle:{ borderColor:PALETTE.bg, borderWidth:0.4 },
      emphasis:{ itemStyle:{ borderColor:PALETTE.text, borderWidth:1, shadowBlur:6, shadowColor:PALETTE.bg } } }]
  };
}
function renderMatrix(){
  if(!matrixChart) matrixChart = echarts.init(matrixEl, null, {renderer:"canvas"});
  matrixChart.setOption(buildMatrixOption(), true);
  updateReadout();
}
function updateReadout(){
  var el = document.getElementById("edgeReadout");
  el.textContent = "Showing "+fmtInt(filteredEdges().length)+" of "+fmtInt(DATA.edges.length)+" edges";
}
function renderActive(){
  if(state.view==="matrix") renderMatrix(); else renderGraph(false);
}
function setView(view){
  state.view = view;
  document.getElementById("viewGraphBtn").setAttribute("aria-pressed", view==="graph"?"true":"false");
  document.getElementById("viewMatrixBtn").setAttribute("aria-pressed", view==="matrix"?"true":"false");
  graphEl.hidden = view!=="graph";
  matrixEl.hidden = view!=="matrix";
  if(view==="graph"){ if(graphChart) graphChart.resize(); renderGraph(false); if(state.focusId) applyViewCenter(); }
  else { renderMatrix(); }
}
document.getElementById("viewGraphBtn").addEventListener("click", function(){ setView("graph"); });
document.getElementById("viewMatrixBtn").addEventListener("click", function(){ setView("matrix"); });
document.querySelectorAll(".kind-pill").forEach(function(btn){
  btn.addEventListener("click", function(){
    var k = btn.dataset.kind;
    if(state.visibleKinds.has(k)){ if(state.visibleKinds.size>1) state.visibleKinds.delete(k); }
    else state.visibleKinds.add(k);
    btn.setAttribute("aria-pressed", state.visibleKinds.has(k)?"true":"false");
    if(state.focusId){
      var fn = nodesById.get(state.focusId);
      if(fn && !state.visibleKinds.has(fn.kind)) clearFocus();
    }
    renderActive();
  });
});
var slider = document.getElementById("minShared");
slider.addEventListener("input", function(){
  state.minShared = parseInt(slider.value,10)||1;
  document.getElementById("minSharedVal").textContent = String(state.minShared);
  renderActive();
});
document.getElementById("clearFocus").addEventListener("click", clearFocus);

var searchBox = document.getElementById("searchBox");
var searchResults = document.getElementById("searchResults");
function hideResults(){ searchResults.hidden = true; searchResults.innerHTML = ""; }
function runSearch(){
  var q = searchBox.value.trim().toLowerCase();
  if(!q){ hideResults(); return; }
  var matches = DATA.nodes.filter(function(n){
    return n.label.toLowerCase().indexOf(q)>=0 || n.id.toLowerCase().indexOf(q)>=0;
  }).slice(0,8);
  searchResults.innerHTML = "";
  if(!matches.length){
    var d = document.createElement("div");
    d.style.cssText = "padding:7px 10px;font-size:12px;color:var(--rv-muted)";
    d.textContent = "No node matches “"+searchBox.value.trim()+"”.";
    searchResults.appendChild(d);
  } else {
    matches.forEach(function(n){
      var b = document.createElement("button");
      b.type = "button";
      b.innerHTML = esc(n.label)+'<span class="sr-kind">'+esc(KIND_SING[n.kind]||n.kind)+"</span>";
      b.addEventListener("click", function(){
        searchBox.value = n.label;
        hideResults();
        focusNode(n.id);
      });
      searchResults.appendChild(b);
    });
  }
  searchResults.hidden = false;
}
searchBox.addEventListener("input", runSearch);
searchBox.addEventListener("focus", runSearch);
searchBox.addEventListener("keydown", function(ev){
  if(ev.key==="Enter"){
    var first = searchResults.querySelector("button");
    if(first) first.click();
  } else if(ev.key==="Escape"){ hideResults(); }
});
document.addEventListener("click", function(ev){
  if(!ev.target.closest(".search-wrap")) hideResults();
});

window.addEventListener("resize", function(){
  if(graphChart && state.view==="graph") graphChart.resize();
  if(matrixChart && state.view==="matrix") matrixChart.resize();
});

renderGraph(false);
updateReadout();
})();
</script>
</body>
</html>
"""


def write_html(graph: dict, out_dir: Path) -> Path:
    """Write the single-file interactive report (graph + matrix) into out_dir."""
    echarts_path = ROOT / "node_modules" / "echarts" / "dist" / "echarts.min.js"
    if not echarts_path.is_file():
        raise RuntimeError(f"ECharts vendor file missing: {echarts_path} (run bun install, or pass a built checkout)")
    echarts_js = echarts_path.read_text(encoding="utf-8")
    if "</script" in echarts_js.lower():
        raise RuntimeError(f"{echarts_path} contains a script-close sequence; refusing to inline it")

    meta = graph.get("meta", {}) if isinstance(graph, dict) else {}
    coverage = meta.get("coverage", {}) if isinstance(meta.get("coverage"), dict) else {}
    nodes = graph.get("nodes", [])
    edges = graph.get("edges", [])
    kind_counts = Counter(n.get("kind", "") for n in nodes)
    gen_date = str(meta.get("generated_at") or "")[:10] or "see graph.json"
    snap_date = str(coverage.get("snapshot_as_of") or "")[:10] or "see graph.json"

    palette_css, colors = _html_palette()
    kind_colors = {"index": colors["amber"], "sector": colors["blue"], "theme": colors["violet"]}
    palette_json = dict(colors)
    palette_json["heat"] = [colors["raised"], colors["blue"], colors["amber"], colors["red"]]
    palette_json["kind"] = kind_colors

    payload_nodes = []
    for node in nodes:
        entry = {
            "id": node.get("id", ""),
            "label": node.get("label", node.get("id", "")),
            "kind": node.get("kind", ""),
            "members_count": node.get("members_count", 0),
            "in_snapshot_count": node.get("in_snapshot_count", 0),
            "mcap_cr": node.get("mcap_cr", 0),
            "empty": bool(node.get("empty")),
        }
        if node.get("note"):
            entry["note"] = node["note"]
        payload_nodes.append(entry)
    payload_edges = [
        {
            "source": e.get("source", ""),
            "target": e.get("target", ""),
            "pair": e.get("pair", ""),
            "shared_symbols": e.get("shared_symbols", 0),
            "shared_mcap_cr": e.get("shared_mcap_cr", 0),
            "top_symbols": e.get("top_symbols", []),
        }
        for e in edges
    ]
    payload = {
        "meta": {
            "generated_at": meta.get("generated_at", ""),
            "snapshot_as_of": coverage.get("snapshot_as_of", ""),
            "node_count": len(payload_nodes),
            "edge_count": len(payload_edges),
        },
        "nodes": payload_nodes,
        "edges": payload_edges,
    }
    payload_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    kind_counts_text = (
        f"{kind_counts.get('index', 0)} indices · {kind_counts.get('sector', 0)} sectors · "
        f"{kind_counts.get('theme', 0)} themes"
    )
    replacements = {
        "__PALETTE_CSS__": palette_css,
        "__PALETTE_JSON__": json.dumps(palette_json),
        "__ECHARTS_JS__": echarts_js,
        "__PAYLOAD_JSON__": payload_json,
        "__GEN_DATE__": gen_date,
        "__SNAP_DATE__": snap_date,
        "__NODE_COUNT__": str(len(payload_nodes)),
        "__EDGE_COUNT__": str(len(payload_edges)),
        "__KIND_COUNTS__": kind_counts_text,
    }
    html_text = _HTML_TEMPLATE
    for token, value in replacements.items():
        html_text = html_text.replace(token, value)
    leftover = [t for t in replacements if t in html_text]
    if leftover:
        raise RuntimeError(f"unreplaced HTML tokens remain: {leftover}")

    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / "index.html"
    out_path.write_text(html_text, encoding="utf-8")
    return out_path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out-dir", default=None, help="output dir (default: reports/NSE_CONNECTIONS/)")
    ap.add_argument("--min-shared", type=int, default=1)
    ap.add_argument("--base-url", default=DEFAULT_BASE_URL)
    ap.add_argument("--html", action="store_true", help="also write the single-file interactive report (index.html) from the graph just built")
    ap.add_argument("--html-only", action="store_true", help="regenerate index.html from the existing graph.json in --out-dir (no API calls)")
    args = ap.parse_args()
    if args.min_shared < 1:
        ap.error("--min-shared must be >= 1")
    out_dir = Path(args.out_dir) if args.out_dir else ROOT / "reports" / "NSE_CONNECTIONS"
    if args.html_only:
        graph_path = out_dir / "graph.json"
        if not graph_path.is_file():
            print(f"--html-only: no graph.json at {graph_path}; aborting")
            return 1
        graph_data = json.loads(graph_path.read_text(encoding="utf-8"))
        html_path = write_html(graph_data, out_dir)
        print(f"wrote {html_path} ({html_path.stat().st_size} bytes) from {graph_path}")
        return 0
    base = args.base_url.rstrip("/")
    failures: list[dict] = []

    status, health = req(base, "GET", "/health", timeout=10)
    print(f"health status={status} {'ok' if isinstance(health, dict) and health.get('status') == 'ok' else ''}")

    password = os.environ.get("QA_TEST_PASSWORD") or os.environ.get("QA_PASSWORD") or "qa123"
    email = os.environ.get("QA_EMAIL", "qa@test.com")
    status, login = req(base, "POST", "/api/auth/login", body={"email": email, "password": password}, timeout=30)
    token = None
    if isinstance(login, dict):
        token = login.get("access_token")
        if not token and isinstance(login.get("detail"), dict):
            token = login["detail"].get("access_token")
    print(f"login status={status} token_present={bool(token)}")
    if not token:
        print("login failed; aborting (no token printed)")
        return 1

    status, snap = req(base, "GET", "/api/market/snapshot?universe=all_equity&limit=4000", token=token, timeout=180)
    rows = snap.get("rows") if isinstance(snap, dict) else None
    if status != 200 or not isinstance(rows, list) or not rows:
        print(f"snapshot failed status={status}; aborting")
        return 1

    snapshot: dict[str, dict] = {}
    etf_rows = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        is_etf = row.get("etf") is True
        etf_rows += int(is_etf)
        if is_etf:
            continue
        sym = norm(row.get("symbol"))
        if not sym or sym in snapshot:
            continue
        sector = row.get("sector")
        snapshot[sym] = {
            "sector": str(sector).strip() if isinstance(sector, str) and str(sector).strip() else None,
            "mcap": mcap_of(row),
        }
    snapshot_syms = set(snapshot)

    def resolve_member(symbol: object) -> str:
        raw = norm(symbol)
        if not raw or raw in snapshot_syms:
            return raw
        resolved = ALIASES.get(raw, raw)
        return resolved if resolved in snapshot_syms else raw

    sector_syms: dict[str, set[str]] = defaultdict(set)
    for sym, info in snapshot.items():
        if info["sector"]:
            sector_syms[info["sector"]].add(sym)
    sector_names = sorted(sector_syms)

    index_defs = load_index_defs()
    theme_slugs = load_theme_slugs()

    member_sets: dict[tuple[str, str], set[str]] = {}
    labels: dict[tuple[str, str], str] = {}
    notes: dict[tuple[str, str], str] = {}

    for entry in index_defs:
        idx = str(entry.get("id") or "")
        if not idx:
            continue
        labels[("index", idx)] = str(entry.get("label") or idx)
        status, body = req(base, "GET", f"/api/chart-patterns/index/{idx}/members", token=token, timeout=90)
        time.sleep(PACING_SEC)
        if status == 200 and isinstance(body, dict):
            member_sets[("index", idx)] = {resolve_member(s) for s in (body.get("symbols") or []) if norm(s)}
            if body.get("label"):
                labels[("index", idx)] = str(body["label"])
            if body.get("note"):
                notes[("index", idx)] = str(body["note"])
        else:
            member_sets[("index", idx)] = set()
            failures.append({"kind": "index", "id": idx, "status": status, "error": str(body)[:200]})

    for name in sector_names:
        member_sets[("sector", name)] = set(sector_syms[name])
        labels[("sector", name)] = name

    for slug in theme_slugs:
        status, body = req(base, "GET", f"/api/sector/themes/{slug}", token=token)
        time.sleep(PACING_SEC)
        theme = body.get("theme") if isinstance(body, dict) else None
        labels[("theme", slug)] = str(theme.get("name")) if isinstance(theme, dict) and theme.get("name") else slug
        if status == 200 and isinstance(body, dict):
            member_sets[("theme", slug)] = {resolve_member(s) for s in (body.get("constituents") or []) if norm(s)}
        else:
            member_sets[("theme", slug)] = set()
            failures.append({"kind": "theme", "id": slug, "status": status, "error": str(body)[:200]})

    def node_dict(kind: str, nid: str) -> dict:
        members = member_sets.get((kind, nid), set())
        in_snap = members & snapshot_syms
        mcap_vals = [snapshot[s]["mcap"] for s in in_snap if snapshot[s]["mcap"] is not None]
        node = {
            "id": nid,
            "label": labels.get((kind, nid), nid),
            "kind": kind,
            "members_count": len(members),
            "in_snapshot_count": len(in_snap),
            "mcap_cr": round(sum(mcap_vals), 2),
            "mcap_coverage": round(len(mcap_vals) / len(in_snap), 4) if in_snap else 0.0,
            "empty": len(members) == 0,
        }
        if (kind, nid) in notes:
            node["note"] = notes[(kind, nid)]
        return node

    nodes: list[dict] = []
    for entry in index_defs:
        idx = str(entry.get("id") or "")
        if idx:
            nodes.append(node_dict("index", idx))
    nodes += [node_dict("sector", name) for name in sector_names]
    nodes += [node_dict("theme", slug) for slug in theme_slugs]

    by_kind: dict[str, list[str]] = {
        "index": [str(e.get("id")) for e in index_defs if e.get("id")],
        "sector": sector_names,
        "theme": theme_slugs,
    }
    edges: list[dict] = []
    pair_counts: Counter[str] = Counter()
    for kind_a, kind_b in (("index", "sector"), ("index", "theme"), ("sector", "theme")):
        pair = f"{kind_a}-{kind_b}"
        for a in by_kind[kind_a]:
            set_a = member_sets.get((kind_a, a), set())
            if not set_a:
                continue
            for b in by_kind[kind_b]:
                set_b = member_sets.get((kind_b, b), set())
                if not set_b:
                    continue
                raw_shared = set_a & set_b
                shared = raw_shared & snapshot_syms
                if len(shared) < args.min_shared:
                    continue
                ranked = sorted(shared, key=lambda s: (-(snapshot[s]["mcap"] or -1.0), s))
                mcap_vals = [snapshot[s]["mcap"] for s in shared if snapshot[s]["mcap"] is not None]
                edges.append({
                    "source": a,
                    "target": b,
                    "pair": pair,
                    "shared_symbols": len(shared),
                    "shared_raw": len(raw_shared),
                    "shared_mcap_cr": round(sum(mcap_vals), 2),
                    "shared_mcap_coverage": round(len(mcap_vals) / len(shared), 4) if shared else 0.0,
                    "top_symbols": ranked[:10],
                })
                pair_counts[pair] += 1

    equity_with_sector = sum(1 for v in snapshot.values() if v["sector"])
    equity_with_mcap = sum(1 for v in snapshot.values() if v["mcap"] is not None)
    idx_members = [member_sets[("index", i)] for i in by_kind["index"]]
    theme_members = [member_sets[("theme", s)] for s in theme_slugs]
    idx_total = sum(len(s) for s in idx_members)
    idx_in = sum(len(s & snapshot_syms) for s in idx_members)
    theme_total = sum(len(s) for s in theme_members)
    theme_in = sum(len(s & snapshot_syms) for s in theme_members)
    coverage = {
        "snapshot_rows": len(rows),
        "snapshot_total": snap.get("total") if isinstance(snap, dict) else None,
        "snapshot_as_of": snap.get("as_of") if isinstance(snap, dict) else None,
        "snapshot_stale": snap.get("stale") if isinstance(snap, dict) else None,
        "equity_rows": len(snapshot),
        "etf_rows_excluded": etf_rows,
        "equity_with_sector": equity_with_sector,
        "equity_sector_coverage_pct": round(100 * equity_with_sector / len(snapshot), 2) if snapshot else 0.0,
        "equity_with_mcap": equity_with_mcap,
        "equity_mcap_coverage_pct": round(100 * equity_with_mcap / len(snapshot), 2) if snapshot else 0.0,
        "index_members_total": idx_total,
        "index_members_in_snapshot": idx_in,
        "index_members_in_snapshot_pct": round(100 * idx_in / idx_total, 2) if idx_total else 0.0,
        "theme_members_total": theme_total,
        "theme_members_in_snapshot": theme_in,
        "theme_members_in_snapshot_pct": round(100 * theme_in / theme_total, 2) if theme_total else 0.0,
        "sectors": len(sector_names),
    }

    graph = {
        "meta": {
            "generated_at": datetime.now(IST).isoformat(),
            "min_shared": args.min_shared,
            "sources": {
                "base_url": base,
                "snapshot": "/api/market/snapshot?universe=all_equity&limit=4000",
                "indices": "/api/chart-patterns/index/{id}/members",
                "index_ids_source": "chart_patterns/indices.py INDIAN_INDICES",
                "themes": "/api/sector/themes/{slug}",
                "theme_slugs_source": "data/themes.json (slugs only)",
            },
            "coverage": coverage,
            "failures": failures,
            "notes": [
                "No intra-kind edges; sector-sector is structurally 0 (single-valued sector).",
                "Edges require shared symbols in the equity (etf!=true) snapshot; mcap sums skip null mcap.",
                "INDIAVIX has no constituent stocks by design (empty node).",
            ],
        },
        "nodes": nodes,
        "edges": edges,
    }

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "graph.json").write_text(json.dumps(graph, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    with (out_dir / "nodes.csv").open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=["id", "label", "kind", "members_count", "in_snapshot_count", "mcap_cr", "mcap_coverage", "empty"])
        writer.writeheader()
        for node in nodes:
            writer.writerow({k: node.get(k, "") for k in writer.fieldnames})
    with (out_dir / "edges.csv").open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=["source", "target", "pair", "shared_symbols", "shared_raw", "shared_mcap_cr", "shared_mcap_coverage", "top_symbols"])
        writer.writeheader()
        for edge in edges:
            row = dict(edge)
            row["top_symbols"] = ";".join(edge["top_symbols"])
            writer.writerow(row)

    if args.html:
        html_path = write_html(graph, out_dir)
        print(f"wrote {html_path} ({html_path.stat().st_size} bytes)")

    connected = {e["source"] for e in edges} | {e["target"] for e in edges}
    isolated = [f"{n['kind']}:{n['id']}" for n in nodes if n["id"] not in connected]
    print(f"snapshot rows={len(rows)} equity={len(snapshot)} etf_excluded={etf_rows} as_of={snap.get('as_of') if isinstance(snap, dict) else None}")
    print(f"coverage equity_sector={coverage['equity_sector_coverage_pct']}% equity_mcap={coverage['equity_mcap_coverage_pct']}% index_in_snapshot={coverage['index_members_in_snapshot_pct']}% theme_in_snapshot={coverage['theme_members_in_snapshot_pct']}%")
    print(f"nodes total={len(nodes)} index={len(by_kind['index'])} sector={len(sector_names)} theme={len(theme_slugs)}")
    for pair in ("index-sector", "index-theme", "sector-theme"):
        kind_a, kind_b = pair.split("-")
        possible = len(by_kind[kind_a]) * len(by_kind[kind_b])
        print(f"edges {pair}={pair_counts.get(pair, 0)}/{possible}")
    print(f"edges total={len(edges)}")
    print("top10 edges by shared_mcap_cr:")
    for edge in sorted(edges, key=lambda e: -e["shared_mcap_cr"])[:10]:
        print(f"  {edge['source']} -> {edge['target']} ({edge['pair']}) shared={edge['shared_symbols']} mcap_cr={edge['shared_mcap_cr']} top={','.join(edge['top_symbols'][:3])}")
    print(f"failures={len(failures)}")
    for failure in failures:
        print(f"  {failure['kind']} {failure['id']} status={failure['status']} error={failure['error']}")
    print(f"isolated nodes ({len(isolated)}): {', '.join(isolated) if isolated else 'none'}")
    print(f"wrote {out_dir / 'graph.json'} {out_dir / 'nodes.csv'} {out_dir / 'edges.csv'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
