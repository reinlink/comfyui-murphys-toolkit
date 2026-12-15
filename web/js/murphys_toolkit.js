import { app } from "../../scripts/app.js";


const NODE_TYPE = "ExternalPromptEnhancer";
const IMG_LABELS = ["图一","图二","图三","图四","图五","图六","图七","图八","图九","图十","图十一","图十二"];

function gw(node, name) {
  return (node.widgets || []).find((w) => w.name === name);
}
function setWidgetValue(node, w, v) {
  if (!w) return;
  w.value = v;
  if (typeof w.callback === "function") { try { w.callback(v); } catch (_) {} }
  const i = node.widgets.indexOf(w);
  if (i >= 0 && Array.isArray(node.widgets_values)) node.widgets_values[i] = v;
}

// 显隐用物理增删 widget（本前端 widget.hidden 会残留连接点插槽）
// factory = [type, value, callback, options, onAfter]
function setWidgetVisible(node, name, visible, factory) {
  const ws = node.widgets || [];
  const idx = ws.findIndex((w) => w.name === name);
  if (visible) {
    if (idx >= 0) return ws[idx];
    if (!factory) return null;
    const w = node.addWidget(factory[0], name, factory[1], factory[2] || (() => {}), factory[3] || {});
    if (w && factory[4]) {
      w.__mxWrapped = true;
      const oc = w.callback;
      w.callback = function () { const r = oc ? oc.apply(this, arguments) : undefined; try { factory[4](); } catch (_) {} return r; };
    }
    app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
    return w;
  }
  if (idx >= 0) {
    ws.splice(idx, 1);
    if (Array.isArray(node.widgets_values)) node.widgets_values.splice(idx, 1);
    app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
  }
  return null;
}

