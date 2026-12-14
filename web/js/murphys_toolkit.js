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
      const syncThinking = () => {
        const en = gw(node, "思考启用");
        if (en) {
          setWidgetVisible(node, "思考档位", !!en.value, ["combo", "默认(服务器)", null, { values: ["默认(服务器)", "low", "medium", "high"] }, syncThinking]);
        }
      };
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
const LOCKED_FACTORY = () => ["text", "", null, { multiline: true }, null];

function lockedTextFactory(node) {
  return ["text", node.__mxLockedText || "", null, { multiline: true }, () => syncLatchSafe(node)];
}
function syncLatchSafe(node) { try { syncLatch(node); } catch (e) {} }

// 自修复：误拖拽/历史残留会把「锁定文本」转成输入插槽；未连接时还原回可编辑 widget 并清理重名副本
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
    node.addWidget("text", "锁定文本", node.__mxLockedText || "", () => {}, { multiline: true });
    app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
  } catch (e) {}
}

function syncLatch(node) {
  const g = (n) => (node.widgets || []).find((w) => w.name === n);
  const en = g("启用自锁");
  // 自锁开关：启用自锁开时才存在
  const lkOn = !!(en && en.value);
  const curLk = g("自锁开关");
  if (curLk && !lkOn) setWidgetVisible(node, "自锁开关", false, null);
  if (!curLk && lkOn) setWidgetVisible(node, "自锁开关", true, ["boolean", false, null, {}, () => syncLatchSafe(node)]);
  // 锁定文本：启用自锁开 且 value 已连接 且 链路 STRING 时才存在
  let show = false;
  if (en && en.value) {
    const s = (node.inputs || []).find((x) => x && x.name === "value");
    if (s && s.link != null) {
      const link = app.graph && app.graph.links ? app.graph.links[s.link] : null;
      const t = link ? (link.type || link.orig_type || "") : "";
      show = t === "STRING";
    }
  }
  const curTx = g("锁定文本");
  if (curTx) node.__mxLockedText = curTx.value;
  if (curTx && !show) setWidgetVisible(node, "锁定文本", false, null);
  if (!curTx && show) setWidgetVisible(node, "锁定文本", true, lockedTextFactory(node));
}

app.registerExtension({
  name: "Murphys.Toolkit.Latch",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== LATCH_TYPE) return;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
      const node = this;
      const enW = (node.widgets || []).find((x) => x.name === "启用自锁");
      if (enW) {
        const oc = enW.callback;
        enW.callback = function (v) { const rr = oc ? oc.apply(this, arguments) : undefined; repairLockedText(node); syncLatch(node); return rr; };
      }
      repairLockedText(node);
      syncLatch(node);
      return r;
    };

    const origConn = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
      const r = origConn ? origConn.apply(this, arguments) : undefined;
      try {
        if (this.type === LATCH_TYPE) { repairLockedText(this); syncLatch(this); }
      } catch (e) {}
      return r;
    };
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
        let lk = g("自锁开关");
        if (!lk) { lk = setWidgetVisible(node, "自锁开关", true, ["boolean", false, null, {}, () => syncLatchSafe(node)]); }
        let tx = g("锁定文本");
        if (!tx) { tx = setWidgetVisible(node, "锁定文本", true, lockedTextFactory(node)); }
        if (lk && !lk.value) {
          if (tx && tx.value !== first) { setWidgetValue(node, tx, first); node.__mxLockedText = first; }
          setWidgetValue(node, lk, true);
          syncLatchSafe(node);
        } else if (lk && lk.value && tx && !tx.value) {
          setWidgetValue(node, tx, first);
          node.__mxLockedText = first;
        }
        app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
      }
    } catch (e) {}
  },
});
