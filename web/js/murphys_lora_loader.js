import { app } from "../../scripts/app.js";

// ============ Murphys 实时 LoRA 加载器 · 前端 ============
// 面板自绘（rgthree Power Lora Loader 同款机制：type=custom widget + draw + mouse 命中区分发）；
// 行状态序列化进 lora_panel 额外输入（随 API prompt 导出为 JSON 字符串）。注意：comfy 执行器只把声明在
// Python INPUT_TYPES 里的输入传给节点函数，未声明的额外输入会被静默丢弃——lora_panel 因此必须声明（optional STRING）。
// 列表超高滚动而非撑大节点：computeSize 随节点尺寸自适应，行区域 clip + 滚轮/滚动条拖拽。

const NODE_TYPE = "MurphysRealtimeLoraLoader";
const PANEL_NAME = "lora_panel";
const FOLDER_WIDGET = "文件夹";
const TRIGGER_WIDGET = "触发词";
const CLEAR_WIDGET = "清除触发词换行";
const BTN_ROW_H = 26;
const ROW_H = 24;
const HEADER_H = 30;
const STATUS_H = 20;
const MIN_ROWS = 2;
const MAX_ROWS = 80;
const STRENGTH_MIN = -5;
const STRENGTH_MAX = 5;
const STRENGTH_STEP = 0.05;
const DRAG_SENSITIVITY = 0.01;
const DEF_W = 440;
const DEF_H = 600;

