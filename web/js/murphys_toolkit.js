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
        const lv = gw(node, "思考档位");
        if (en && lv) lv.hidden = !en.value;
        const le = gw(node, "启用自锁");
        const ls = gw(node, "自锁开关");
        if (le && ls) ls.hidden = !le.value;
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

// 自修复：误拖拽会把「锁定文本」widget 转成输入插槽；未连接时还原回可编辑 widget，并清理重名副本（#1）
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
  if (s.link != null) return; // 真有链路时不动它
  try {
    node.removeInput(idx);
    dupClean();
    node.addWidget("text", "锁定文本", "", () => {}, {});
    app.graph && app.graph.setDirtyCanvas && app.graph.setDirtyCanvas(true, true);
  } catch (e) {}
}

function syncLatch(node) {
  const g = (n) => (node.widgets || []).find((w) => w.name === n);
  const en = g("启用自锁");
  const lk = g("自锁开关");
  const tx = g("锁定文本");
  if (en && lk) lk.hidden = !en.value;
  // 锁定文本仅在：启用自锁开 且 value 已连接 且 链路类型 STRING 时显示
  let show = false;
  if (en && en.value) {
    const s = (node.inputs || []).find((x) => x && x.name === "value");
    if (s && s.link != null) {
      const link = app.graph && app.graph.links ? app.graph.links[s.link] : null;
      const t = link ? (link.type || link.orig_type || "") : "";
      show = t === "STRING";
    }
  }
  if (tx) tx.hidden = !show;
}

app.registerExtension({
  name: "Murphys.Toolkit.Latch",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== LATCH_TYPE) return;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
      const node = this;
      for (const wn of ["启用自锁", "自锁开关"]) {
        const w = (node.widgets || []).find((x) => x.name === wn);
        if (w) {
          const oc = w.callback;
          w.callback = function (v) { const rr = oc ? oc.apply(this, arguments) : undefined; repairLockedText(node); syncLatch(node); return rr; };
        }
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

// 官方第二机制：扩展级 onNodeOutputsUpdated —— 执行完成后回填编辑框 + 自动翻锁
app.registerExtension({
  name: "Murphys.Toolkit.LatchOutputs",
  onNodeOutputsUpdated(outputs) {
    try {
      for (const [id, out] of Object.entries(outputs || {})) {
        const node = app.graph && app.graph.getNodeById ? app.graph.getNodeById(id) : null;
        if (!node || node.type !== LATCH_TYPE) continue;
        const g = (n) => (node.widgets || []).find((w) => w.name === n);
        const en = g("启用自锁");
        const lk = g("自锁开关");
        const tx = g("锁定文本");
        if (!en || !en.value) continue;
        const arr = out && (out.value || out["成品提示词"]);
        const first = Array.isArray(arr) ? arr[0] : arr;
        if (typeof first !== "string" || !first.trim()) continue;
        let changed = false;
        if (lk && !lk.value) {
          // 捕获轮：文本倒进编辑框 + 自动翻锁（单发语义）
          if (tx && tx.value !== first) { setWidgetValue(node, tx, first); changed = true; }
          setWidgetValue(node, lk, true);
          changed = true;
        } else if (lk && lk.value && tx && !tx.value) {
          // 锁定轮：把复用的内容显示进编辑框（可手改）
          setWidgetValue(node, tx, first);
          changed = true;
        }
        if (changed) app.graph.setDirtyCanvas(true, true);
      }
    } catch (e) {}
  },
});