app.registerExtension({
  name: "ExternalPrompt.Krea2.UI",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_TYPE) return;

    // ---- 动态图片插槽：初始只有图一，连接后出现下一个 ----
    const origConn = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (type, index, connected, link_info) {
      const r = origConn ? origConn.apply(this, arguments) : undefined;
      try {
        if (this.type === NODE_TYPE) {
          let maxConnected = -1;
          (this.inputs || []).forEach((s) => {
            if (s && IMG_LABELS.indexOf(s.name) >= 0 && s.link != null) {
              const k = IMG_LABELS.indexOf(s.name);
              if (k > maxConnected) maxConnected = k;
            }
          });
          const need = maxConnected + 1;
          const present = (this.inputs || []).filter((s) => s && IMG_LABELS.indexOf(s.name) >= 0);
          if (present.length === 0) {
            this.addInput(IMG_LABELS[0], "IMAGE");
          } else if (need < IMG_LABELS.length) {
            const has = present.some((s) => s.name === IMG_LABELS[need]);
            if (!has) this.addInput(IMG_LABELS[need], "IMAGE");
          }
          // 清掉超过下一个空位的未连接插槽，防止堆积
          for (let i = (this.inputs || []).length - 1; i >= 0; i--) {
            const s = this.inputs[i];
            if (s && IMG_LABELS.indexOf(s.name) >= 0 && s.link == null) {
              const k = IMG_LABELS.indexOf(s.name);
              if (k > need) this.removeInput(i);
            }
          }
          if (this.setSize) this.setSize(this.computeSize());
        }
      } catch (e) { console.warn("[ExternalPromptKrea2] socket sync:", e); }
      return r;
    };

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
      const node = this;

      // 初始只保留一个图片插槽（图一）
      try {
        for (let i = (node.inputs || []).length - 1; i >= 0; i--) {
          const s = node.inputs[i];
          if (s && IMG_LABELS.indexOf(s.name) >= 0) node.removeInput(i);
        }
        node.addInput(IMG_LABELS[0], "IMAGE");
      } catch (e) { console.warn("[ExternalPromptKrea2] init sockets:", e); }

      // ---- api key 隐藏显示 ----
      const maskKey = () => {
        const w = gw(node, "api key");
        const el = w && (w.inputEl || w.input);
        if (el && el.type !== "password") el.type = "password";
      };
      maskKey();
      const keyW = gw(node, "api key");
      if (keyW) {
        const oc = keyW.callback;
        keyW.callback = function () { const rr = oc ? oc.apply(this, arguments) : undefined; setTimeout(maskKey, 0); return rr; };
      }
      setInterval(maskKey, 1500);

      // ---- 思考档位 联动显隐 ----
      // 控件常驻（本前端运行时增删/隐藏 widget 会 desync 或残留连接点）；条件性由 tooltip 说明
      const syncThinking = () => {};
      const enW = gw(node, "思考启用");
      if (enW) {
        const oc = enW.callback;
        enW.callback = function (v) { const rr = oc ? oc.apply(this, arguments) : undefined; syncThinking(); return rr; };
      }
      const leW = gw(node, "启用自锁");
      if (leW) {
        const oc = leW.callback;
        leW.callback = function (v) { const rr = oc ? oc.apply(this, arguments) : undefined; syncThinking(); return rr; };
      }
      syncThinking();

      // ---- 模型列表选择 → 自动填入模型名称 ----
      const listW = gw(node, "模型列表");
      if (listW) {
        const PH = "请点击此处选择模型";
        const oc = listW.callback;
        listW.callback = function (v) {
          const rr = oc ? oc.apply(this, arguments) : undefined;
          if (v && v !== PH) {
            setWidgetValue(node, gw(node, "模型名称"), v);
            // 组合框复位为占位值：服务端 INPUT_TYPES 列表=占位+缓存，
            // 真模型名留在此处会让 Queue 校验报 Value not in list
            listW.value = PH;
            const li = node.widgets.indexOf(listW);
            if (li >= 0 && Array.isArray(node.widgets_values)) node.widgets_values[li] = PH;
          }
          app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
          return rr;
        };
      }

      // ---- 拉取模型列表按钮 ----
      node.addWidget("button", "🔄 拉取模型列表", "", async () => {
        const base = (gw(node, "api地址") || {}).value || "";
        const key = (gw(node, "api key") || {}).value || "";
        try {
          const resp = await fetch("/externalprompt/models", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ base_url: base, api_key: key }),
          });
          const j = await resp.json();
          if (!j.ok) throw new Error(j.error || "fetch failed");
          const models = j.models || [];
          const w = gw(node, "模型列表");
          if (w) {
            const PH = "请点击此处选择模型";
            w.options.values = [PH].concat(models.length ? models : ["（空列表）"]);
            w.value = PH;
            const wi = node.widgets.indexOf(w);
            if (wi >= 0 && Array.isArray(node.widgets_values)) node.widgets_values[wi] = PH;
          }
          app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
        } catch (e) {
          alert("拉取模型列表失败：" + e.message);
        }
      });

      // ---- 导入 skill 按钮 ----
      node.addWidget("button", "📥 导入 skill", "", () => {
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = ".md,.txt";
        inp.onchange = async () => {
          const f = inp.files && inp.files[0];
          if (!f) return;
          const text = await f.text();
          const def = f.name.replace(/\.(md|txt)$/i, "");
          const name = window.prompt("技能名称（目录名，将出现在「技能」下拉中）：", def);
          if (!name) return;
          try {
            const resp = await fetch("/externalprompt/import_skill", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: name.trim(), content: text }),
            });
            const j = await resp.json();
            if (!j.ok) { alert("导入失败：" + (j.error || "")); return; }
            const w = gw(node, "技能");
            if (w) {
              w.options.values = j.skills || [];
              if ((j.skills || []).indexOf(name.trim()) >= 0) setWidgetValue(node, w, name.trim());
              app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
            }
          } catch (e) { alert("导入失败：" + e.message); }
        };
        inp.click();
      });

      return r;
    };
  },
});

// ================= Murphys 自锁闩 · 通用 =================
const LATCH_TYPE = "MurphysLatch";