// ============ 工具 ============
function gw(node, name) { return (node.widgets || []).find((w) => w.name === name); }
function findPanel(node) { return gw(node, PANEL_NAME); }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function clampStrength(v) {
  if (!Number.isFinite(v)) return 1;
  return Math.round(clamp(v, STRENGTH_MIN, STRENGTH_MAX) * 100) / 100;
}
function setWidgetValue(node, w, v) {
  if (!w) return;
  w.value = v;
  if (typeof w.callback === "function") { try { w.callback(v); } catch (_) {} }
  const i = node.widgets.indexOf(w);
  if (i >= 0 && Array.isArray(node.widgets_values)) node.widgets_values[i] = v;
}
function setDirty(node) {
  try { app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true); } catch (_) {}
  try { node && node.setDirtyCanvas && node.setDirtyCanvas(true, true); } catch (_) {}
}
async function postJSON(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  let j = {};
  try { j = await r.json(); } catch (_) {}
  if (!r.ok || j.ok === false) throw new Error(j.error || ("HTTP " + r.status));
  return j;
}
function fitString(ctx, text, maxW) {
  if (maxW <= 10) return "";
  let t = String(text == null ? "" : text);
  if (ctx.measureText(t).width <= maxW) return t;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
  return t + "…";
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") { ctx.roundRect(x, y, w, h, r); return; }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function themeColor(name, fallback) {
  try { if (typeof LiteGraph !== "undefined" && LiteGraph[name]) return LiteGraph[name]; } catch (_) {}
  return fallback;
}
function drawToggle(ctx, x, y, w, h, on, enabled) {
  ctx.save();
  ctx.globalAlpha = enabled === false ? 0.4 : 1;
  ctx.fillStyle = on ? "#4c8f5b" : "#3a3a42";
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fill();
  ctx.strokeStyle = on ? "#6fbf82" : "#55555e";
  ctx.lineWidth = 1;
  ctx.stroke();
  const knobX = on ? x + w - h / 2 - 1 : x + h / 2 + 1;
  ctx.fillStyle = "#e8e8e8";
  ctx.beginPath();
  ctx.arc(knobX, y + h / 2, h / 2 - 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
function drawStepperBox(ctx, x, y, w, h, text, active) {
  ctx.save();
  ctx.fillStyle = active ? "#3c3c46" : "#31313a";
  roundRect(ctx, x, y, w, h, 3);
  ctx.fill();
  ctx.strokeStyle = "#4a4a55";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#ddd";
  ctx.font = "11px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(fitString(ctx, text, w - 4), x + w / 2, y + h / 2 + 0.5);
  ctx.restore();
}
function drawInfoIcon(ctx, cx, cy, rad, active) {
  ctx.save();
  ctx.strokeStyle = active ? "#9ab8e8" : "#77777f";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = active ? "#9ab8e8" : "#99999f";
  ctx.font = "bold 10px serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("i", cx, cy + 0.5);
  ctx.restore();
}
function toggleAll(panel) {
  const rows = panel.rows;
  if (!rows.length) return;
  const allOn = rows.every((r) => r.on !== false);
  for (const r of rows) r.on = !allOn;
  setDirty(panel._node);
}

// ============ 按钮行 widget（自绘：两个控件共享一行，省纵向空间；toggle 项绑定 this.value 并按布尔序列化） ============
class ButtonRowWidget {
  constructor(node, name, items) {
    this._node = node;
    this.name = name;
    this.type = "custom";
    this.options = {};
    this._items = items; // [{label, action} 按钮 | {kind:"toggle", label} 开关]
    this._value = false;
    this.hover = -1;
    this._hit = null;
  }
  get value() { return this._value; }
  set value(v) { this._value = !!v; setDirty(this._node); }
  serializeValue() { return this._items.some((it) => it.kind === "toggle") ? !!this._value : ""; }
  computeLayoutSize() { return { minHeight: BTN_ROW_H, maxHeight: BTN_ROW_H, minWidth: 0, maxWidth: 1000000 }; }
  draw(ctx, node, width, posY) {
    const items = this._items;
    const ch = this.computedHeight || BTN_ROW_H;
    const h = clamp(ch, BTN_ROW_H, BTN_ROW_H + 10);
    const y = posY + Math.max(0, (ch - h) / 2);
    const txtColor = themeColor("WIDGET_TEXT_COLOR", "#ddd");
    ctx.save();
    ctx.font = "12px sans-serif";
    ctx.textBaseline = "middle";
    const pad = 8, gap = 8;
    const total = Math.max(40, width - pad * 2);
    const widths = [];
    let used = 0;
    for (const it of items) {
      if (it.kind === "toggle") {
        let lw = ctx.measureText(it.label).width + 4;
        lw = Math.min(lw, Math.max(60, total * 0.55));
        widths.push(28 + 8 + lw);
        used += widths[widths.length - 1];
      } else { widths.push(0); }
    }
    const nBtn = items.filter((it) => it.kind !== "toggle").length;
    const btnW = nBtn ? Math.max(44, (total - gap * (items.length - 1) - used) / nBtn) : 0;
    this._hit = [];
    let x = pad;
    items.forEach((it, i) => {
      const w = it.kind === "toggle" ? widths[i] : btnW;
      const hovered = this.hover === i;
      if (it.kind === "toggle") {
        const tg = { x: x, y: y + (h - 16) / 2, w: 28, h: 16 };
        drawToggle(ctx, tg.x, tg.y, tg.w, tg.h, !!this._value, true);
        ctx.fillStyle = txtColor;
        ctx.textAlign = "left";
        ctx.fillText(fitString(ctx, it.label, Math.max(10, w - 36)), tg.x + tg.w + 8, y + h / 2);
      } else {
        ctx.fillStyle = hovered ? "#3c3c46" : "#2e2e38";
        roundRect(ctx, x, y, w, h, 5);
        ctx.fill();
        ctx.strokeStyle = hovered ? "#5a5a68" : "#45454f";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#ddd";
        ctx.textAlign = "center";
        ctx.fillText(fitString(ctx, it.label, w - 10), x + w / 2, y + h / 2 + 0.5);
      }
      this._hit.push([x - 2, y - 2, w + 4, h + 4]);
      x += w + gap;
    });
    ctx.restore();
  }
  mouse(event, pos) {
    const H = this._hit;
    if (!H || !H.length) return false;
    const inR = (r) => pos[0] >= r[0] && pos[0] <= r[0] + r[2] && pos[1] >= r[1] && pos[1] <= r[1] + r[3];
    if (event.type !== "pointermove" && event.type !== "pointerdown") return false;
    let i = -1;
    for (let k = 0; k < H.length; k++) if (inR(H[k])) { i = k; break; }
    if (event.type === "pointermove") {
      if (i !== this.hover) { this.hover = i; setDirty(this._node); }
      return false;
    }
    if (i >= 0) {
      const it = this._items[i];
      if (it.kind === "toggle") { this._value = !this._value; setDirty(this._node); }
      else if (typeof it.action === "function") it.action();
      return true;
    }
    return false;
  }
}

// ============ 面板 widget（自绘：总开关 + 可滚动列表 + 状态行） ============
class LoraPanelWidget {
  constructor(node) {
    this._node = node;
    this.name = PANEL_NAME;
    this.type = "custom";
    this.options = {};
    this.y = 0;
    this.last_y = 0;
    this.disabled = false;
    this._value = { rows: [] };
    this.scroll = 0;
    this.status = "";
    this.statusBad = false;
    this.busy = false;
    this.hover = -1;
    this.hoverPart = "";
    this.drag = null;
    this._down = null;
    this._hit = null;
    this._lastH = 0;
  }
  get rows() { const r = this._value && this._value.rows; return Array.isArray(r) ? r : []; }
  set value(v) {
    if (!v || typeof v !== "object" || !Array.isArray(v.rows)) v = { rows: [] };
    this._value = {
      rows: v.rows
        .filter((r) => r && typeof r === "object")
        .map((r) => ({
          name: String(r.name != null ? r.name : (r.rel || "未命名")),
          rel: String(r.rel != null ? r.rel : ""),
          path: String(r.path != null ? r.path : ""),
          on: r.on !== false,
          strength: clampStrength(Number(r.strength)),
        })),
    };
    this.scroll = clamp(this.scroll, 0, this.maxScroll());
  }
  get value() { return this._value; }
  // JSON 字符串序列化：lora_panel 声明为 STRING 后，comfy 校验器会对字面量做 str(val) 强转，
  // 对象会变成 Python repr（json 不可解析）——统一走 JSON 字符串，后端 json.loads 还原
  serializeValue(node, index) {
    return JSON.stringify({
      rows: this.rows.map((r) => ({ name: r.name, rel: r.rel, path: r.path, on: r.on !== false, strength: r.strength })),
    });
  }
  // 状态行只在有内容/处理中时占高；空闲时列表延伸到底部槽底，消除列表下方的空档
  _statusH() { return this.status || this.busy ? STATUS_H : 0; }
  _listH() {
    const base = this._lastH || (HEADER_H + MIN_ROWS * ROW_H + STATUS_H);
    return Math.max(ROW_H, base - HEADER_H - 8 - this._statusH());
  }
  maxScroll() { return Math.max(0, this.rows.length * ROW_H - this._listH()); }
  scrollBy(delta) {
    const m = this.maxScroll();
    if (m <= 0) return;
    this.scroll = clamp(this.scroll + delta, 0, m);
    setDirty(this._node);
  }
  // 滚轮步长：按当前可见行数算（可见行的 1/4，夹在 1-8 行）——节点缩小时步长同步变小，不会跳过模型
  wheelStepPx(listH) {
    const visible = Math.max(1, Math.floor((listH || this._listH()) / ROW_H));
    return clamp(Math.ceil(visible / 4), 1, 8) * ROW_H;
  }
  setStatus(msg, bad) {
    this.status = String(msg == null ? "" : msg);
    this.statusBad = !!bad;
    setDirty(this._node);
  }
  _stepStrength(i, dir) {
    const r = this.rows[i];
    if (!r) return;
    r.strength = clampStrength((Number(r.strength) || 0) + dir * STRENGTH_STEP);
    setDirty(this._node);
  }
  _rowAt(pos) {
    const H = this._hit;
    if (!H || !H.list) return -1;
    if (pos[1] < H.list.y || pos[1] > H.list.y + H.list.h) return -1;
    const i = Math.floor((this.scroll + pos[1] - H.list.y) / ROW_H);
    return i >= 0 && i < this.rows.length ? i : -1;
  }
  computeLayoutSize() {
    // 弹性布局：前端 _arrangeWidgets/distributeSpace 分配节点剩余空间；
    // 节点最小尺寸只累计 minHeight（列表内容不撑大节点），maxHeight 防止挤占触发词框。
    const minH = HEADER_H + MIN_ROWS * ROW_H + STATUS_H + 10;
    const maxH = HEADER_H + 20 * ROW_H + STATUS_H + 10;
    return { minHeight: minH, minWidth: 240, maxHeight: maxH, maxWidth: 1000000 };
  }
  draw(ctx, node, width, posY, height) {
    // 画布绘制通道给 draw 的 height 实参恒为 NODE_WIDGET_HEIGHT(20)；真实高度取布局分配的 computedHeight（KnobWidget 同款做法）
    const H = this.computedHeight > 24 ? this.computedHeight : Math.max(height || 0, HEADER_H + MIN_ROWS * ROW_H + STATUS_H + 10);
    this._lastH = H;
    const rows = this.rows;
    const onCount = rows.filter((r) => r.on !== false).length;
    const txtColor = themeColor("WIDGET_TEXT_COLOR", "#ddd");
    const secColor = themeColor("WIDGET_SECONDARY_TEXT_COLOR", "#888");
    ctx.save();
    ctx.font = "12px sans-serif";
    ctx.textBaseline = "middle";
    const hy = posY + 2;
    const tg = { x: 12, y: hy + (HEADER_H - 16) / 2, w: 28, h: 16 };
    drawToggle(ctx, tg.x, tg.y, tg.w, tg.h, onCount > 0, rows.length > 0);
    ctx.fillStyle = txtColor;
    ctx.textAlign = "left";
    ctx.fillText(rows.length ? onCount + "/" + rows.length + " 启用（点开关全开/全关）" : "总开关（拉取列表后可用）", tg.x + tg.w + 8, tg.y + tg.h / 2);
    this._hit = {
      header: { toggle: [tg.x - 4, tg.y - 5, tg.w + 8, tg.h + 10] },
      list: { x: 8, y: hy + HEADER_H + 2, w: Math.max(40, width - 18), h: Math.max(ROW_H, H - HEADER_H - 8 - this._statusH()) },
      rows: [],
      scrollbar: null,
    };
    const Lst = this._hit.list;
    ctx.save();
    ctx.beginPath();
    ctx.rect(Lst.x, Lst.y, Lst.w, Lst.h);
    ctx.clip();
    if (!rows.length) {
      ctx.fillStyle = secColor;
      ctx.textAlign = "center";
      ctx.fillText(this.busy ? "扫描中…" : "尚未拉取 — 填好「文件夹」后点「🔄 拉取列表」", Lst.x + Lst.w / 2, Lst.y + Lst.h / 2);
    } else {
      const i0 = Math.max(0, Math.floor(this.scroll / ROW_H));
      const i1 = Math.min(rows.length, i0 + Math.ceil(Lst.h / ROW_H) + 1);
      for (let i = i0; i < i1; i++) {
        const y = Lst.y + (i * ROW_H - this.scroll);
        this._drawRow(ctx, width, i, rows[i], y, Lst, txtColor);
      }
    }
    ctx.restore();
    const total = rows.length * ROW_H;
    if (total > Lst.h + 1) {
      const trackX = Lst.x + Lst.w - 4;
      const thumbH = Math.max(18, (Lst.h / total) * Lst.h);
      const thumbY = Lst.y + (this.scroll / Math.max(1, total - Lst.h)) * (Lst.h - thumbH);
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      roundRect(ctx, trackX, Lst.y, 5, Lst.h, 2.5);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      roundRect(ctx, trackX, thumbY, 5, thumbH, 2.5);
      ctx.fill();
      this._hit.scrollbar = { thumb: [trackX - 4, thumbY - 4, 13, thumbH + 8] };
    }
    const sy = posY + H - STATUS_H;
    if (this.status || this.busy) {
      ctx.fillStyle = this.statusBad ? "#e08585" : secColor;
      ctx.font = "11px sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(fitString(ctx, this.status || "处理中…", width - 24), 12, sy + STATUS_H / 2);
    }
    ctx.restore();
  }
  _drawRow(ctx, width, i, r, y, Lst, txtColor) {
    const hovered = this.hover === i;
    const on = r.on !== false;
    const midY = y + ROW_H / 2;
    ctx.fillStyle = hovered ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.035)";
    roundRect(ctx, Lst.x + 2, y + 1, Lst.w - 4, ROW_H - 2, 4);
    ctx.fill();
    const tw = { x: Lst.x + 8, y: midY - 7, w: 24, h: 14 };
    drawToggle(ctx, tw.x, tw.y, tw.w, tw.h, on, true);
    const infoW = 18, stepW = 17, valW = 38;
    const right = Lst.x + Lst.w - 8;
    const infoX = right - infoW;
    const plusX = infoX - 3 - stepW;
    const valX = plusX - 3 - valW;
    const minusX = valX - 3 - stepW;
    drawStepperBox(ctx, minusX, midY - 8, stepW, 16, "−", hovered);
    drawStepperBox(ctx, valX, midY - 8, valW, 16, String(r.strength != null ? r.strength : 1), hovered);
    drawStepperBox(ctx, plusX, midY - 8, stepW, 16, "+", hovered);
    drawInfoIcon(ctx, infoX + infoW / 2, midY, 7, hovered);
    const nameX = tw.x + tw.w + 8;
    const nameW = minusX - 6 - nameX;
    ctx.save();
    ctx.globalAlpha = on ? 1 : 0.45;
    ctx.fillStyle = txtColor;
    ctx.font = "12px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(fitString(ctx, r.name, nameW), nameX, midY);
    ctx.restore();
    this._hit.rows[i] = {
      y: y,
      toggle: [tw.x - 3, tw.y - 4, tw.w + 6, tw.h + 8],
      name: [nameX, y + 1, Math.max(nameW, 10), ROW_H - 2],
      minus: [minusX, midY - 9, stepW, 18],
      val: [valX, midY - 9, valW, 18],
      plus: [plusX, midY - 9, stepW, 18],
      info: [infoX - 3, midY - 9, infoW + 6, 18],
    };
  }
  mouse(event, pos, node) {
    const H = this._hit;
    if (!H) return false;
    const inR = (r) => !!r && pos[0] >= r[0] && pos[0] <= r[0] + r[2] && pos[1] >= r[1] && pos[1] <= r[1] + r[3];
    const partAt = (i) => {
      const hr = H.rows[i];
      if (!hr) return "";
      return inR(hr.toggle) ? "toggle" : inR(hr.minus) ? "minus" : inR(hr.plus) ? "plus" : inR(hr.val) ? "val" : inR(hr.info) ? "info" : inR(hr.name) ? "name" : "";
    };
    if (event.type === "pointerdown") {
      this._down = { pos: [pos[0], pos[1]], row: -1, part: "" };
      if (inR(H.header.toggle)) { toggleAll(this); this._down = null; return true; }
      const i = this._rowAt(pos);
      if (i >= 0) {
        const part = partAt(i);
        this._down.row = i;
        this._down.part = part;
        if (part === "toggle") {
          const r = this.rows[i];
          if (r) { r.on = !r.on; setDirty(this._node); }
          this._down = null;
          return true;
        }
        if (part === "minus" || part === "plus") {
          this._stepStrength(i, part === "minus" ? -1 : 1);
          this._down = null;
          return true;
        }
        if (part === "val") {
          const r = this.rows[i] || {};
          this.drag = { kind: "strength", row: i, startX: pos[0], startVal: Number(r.strength) || 1, moved: false };
          return true;
        }
        return true;
      }
      if (H.scrollbar && inR(H.scrollbar.thumb)) {
        this.drag = { kind: "scroll", startY: pos[1], startScroll: this.scroll, trackH: H.list.h, total: this.rows.length * ROW_H };
        return true;
      }
      return false;
    }
    if (event.type === "pointermove") {
      if (this.drag) {
        if (this.drag.kind === "strength") {
          const dx = pos[0] - this.drag.startX;
          if (Math.abs(dx) > 2) this.drag.moved = true;
          const r = this.rows[this.drag.row];
          if (r) { r.strength = clampStrength(this.drag.startVal + dx * DRAG_SENSITIVITY); setDirty(this._node); }
        } else if (this.drag.kind === "scroll") {
          const dy = pos[1] - this.drag.startY;
          const ratio = this.drag.total / Math.max(this.drag.trackH, 1);
          this.scroll = clamp(this.drag.startScroll + dy * ratio, 0, this.maxScroll());
          setDirty(this._node);
        }
        return true;
      }
      const i = this._rowAt(pos);
      const part = i >= 0 ? partAt(i) : "";
      if (i !== this.hover || part !== this.hoverPart) {
        this.hover = i;
        this.hoverPart = part;
        setDirty(this._node);
      }
      return false;
    }
    if (event.type === "pointerup") {
      const down = this._down;
      this._down = null;
      if (this.drag) {
        const d = this.drag;
        this.drag = null;
        if (d.kind === "strength" && !d.moved) {
          const r = this.rows[d.row];
          if (r && app.canvas && typeof app.canvas.prompt === "function") {
            app.canvas.prompt("LoRA 强度", r.strength, (v) => { r.strength = clampStrength(Number(v)); setDirty(this._node); }, event);
          }
        }
        return true;
      }
      if (down && (down.part === "name" || down.part === "info") && down.row >= 0) {
        if (this._rowAt(pos) === down.row) {
          const r = this.rows[down.row];
          if (r) {
            if (!r.path) this.setStatus("该条目缺少路径 — 请重新拉取列表", true);
            else showCivitaiDialog(r);
          }
        }
        return true;
      }
      return false;
    }
    return false;
  }
}

// ============ C 站信息弹窗（DOM 覆盖层，居中模态） ============
let _dialogEsc = null;
function closeDialog(overlay) {
  try { overlay.remove(); } catch (_) {}
  if (_dialogEsc) { document.removeEventListener("keydown", _dialogEsc); _dialogEsc = null; }
}
function appendLocalWords(body, local) {
  const lw = (local && local.words) || [];
  if (!lw.length) return;
  const wrap = document.createElement("div");
  wrap.style.cssText = "margin-bottom:8px;";
  const lab = document.createElement("div");
  lab.style.cssText = "color:#888;margin-bottom:4px;";
  lab.textContent = "触发词（本地元数据，点击复制）：";
  wrap.appendChild(lab);
  const words = document.createElement("div");
  words.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;";
  for (const w of lw) {
    const chip = document.createElement("span");
    chip.style.cssText = "background:#2e2e38;border:1px solid #45454f;border-radius:10px;padding:1px 9px;cursor:pointer;";
    chip.textContent = w;
    chip.onclick = () => {
      if (navigator.clipboard) navigator.clipboard.writeText(w);
      chip.textContent = "✓ " + w;
      setTimeout(() => { chip.textContent = w; }, 900);
    };
    words.appendChild(chip);
  }
  wrap.appendChild(words);
  body.appendChild(wrap);
}
function showCivitaiDialog(row) {
  const overlay = document.createElement("div");
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:100000;display:flex;align-items:center;justify-content:center;";
  const box = document.createElement("div");
  box.style.cssText = "width:min(960px,94vw);max-height:84vh;overflow:auto;background:#232329;color:#ddd;border:1px solid #45454f;border-radius:10px;padding:16px 18px;font:13px/1.55 system-ui,'Microsoft YaHei',sans-serif;position:relative;";
  const closeBtn = document.createElement("button");
  closeBtn.textContent = "✕";
  closeBtn.style.cssText = "position:absolute;top:8px;right:10px;background:none;border:none;color:#999;font-size:16px;cursor:pointer;";
  closeBtn.onclick = () => closeDialog(overlay);
  box.appendChild(closeBtn);
  const title = document.createElement("div");
  title.style.cssText = "font-size:15px;font-weight:600;margin-bottom:6px;padding-right:24px;";
  title.textContent = row.name || "LoRA";
  box.appendChild(title);
  const body = document.createElement("div");
  body.style.cssText = "color:#999;";
  body.textContent = "正在查询 C 站…（首次需计算文件 sha256，大文件稍慢）";
  box.appendChild(body);
  overlay.appendChild(box);
  _dialogEsc = (e) => { if (e.key === "Escape") closeDialog(overlay); };
  document.addEventListener("keydown", _dialogEsc);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) closeDialog(overlay); });
  document.body.appendChild(overlay);
  const el = (tag, css, text) => {
    const d = document.createElement(tag);
    if (css) d.style.cssText = css;
    if (text != null) d.textContent = text;
    return d;
  };
  postJSON("/murphyslora/civitai", { path: row.path })
    .then((j) => {
      body.textContent = "";
      const info = (j && j.info) || {};
      const local = info.local || {};
      if (!info.found) {
        body.appendChild(el("div", "color:#e0a0a0;margin:6px 0;", info.error ? "C 站查询失败：" + info.error : "未在 Civitai 找到（按文件 sha256 查询），下面展示本地元数据。"));
        const lm = [];
        if (local.author) lm.push("作者：" + local.author);
        if (local.baseModel) lm.push("底模：" + local.baseModel);
        if (local.outputName) lm.push("输出名：" + local.outputName);
        if (lm.length) body.appendChild(el("div", "color:#9ab8e8;margin-bottom:8px;", lm.join(" · ")));
        appendLocalWords(body, local);
        if (!(local.words || []).length && !lm.length) body.appendChild(el("div", "color:#888;", "C 站与本地元数据均无信息。"));
        return;
      }
      const meta = [];
      if (info.creator) meta.push("作者：" + info.creator);
      if (info.baseModel) meta.push("底模：" + info.baseModel);
      if (info.downloadCount != null) meta.push("⬇ " + info.downloadCount);
      if (info.rating != null) meta.push("★ " + Number(info.rating).toFixed(2) + (info.ratingCount != null ? "（" + info.ratingCount + " 人评分）" : ""));
      if (info.versionName) meta.push("版本：" + info.versionName);
      if (meta.length) body.appendChild(el("div", "color:#9ab8e8;margin-bottom:8px;", meta.join(" · ")));
      if ((info.images || []).length) {
        const grid = el("div", "display:flex;gap:8px;overflow-x:auto;margin-bottom:10px;padding-bottom:6px;");
        for (const u of info.images) {
          const img = document.createElement("img");
          img.src = u;
          img.loading = "lazy";
          img.style.cssText = "height:360px;width:auto;flex:0 0 auto;border-radius:6px;cursor:pointer;border:1px solid #3a3a44;";
          img.title = "点击打开原图";
          img.onclick = () => window.open(u, "_blank");
          grid.appendChild(img);
        }
        body.appendChild(grid);
      }
      const tw = info.trainedWords || [];
      if (tw.length) {
        const twWrap = el("div", "margin-bottom:8px;");
        twWrap.appendChild(el("div", "color:#888;margin-bottom:4px;", "触发词（trainedWords，点击复制）："));
        const words = el("div", "display:flex;flex-wrap:wrap;gap:5px;");
        for (const w of tw) {
          const chip = el("span", "background:#2e2e38;border:1px solid #45454f;border-radius:10px;padding:1px 9px;cursor:pointer;", w);
          chip.onclick = () => {
            if (navigator.clipboard) navigator.clipboard.writeText(w);
            chip.textContent = "✓ " + w;
            setTimeout(() => { chip.textContent = w; }, 900);
          };
          words.appendChild(chip);
        }
        twWrap.appendChild(words);
        body.appendChild(twWrap);
      } else {
        appendLocalWords(body, info.local);
      }
      if (info.modelUrl) {
        const link = el("a", "display:inline-block;margin-top:4px;color:#9ab8e8;text-decoration:underline;cursor:pointer;", "在 C 站打开 ↗");
        link.onclick = (e) => { e.preventDefault(); window.open(info.modelUrl, "_blank"); };
        body.appendChild(link);
      }
    })
    .catch((e) => {
      body.textContent = "";
      body.appendChild(el("div", "color:#e0a0a0;", "查询失败：" + (e && e.message ? e.message : e)));
    });
}


