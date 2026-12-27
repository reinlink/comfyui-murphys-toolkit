# comfyui-murphys-toolkit · Murphys Toolkit

ComfyUI 自制插件工具包（合并维护）。分类前缀 `Murphys Toolkit`。

| 节点 | 类名 | 用途 |
|---|---|---|
| Murphys 外部提示词增强 · 通用（技能 · 外部API） | `ExternalPromptEnhancer` | 经 OpenAI 兼容 API 调外部大模型，按 skill 把双区请求加工成结构化成品提示词 |
| Murphys 自锁闩 · 通用（任意输入） | `MurphysLatch` | 连发/单发闸门：任意类型输入的自锁冻结与复用 |
| Murphys Basalt 卸载模型 | `BasaltUnload` | 节点真运行时卸载 basalt 模型并等待显存释放，再直通 |
| Murphys 深度清理显存与内存 | `MurphysCleanMemory` | 全量卸模型 + 多轮 gc + 显存缓存清理，直通 |
| Murphys 切换（布尔输出） | `MurphysSwitchBool` | 原生切换 + 额外「当前所选布尔值」输出，供下游联动 |
| Murphys 反向切换（布尔输出） | `MurphysRouteSwitch` | 反向：switch 决定数据去向，另附布尔输出 |
| Murphys 实时 LoRA 加载器 | `MurphysRealtimeLoraLoader` | 文件夹实时拉取、逐条开关/强度 + 总开关、C 站信息与触发词 |

## 安装

- **ComfyUI-Manager**：搜索 `Murphys Toolkit` 直接安装。
- **手动**：克隆本仓库（或下载文件夹）放进 `ComfyUI/custom_nodes/`。
- 装完重启 ComfyUI；改过前端 JS 后页面硬刷新（Ctrl+Shift+R）。

## 外部提示词增强

- 技能驱动：`skills/<name>/SKILL.md` 作系统提示词；内置 `krea2-prompt-fusion`；节点带「导入 skill」按钮。
- 双区请求（`# tag 区` / `# 主要描述区` / `# 额外备注`）；服务端代理拉模型列表；含预算守卫与 think 块清理；动态图片输入图一…图十二（有图自动图生图）。
- 路由：`GET /externalprompt/skills`、`POST /externalprompt/import_skill`、`POST /externalprompt/models`。

### 提示词请求整合子工作流

`examples/prompt_request_subgraph.json` —— 在 ComfyUI 里直接打开。「提示词请求整合」子图把角色 tag / 画风 tag / 主要描述 / 额外备注拼成双区请求串，接增强节点的「请求文本」。依赖：核心 PrimitiveStringMultiline / ComfySwitchNode + JoinStringMulti（kjnodes）、GoohaiAnyExists（Goohaitools），缺则 Manager 安装。

### 写自己的 skill

`skills/<name>/` 放 `SKILL.md`（frontmatter + 正文），描述目标模型提示词格式与改写规则；参考内置 `krea2-prompt-fusion`。

## 自锁闩（连发 / 单发）

- 启用自锁=关：连发直通；自锁开 + 锁开关关：单发（直通并记录，跑完自动翻锁）；自锁开 + 锁开关开：复用冻结值。
- `value` 任意类型；记录按节点 unique_id 隔离，重启清空。

## 切换 / 反向切换（布尔输出）

- `MurphysSwitchBool`：switch + on_true/on_false → 输出被选数据源 + 当前布尔值；布尔输出可接多个下游切换节点联动。
- `MurphysRouteSwitch`：反向——switch 决定去向；三输出（真路 / 假路 / 布尔）。
- 两者纯前馈：级联单向连线、成环校验报错；非 lazy（两个数据源都执行）。

## Basalt 卸载 / 深度清理

- BasaltUnload：`POST /v1/unload` → 等待 N 秒 → 直通；仅图内真执行时卸载。
- MurphysCleanMemory：easy cleanGpuUsed 增强克隆（全量卸 + 三轮 gc + 显存缓存清理）；可选清 easy-use TaggedCache（默认开）/ 核心执行缓存（默认关）；直通并打印显存/内存对比。

## 实时 LoRA 加载器

- 「📁 选择文件夹…」页内文件夹窗口（面包屑 / 盘符 / 预填运行中实例的 loras）；选完或「🔄 拉取列表」实时拉取（递归）；列表只显示名称。
- 每行：开关 + 强度（−/+ 步进、点数值输入、横拖连续调）；表头总开关全开/全关；列表超高滚动、不撑大节点。
- 点行名称或 ⓘ 弹 C 站信息卡（960 宽、预览图单行横滚、trainedWords 点击复制）；不在 C 站改显本地元数据（触发词/作者/底模）。
- 「✨ 获取触发词」：每 LoRA 一段、换行分隔填入编辑框（可改）；「清除触发词换行」开关只作用于输出（换行→「, 」）；内容从「触发词」输出口直通。
- clip 可选输入：接上两侧照常施加；不接只施加模型侧 + CLIP 直通（控制台提醒）。
- 路由：`POST /murphyslora/{scan,list_dir,civitai,trigger_words}`。

## License

MIT