// 控件常驻（本前端运行时增删/隐藏 widget 会 desync 或残留连接点）；条件性由 tooltip 说明。
// 自修复：历史误拖拽/旧版 JS 残留会把「锁定文本」转成输入插槽或留下重名副本；清理之。
function repairLockedText(node) {
  const idx = (node.inputs || []).findIndex((s) => s && s.name === "锁定文本");
  const dupClean = () => {
    const dup = (node.widgets || []).filter((w) => /^锁定文本/.test(w.name));
    for (let i = dup.length - 1; i > 0; i--) {
      const k = node.widgets.indexOf(dup[i]);
      if (k >= 0) node.widgets.splice(k, 1);
    }
  };
  if (idx < 0) {
    if ((node.widgets || []).filter((w) => /^锁定文本/.test(w.name)).length > 1) {
      dupClean();
      app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
    }
    return;
  }
  const s = node.inputs[idx];
  if (s.link != null) return;
  try {
    node.removeInput(idx);
    dupClean();
    app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
  } catch (e) {}
}

function upstreamEnhancerIds(node) {
  const ids = [];
  const seen = new Set();
  const stack = [(node.inputs || []).find((x) => x && x.name === "value")];
  let budget = 60;
  while (stack.length && budget-- > 0) {
    const s = stack.pop();
    if (!s || s.link == null) continue;
    const link = app.graph && app.graph.links ? app.graph.links[s.link] : null;
    if (!link) continue;
    const on = app.graph.getNodeById(String(link.origin_id));
    if (!on || seen.has(on.id)) continue;
    seen.add(on.id);
    if (on.type === "ExternalPromptEnhancer") { ids.push(String(on.id)); continue; }
    for (const i2 of on.inputs || []) stack.push(i2);
  }
  return ids;
}

// link 取值兼容两种格式：活图对象 {id, origin_id, target_id,…} 与序列化数组 [id, originId, originSlot, targetId, targetSlot, type]
function linkState(l) { return l && l._state ? l._state : l; }
function linkId(l) { const s = linkState(l); return Array.isArray(l) ? l[0] : (s ? s.id : null); }
function linkOrigin(l) { const s = linkState(l); return Array.isArray(l) ? l[1] : (s ? (s.originNodeId != null ? s.originNodeId : (s.origin_id != null ? s.origin_id : s.originId)) : null); }
function linkTarget(l) { const s = linkState(l); return Array.isArray(l) ? l[3] : (s ? (s.targetNodeId != null ? s.targetNodeId : (s.target_id != null ? s.target_id : s.targetId)) : null); }
function getLink(g, linkIdV) {
  if (!g) return null;
  const direct = g.links ? g.links[linkIdV] : null;
  if (direct != null) return direct;
  for (const l of (g.links || [])) {
    if (String(linkId(l)) === String(linkIdV)) return l;
  }
  return null;
}

// 某节点的下游消费者集合：不迭代 g.links（活图是对象 map），改遍历节点 sockets 反查
function downstreamTargets(id) {
  const t = new Set();
  const g = app.graph;
  if (!g) return t;
  for (const n of g._nodes || []) {
    for (const s of n.inputs || []) {
      if (!s || s.link == null) continue;
      const l = getLink(g, s.link);
      if (!l) continue;
      if (String(linkOrigin(l)) === String(id)) t.add(String(n.id));
    }
  }
  return t;
}

// 沉默集 = 上游闭包中"只服务闩路径"的节点：某节点的全部下游消费者都在上游闭包内
// （都能到达闩）才沉默；只要有一个消费者服务别处，它就不沉默（分支节点自然被跳过）。
// 源头节点同规则：单线连闩路径→沉默；其他输出连了别处→不沉默。
function exclusiveMuteSet(node) {
  const g = app.graph;
  if (!g) return [];
  const latchId = String(node.id);
  const closure = new Set(fullUpstreamIds(node));
  closure.add(latchId); // 闩自身计入闭包：消费者=闩 属于"服务闩路径"
  let muteIds = [];
  for (const id of closure) {
    if (id === latchId) continue; // 闩自身永不沉默
    let exclusive = true;
    for (const t of downstreamTargets(id)) {
      if (!closure.has(t)) { exclusive = false; break; }
    }
    if (exclusive) muteIds.push(id);
  }
  // 不动点剪枝：X 沉默会阻塞它的全部消费者；若某消费者既不是闩也不在沉默集
  // （即它还服务别处/是分支节点），沉默 X 会把 blocker 灌进别人家 → 剔除 X，迭代到稳定
  let changed = true;
  while (changed) {
    changed = false;
    const keep = new Set(muteIds);
    keep.add(latchId);
    for (const id of muteIds) {
      let ok = true;
      for (const t of downstreamTargets(id)) {
        if (t === latchId) continue;
        if (!keep.has(t)) { ok = false; break; }
      }
      if (!ok) { changed = true; break; }
    }
    if (changed) muteIds = muteIds.filter((id) => {
      for (const t of downstreamTargets(id)) {
        if (t === latchId) continue;
        if (!keep.has(t)) return false;
      }
      return true;
    });
  }
  return muteIds;
}