// ============ 动作：拉取列表 / 获取触发词 ============
async function doScan(node) {
  const panel = findPanel(node);
  if (!panel) return;
  const folderW = gw(node, FOLDER_WIDGET);
  const folder = String((folderW && folderW.value) || "").trim();
  if (!folder) { panel.setStatus("请先填写「文件夹」路径", true); return; }
  panel.busy = true; panel.setStatus("扫描中…"); setDirty(node);
  try {
    const j = await postJSON("/murphyslora/scan", { folder });
    const old = new Map();
    for (const r of panel.rows) old.set(r.rel || r.path, r);
    panel.value = {
      rows: (j.loras || []).map((l) => {
        const prev = old.get(l.rel);
        return {
          name: l.name, rel: l.rel, path: l.path,
          on: prev ? prev.on !== false : true,
          strength: prev ? clampStrength(Number(prev.strength)) : 1,
        };
      }),
    };
    panel.scroll = clamp(panel.scroll, 0, panel.maxScroll());
    panel.setStatus("已拉取 " + panel.rows.length + " 个 LoRA · " + panel.rows.filter((r) => r.on !== false).length + " 个启用");
  } catch (e) {
    panel.setStatus("拉取失败：" + (e && e.message ? e.message : e), true);
  } finally {
    panel.busy = false;
    setDirty(node);
  }
}

// ============ 页内文件夹选择窗口（面包屑 + 盘符/子目录列表；不依赖系统对话框） ============
function mkEl(tag, css, text) {
  const d = document.createElement(tag);
  if (css) d.style.cssText = css;
  if (text != null) d.textContent = text;
  return d;
}
const _FBTN_CSS = "background:#2e2e38;border:1px solid #45454f;border-radius:6px;color:#ddd;padding:4px 12px;cursor:pointer;font:12px system-ui,'Microsoft YaHei',sans-serif;";
function openFolderPickerModal(node) {
  const folderW = gw(node, FOLDER_WIDGET);
  const start = String((folderW && folderW.value) || "").trim();
  const overlay = mkEl("div", "position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:100001;display:flex;align-items:center;justify-content:center;");
  const box = mkEl("div", "width:min(680px,94vw);max-height:76vh;display:flex;flex-direction:column;background:#232329;color:#ddd;border:1px solid #45454f;border-radius:10px;font:13px/1.5 system-ui,'Microsoft YaHei',sans-serif;overflow:hidden;");
  let cur = "";
  const close = () => { try { overlay.remove(); } catch (_) {} document.removeEventListener("keydown", onEsc); };
  const onEsc = (e) => { if (e.key === "Escape") close(); };
  const head = mkEl("div", "padding:10px 14px;border-bottom:1px solid #3a3a44;display:flex;align-items:center;gap:8px;");
  head.appendChild(mkEl("span", "font-weight:600;", "选择 LoRA 文件夹"));
  const closeB = mkEl("button", "margin-left:auto;background:none;border:none;color:#999;font-size:15px;cursor:pointer;", "✕");
  closeB.onclick = close;
  head.appendChild(closeB);
  box.appendChild(head);
  const bar = mkEl("div", "padding:8px 14px;border-bottom:1px solid #3a3a44;display:flex;flex-wrap:wrap;gap:2px;align-items:center;min-height:22px;");
  box.appendChild(bar);
  const list = mkEl("div", "flex:1;overflow-y:auto;padding:6px 8px;min-height:240px;");
  box.appendChild(list);
  const foot = mkEl("div", "padding:10px 14px;border-top:1px solid #3a3a44;display:flex;gap:8px;justify-content:flex-end;align-items:center;");
  const curLabel = mkEl("span", "margin-right:auto;color:#888;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:55%;");
  const selB = mkEl("button", _FBTN_CSS, "选择此文件夹");
  const canB = mkEl("button", _FBTN_CSS, "取消");
  canB.onclick = close;
  foot.appendChild(curLabel);
  foot.appendChild(selB);
  foot.appendChild(canB);
  box.appendChild(foot);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  document.addEventListener("keydown", onEsc);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  const segAncestor = (segs, i) => {
    const parts = segs.slice(0, i + 1);
    if (/^[A-Za-z]:$/.test(parts[0])) parts[0] = parts[0] + "\\";
    return parts.join("\\");
  };
  async function load(path) {
    bar.textContent = "";
    list.textContent = "";
    list.appendChild(mkEl("div", "color:#888;padding:8px;", "加载中…"));
    try {
      const j = await postJSON("/murphyslora/list_dir", { path });
      if (!path && j.default_loras) { await load(j.default_loras); return; }  // 首开定位到运行中实例的 loras 目录
      cur = j.path || "";
      curLabel.textContent = cur || "此电脑（盘符）";
      curLabel.title = cur || "";
      const upB = mkEl("button", _FBTN_CSS + "margin-right:6px;", "↑");
      upB.onclick = () => load(j.parent || "");
      bar.appendChild(upB);
      const segs = cur.split(/[\\/]+/).filter(Boolean);
      if (!segs.length) {
        bar.appendChild(mkEl("span", "color:#9ab8e8;padding:0 4px;", "盘符"));
      } else {
        segs.forEach((s, i) => {
          const isLast = i === segs.length - 1;
          const sp = mkEl("span", "color:" + (isLast ? "#ddd" : "#9ab8e8") + ";cursor:pointer;padding:0 3px;" + (isLast ? "font-weight:600;" : ""), s);
          sp.onclick = () => load(segAncestor(segs, i));
          bar.appendChild(sp);
          if (!isLast) bar.appendChild(mkEl("span", "color:#666;padding:0 1px;", "›"));
        });
      }
      list.textContent = "";
      const entries = j.entries || [];
      if (!entries.length) {
        list.appendChild(mkEl("div", "color:#888;padding:10px;", cur ? "无子目录" : "未发现盘符"));
      }
      for (const en of entries) {
        const row = mkEl("div", "display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;cursor:pointer;");
        row.onmouseenter = () => { row.style.background = "rgba(255,255,255,0.07)"; };
        row.onmouseleave = () => { row.style.background = ""; };
        row.appendChild(mkEl("span", "", "📁"));
        row.appendChild(mkEl("span", "", en.name));
        row.onclick = () => load(en.path);
        list.appendChild(row);
      }
    } catch (e) {
      list.textContent = "";
      list.appendChild(mkEl("div", "color:#e0a0a0;padding:10px;", "加载失败：" + (e && e.message ? e.message : e)));
    }
  }
  selB.onclick = () => {
    if (!cur) { curLabel.textContent = "先进入一个文件夹层级再选择"; return; }
    if (folderW) setWidgetValue(node, folderW, cur);
    close();
    doScan(node);
  };
  load(start || "");
}