// 锁定态 mute 互斥上游链；解锁恢复之前沉默过的节点
function applyLatchMode(node) {
  try {
    const g = (n) => (node.widgets || []).find((w) => w.name === n);
    const en = g("启用自锁");
    const lk = g("自锁开关");
    const locked = !!(en && en.value && lk && lk.value);
    const prev = node.__mxMuted || [];
    const next = locked ? exclusiveMuteSet(node) : [];
    const gph = app.graph;
    for (const id of prev) {
      if (next.indexOf(id) >= 0) continue;
      const on = gph.getNodeById ? gph.getNodeById(id) : null;
      if (on && on.mode === 2) { on.mode = 0; on.setDirtyCanvas && on.setDirtyCanvas(true, true); }
    }
    for (const id of next) {
      const on = gph.getNodeById ? gph.getNodeById(id) : null;
      if (on && on.mode !== 2) { on.mode = 2; on.setDirtyCanvas && on.setDirtyCanvas(true, true); }
    }
    node.__mxMuted = next;
    app.graph.setDirtyCanvas(true, true);
  } catch (e) {}
}

app.registerExtension({
  name: "Murphys.Toolkit.Latch",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== LATCH_TYPE) return;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
      try { repairLockedText(this); } catch (e) {}
      const node = this;
      const enW = (node.widgets || []).find((x) => x.name === "启用自锁");
      if (enW) {
        const oc = enW.callback;
        enW.callback = function (v) {
          if (v === false) {
            // 点1：启用自锁关 → 自锁开关必须为 false
            const lk = (node.widgets || []).find((w) => w.name === "自锁开关");
            if (lk && lk.value !== false) setWidgetValue(node, lk, false);
          }
          const rr = oc ? oc.apply(this, arguments) : undefined;
          applyLatchMode(node);
          return rr;
        };
      }
      const lkW = (node.widgets || []).find((x) => x.name === "自锁开关");
      if (lkW) {
        const oc = lkW.callback;
        lkW.callback = function (v) {
          const en = (node.widgets || []).find((w) => w.name === "启用自锁");
          if (v === true && !(en && en.value)) {
            // 点2：启用自锁为假时自锁开关不得为真
            setWidgetValue(node, lkW, false);
            return undefined;
          }
          if (v === false) {
            node.__mxRedrawMark = node.__mxLastTs || 0;
            // 重抽意图：沿 value 输入回溯上游增强节点，打强制刷新标记（同轮重抽）
            try {
              const ids = [];
              const seen = new Set();
              const stack = [(node.inputs || []).find((x) => x && x.name === "value")];
              let budget = 60;
              while (stack.length && budget-- > 0) {
                const s = stack.pop();
                if (!s || s.link == null) continue;
                const link = app.graph && app.graph.links ? app.graph.links[s.link] : null;
                if (!link) continue;
                const on = app.graph.getNodeById(String(link.origin_id));
                if (!on || seen.has(on.id)) continue;
                seen.add(on.id);
                if (on.type === "ExternalPromptEnhancer") { ids.push(String(on.id)); continue; }
                for (const i2 of on.inputs || []) stack.push(i2);
              }
              if (ids.length) {
                fetch("/externalprompt/force_refresh", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ ids }),
                }).catch(() => {});
              }
            } catch (e) {}
          }
          const rr = oc ? oc.apply(this, arguments) : undefined;
          applyLatchMode(node);
          return rr;
        };
      }
      applyLatchMode(node);
      return r;
    };

    const origConn = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
      const r = origConn ? origConn.apply(this, arguments) : undefined;
      try { if (this.type === LATCH_TYPE) repairLockedText(this); } catch (e) {}
      return r;
    };

    // 主通道：onExecuted 拿到完整输出（含普通 STRING），做回填 + 自动翻锁
    const latchHandle = function (output) {
      try {

        const g = (n) => (this.widgets || []).find((w) => w.name === n);
        const en = g("启用自锁");
        if (!en || !en.value) return;
        const arr = output && (output.value || output["成品提示词"]);
        const first = Array.isArray(arr) ? arr[0] : arr;
        if (typeof first !== "string" || !first.trim()) return;
        const lk = g("自锁开关");
        const tx = g("锁定文本");
        if (lk && !lk.value) {
          if (tx && tx.value !== first) setWidgetValue(this, tx, first);
          setWidgetValue(this, lk, true);
        } else if (lk && lk.value && tx && !tx.value) {
          setWidgetValue(this, tx, first);
        }
        app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
      } catch (e) {}
    };
    const origExec = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output) {
      const r = origExec ? origExec.apply(this, arguments) : undefined;
      latchHandle.call(this, output);
      return r;
    };
  },
});