async function doGetTriggerWords(node) {
  const panel = findPanel(node);
  if (!panel) return;
  const twW = gw(node, TRIGGER_WIDGET);
  const enabled = panel.rows.filter((r) => r.on !== false && r.path);
  if (!enabled.length) { panel.setStatus("没有启用的 LoRA", true); setDirty(node); return; }
  panel.busy = true; panel.setStatus("正在查询 C 站触发词…"); setDirty(node);
  try {
    const j = await postJSON("/murphyslora/trigger_words", { paths: enabled.map((r) => r.path) });
    if (twW) setWidgetValue(node, twW, j.words || "");
    const missing = j.missing || [];
    const noWords = j.no_words || [];
    const localN = (j.local || []).length;
    const notes = [];
    if (localN) notes.push(localN + " 个取自本地元数据");
    if (missing.length) notes.push(missing.length + " 个未在 C 站找到");
    if (noWords.length) notes.push(noWords.length + " 个在 C 站但无触发词");
    if (j.words) {
      panel.setStatus(notes.length ? "已填入 · " + notes.join(" · ") : "已填入触发词（可在下方编辑框修改）");
    } else {
      panel.setStatus(notes.length ? "无触发词可填 · " + notes.join(" · ") : "启用的 LoRA 在 C 站均无触发词记录", true);
    }
  } catch (e) {
    panel.setStatus("获取失败：" + (e && e.message ? e.message : e), true);
  } finally {
    panel.busy = false;
    setDirty(node);
  }
}

// ============ 滚轮滚动：document 捕获阶段拦截（光标在面板列表区时） ============
let _wheelBound = false;
function bindWheelScroll() {
  if (_wheelBound) return;
  _wheelBound = true;
  document.addEventListener("wheel", (e) => {
    try {
      const canvas = app.canvas;
      if (!canvas || !canvas.graph) return;
      canvas.adjustMouseEvent(e);
      const gx = e.canvasX, gy = e.canvasY;
      if (!Number.isFinite(gx) || !Number.isFinite(gy)) return;
      const nodes = canvas.graph._nodes || [];
      for (const n of nodes) {
        if (n.type !== NODE_TYPE) continue;
        if (gx < n.pos[0] || gx > n.pos[0] + n.size[0] || gy < n.pos[1] || gy > n.pos[1] + n.size[1]) continue;
        const panel = findPanel(n);
        if (!panel || !panel._hit || !panel._hit.list) continue;
        const Ly = panel._hit.list;
        const localY = gy - n.pos[1];
        if (localY < Ly.y || localY > Ly.y + Ly.h) continue;
        let d = e.deltaY;
        let snap = e.deltaMode !== 0; // 行/页模式：按计算步长翻
        if (e.deltaMode === 1) d *= 16;
        else if (e.deltaMode === 2) d *= Ly.h;
        if (!d && e.deltaX) { d = e.deltaX; snap = false; }
        if (!d) return;
        // 鼠标滚轮（大步长单次增量）按「可见行数算出的步长」翻；触控板连续小增量保持像素跟手
        if (!snap && Math.abs(d) < 50) panel.scrollBy(d);
        else panel.scrollBy(Math.sign(d) * panel.wheelStepPx(Ly.h));
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        break;
      }
    } catch (_) {}
  }, { capture: true, passive: false });
}
bindWheelScroll();