// 轮询兜底：不依赖执行事件，直接从服务端读捕获状态回填+翻锁
function fullUpstreamIds(node) {
  const g = app.graph;
  const ids = [];
  const seen = new Set([String(node.id)]);
  const stack = [];
  const pushSrc = (s) => {
    if (!s || s.link == null) return;
    const l = getLink(g, s.link);
    if (l) stack.push(String(linkOrigin(l)));
  };
  for (const s of node.inputs || []) pushSrc(s);
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    const on = g.getNodeById ? g.getNodeById(id) : null;
    if (on) for (const i2 of on.inputs || []) pushSrc(i2);
  }
  return ids;
}

// ---- 采样门：锁定 + (锁定文本,种子) 与上次采样器执行时一致 → mute KSampler 跳过 ----
function mxLatchState() {
  try {
    const g = app.graph;
    if (!g) return null;
    let text = "";
    let locked = false;
    for (const n of g._nodes || []) {
      if (n.type !== LATCH_TYPE) continue;
      const w = (name) => (n.widgets || []).find((x) => x.name === name);
      const en = w("启用自锁");
      const lk = w("自锁开关");
      const tx = w("锁定文本");
      if (en && en.value && lk && lk.value) {
        locked = true;
        text = tx ? String(tx.value ?? "") : "";
      }
    }
    const seeds = [];
    for (const n of g._nodes || []) {
      if (/^Seed/.test(n.type)) {
        for (const w of n.widgets || []) {
          if (/seed/i.test(w.name)) seeds.push(n.id + ":" + String(w.value ?? ""));
        }
      }
    }
    seeds.sort();
    return { locked, text, seeds: seeds.join("|") };
  } catch (e) { return null; }
}
function mxSamplerIds() {
  const ids = [];
  try {
    for (const n of app.graph._nodes || []) if (/KSampler/.test(n.type)) ids.push(String(n.id));
  } catch (e) {}
  return ids;
}
function mxRecordSamplerExec() {
  const st = mxLatchState();
  if (st) window.__mxLastSamplerState = JSON.stringify(st);
}
// 采样器执行后记录状态（onExecuted 钩子）
app.registerExtension({
  name: "Murphys.Toolkit.SamplerRecord",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!/KSampler/.test(nodeData.name || "")) return;
    const origExec = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output) {
      const r = origExec ? origExec.apply(this, arguments) : undefined;
      mxRecordSamplerExec();
      return r;
    };
  },
});
// 轮询内执行采样门：状态一致且锁定 → mute；不一致或解锁 → 恢复
function mxApplySamplerGate() {
  try {
    const g = app.graph;
    if (!g) return;
    const st = mxLatchState();
    const ids = mxSamplerIds();
    const cur = st ? JSON.stringify(st) : null;
    const skip = !!(st && st.locked && cur && window.__mxLastSamplerState && cur === window.__mxLastSamplerState);
    for (const id of ids) {
      const n = g.getNodeById ? g.getNodeById(id) : null;
      if (!n) continue;
      const want = skip ? 2 : 0;
      if (n.mode !== want && !(skip === false && n.mode === 2 && !ids.includes(String(n.id)))) {
        if (skip) n.mode = 2;
        else if (n.__mxGateMuted) { n.mode = 0; n.__mxGateMuted = false; }
      }
      if (skip && n.mode === 2) n.__mxGateMuted = true;
    }
    g.setDirtyCanvas(true, true);
  } catch (e) {}
}