// ============ widget 装配：canonical 顺序 [文件夹, btn_row(📁选择文件夹+🔄拉取列表), 面板, 清除触发词换行行(✨获取触发词+开关), 触发词] ============
function insertWidgetAt(node, widget, index) {
  const ws = node.widgets || [];
  const wv = node.widgets_values;
  const cur = ws.indexOf(widget);
  if (cur >= 0) {
    ws.splice(cur, 1);
    if (Array.isArray(wv) && cur < wv.length) wv.splice(cur, 1);
  }
  const placeholder = widget.serializeValue ? widget.serializeValue(node, index) : "";
  const idx = clamp(index, 0, ws.length);
  ws.splice(idx, 0, widget);
  if (Array.isArray(wv)) wv.splice(idx, 0, placeholder);
}
// 孤儿连接点清理：被自绘 widget 接管的声明式输入（lora_panel / 清除触发词换行）的槽若残留，
// 会漂在错误高度成一个野点。仅在槽未接线、且其后的槽也都没接线时移除（避免 splice 移位弄断已有连线）。
function removeOrphanInputSlot(node, name) {
  const inputs = node.inputs || [];
  const ii = inputs.findIndex((s) => s && s.name === name);
  if (ii < 0) return;
  if (inputs[ii].link != null) return;
  if (inputs.slice(ii + 1).some((s) => s && s.link != null)) return;
  inputs.splice(ii, 1);
  setDirty(node);
}
function ensureExtras(node) {
  const ws = node.widgets || [];
  const folderIdx = ws.findIndex((w) => w.name === FOLDER_WIDGET);
  // 移除 INPUT_TYPES 声明带来的 DOM 控件（lora_panel / 清除触发词换行）及其孤儿输入槽：
  // 由自绘面板与自绘行二接管绘制和序列化（widget 名不变，Python 按名接收）
  for (const name of [PANEL_NAME, CLEAR_WIDGET]) {
    const di = ws.findIndex((w) => w.name === name && w.type !== "custom");
    if (di >= 0) {
      ws.splice(di, 1);
      if (Array.isArray(node.widgets_values) && di < node.widgets_values.length) node.widgets_values.splice(di, 1);
    }
    removeOrphanInputSlot(node, name);
  }
  if (ws.some((w) => w.name === PANEL_NAME)) return findPanel(node);
  if (folderIdx < 0) return null; // INPUT widget 尚未就绪
  const row1 = new ButtonRowWidget(node, "btn_row", [
    { label: "📁 选择文件夹…", action: () => openFolderPickerModal(node) },
    { label: "🔄 拉取列表", action: () => doScan(node) },
  ]);
  const panel = node.addCustomWidget(new LoraPanelWidget(node));
  const row2 = new ButtonRowWidget(node, CLEAR_WIDGET, [
    { label: "✨ 获取触发词", action: () => doGetTriggerWords(node) },
    { kind: "toggle", label: "清除触发词换行" },
  ]);
  insertWidgetAt(node, row1, folderIdx + 1);
  insertWidgetAt(node, panel, folderIdx + 2);
  insertWidgetAt(node, row2, folderIdx + 3);
  capTriggerBox(node);
  setDirty(node);
  return panel;
}
function capTriggerBox(node) {
  // 触发词 multiline 框是 DOM widget：限制槽高 56-140px，把富余空间让给 LoRA 列表
  const twW = gw(node, TRIGGER_WIDGET);
  if (twW && twW.options && typeof twW.options === "object") {
    try {
      twW.options.getMinHeight = () => 56;
      twW.options.getMaxHeight = () => 140;
    } catch (_) {}
  }
}
function relayoutNode(node) {
  // configure 恢复路径不会自动重排：rAF 起显式跑 arrange()，带自检重试（_lastH 由 draw 写入）
  try { node._widgetSlotsDirty = true; } catch (_) {}
  let attempts = 0;
  const tick = () => {
    attempts++;
    try { if (typeof node.arrange === "function") node.arrange(); } catch (_) {}
    setDirty(node);
    const panel = findPanel(node);
    const ok = panel && (panel._lastH || 0) >= HEADER_H + 4 * ROW_H;
    if (!ok && attempts < 12) setTimeout(tick, 250);
  };
  requestAnimationFrame(tick);
}
function repairValues(node, saved) {
  const byName = (n) => (node.widgets || []).find((w) => w.name === n);
  const folderW = byName(FOLDER_WIDGET);
  const twW = byName(TRIGGER_WIDGET);
  const panel = findPanel(node);
  // 不依赖固定下标：面板=首个含 rows 的对象或 JSON 字符串；触发词=最后一个字符串；布尔=首个 boolean（兼容旧 7 槽/新 5 槽/JSON 序列化存档）
  let panelV = { rows: [] };
  for (const v of saved) {
    let o = v;
    if (typeof o === "string") {
      const s = o.trim();
      if (!s.startsWith("{")) continue;
      try { o = JSON.parse(s); } catch (_) { continue; }
    }
    if (o && typeof o === "object" && Array.isArray(o.rows)) { panelV = o; break; }
  }
  const folderV = typeof saved[0] === "string" ? saved[0] : "";
  let triggerV = "";
  for (let i = saved.length - 1; i >= 0; i--) if (typeof saved[i] === "string") { triggerV = saved[i]; break; }
  let clearV = false;
  for (const v of saved) if (typeof v === "boolean") { clearV = v; break; }
  if (folderW) setWidgetValue(node, folderW, folderV);
  if (twW) setWidgetValue(node, twW, triggerV);
  if (panel) panel.value = panelV;
  const swW = byName(CLEAR_WIDGET);
  if (swW) setWidgetValue(node, swW, clearV);
  if ((node.widgets || []).length === 5) {
    node.widgets_values = [folderV, "", panel ? panel.serializeValue(node, 2) : panelV, clearV, triggerV];
  }
}