app.registerExtension({
  name: "Murphys.Toolkit.LatchPoll",
  setup() {
    // 刷新后清理陈旧 mute（重试到 graph 就绪为止：setup 早于 graph 加载）
    let sweepTries = 0;
    const sweepTimer = setInterval(() => {
      sweepTries++;
      try {
        if (!app.graph) return;
        let cleared = false;
        for (const n of app.graph._nodes || []) {
          if (n.type !== LATCH_TYPE) continue;
          for (const id of fullUpstreamIds(n)) {
            const on = app.graph.getNodeById ? app.graph.getNodeById(id) : null;
            if (on && on.mode === 2) { on.mode = 0; on.setDirtyCanvas && on.setDirtyCanvas(true, true); cleared = true; }
          }
        }
        app.graph.setDirtyCanvas(true, true);
        if (cleared || sweepTries > 20) clearInterval(sweepTimer);
      } catch (e) { clearInterval(sweepTimer); }
    }, 1000);
    setInterval(async () => {
      try {
        if (!app.graph) return;
        for (const n of app.graph._nodes || []) {
          if (n.type !== LATCH_TYPE) continue;
          const g = (name) => (n.widgets || []).find((w) => w.name === name);
          const en = g("启用自锁");
          const lk = g("自锁开关");
          const tx = g("锁定文本");
          if (!lk || !tx) continue;
          const id = String(n.id);
          const resp = await fetch("/externalprompt/latch_state?id=" + encodeURIComponent(id));
          const j = await resp.json();
          const st = j && j.state;
          const lastTs = n.__mxLastTs || 0;
          const redrawMark = n.__mxRedrawMark || 0;
          if (!lk.value) {
            // 点4：锁关时无论启用自锁为何状态，新捕获都回填锁定文本；仅启用自锁开时才翻锁
            if (st && st.value && st.ts > redrawMark && st.ts !== lastTs) {
              if (tx.value !== st.value) setWidgetValue(n, tx, st.value);
              if (en && en.value) setWidgetValue(n, lk, true);
              n.__mxLastTs = st.ts;
            }
          } else if (st && st.value && !tx.value) {
            // 锁定时编辑框被清空 → 回填复用内容
            if (en && en.value) setWidgetValue(n, tx, st.value);
          }
          applyLatchMode(n);
          mxApplySamplerGate();
          app.graph.setDirtyCanvas(true, true);
        }
      } catch (e) {}
    }, 2000);
  },
});

// 官方第二机制：扩展级 onNodeOutputsUpdated —— 捕获轮回填编辑框 + 自动翻锁
app.registerExtension({
  name: "Murphys.Toolkit.LatchOutputs",
  onNodeOutputsUpdated(outputs) {
    try {
      for (const [id, out] of Object.entries(outputs || {})) {
        const node = app.graph && app.graph.getNodeById ? app.graph.getNodeById(id) : null;
        if (!node || node.type !== LATCH_TYPE) continue;
        const g = (n) => (node.widgets || []).find((w) => w.name === n);
        const en = g("启用自锁");
        if (!en || !en.value) continue;
        const arr = out && (out.value || out["成品提示词"]);
        const first = Array.isArray(arr) ? arr[0] : arr;
        if (typeof first !== "string" || !first.trim()) continue;
        const lk = g("自锁开关");
        const tx = g("锁定文本");
        if (lk && !lk.value) {
          if (tx && tx.value !== first) setWidgetValue(node, tx, first);
          setWidgetValue(node, lk, true);
        } else if (lk && lk.value && tx && !tx.value) {
          setWidgetValue(node, tx, first);
        }
        app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
      }
    } catch (e) {}
  },
});