// ============ 扩展注册 ============
app.registerExtension({
  name: "Murphys.Toolkit.RealtimeLoraLoader",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_TYPE) return;

    const origOnNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = origOnNodeCreated ? origOnNodeCreated.apply(this, arguments) : undefined;
      try {
        if (!this._murphysSized) {
          this._murphysSized = true;
          const w = Math.max(this.size[0] || 0, DEF_W);
          const h = Math.max(this.size[1] || 0, DEF_H);
          if (w !== this.size[0] || h !== this.size[1]) {
            if (typeof this.setSize === "function") { try { this.setSize([w, h]); } catch (_) { this.size[0] = w; this.size[1] = h; } }
            else { this.size[0] = w; this.size[1] = h; }
          }
        }
        const panel = ensureExtras(this);
        if (panel && Array.isArray(this._murphysSaved)) repairValues(this, this._murphysSaved);
        capTriggerBox(this);
        relayoutNode(this);
      } catch (_) {}
      return r;
    };

    const origConfigure = nodeType.prototype.configure;
    nodeType.prototype.configure = function (info) {
      const saved = Array.isArray(info && info.widgets_values) ? info.widgets_values.slice() : [];
      this._murphysSaved = saved;
      this._murphysSized = true; // 载入的工作流尺寸优先
      const r = origConfigure ? origConfigure.apply(this, arguments) : undefined;
      try {
        const panel = ensureExtras(this);
        repairValues(this, saved);
        capTriggerBox(this);
        relayoutNode(this);
        if (!panel) {
          // INPUT widget 在 configure 时未就绪 → 下一帧再装配一次
          setTimeout(() => {
            try {
              const p = ensureExtras(this);
              if (p) repairValues(this, this._murphysSaved || []);
              capTriggerBox(this);
              relayoutNode(this);
            } catch (_) {}
          }, 0);
        }
      } catch (_) {}
      return r;
    };

    const origOnResize = nodeType.prototype.onResize;
    nodeType.prototype.onResize = function () {
      const r = origOnResize ? origOnResize.apply(this, arguments) : undefined;
      try { setDirty(this); } catch (_) {}
      return r;
    };
  },
});
