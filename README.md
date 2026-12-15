# comfyui-murphys-toolkit · Murphys Toolkit

ComfyUI 自制插件工具包（合并维护）。分类前缀 `Murphys Toolkit`，四个节点：

| 节点 | 类名 | 用途 |
|---|---|---|
| Murphys 外部提示词增强 · 通用（技能 · 外部API） | `ExternalPromptEnhancer` | 经 OpenAI 兼容 API 调用外部大模型，按 skill 把双区请求加工成结构化成品提示词 |
| Murphys 自锁闩 · 通用（任意输入） | `MurphysLatch` | 连发/单发闸门：任意类型输入的自锁冻结与复用 |
| Murphys Basalt 卸载模型 | `BasaltUnload` | 排队时卸载 basalt 已加载模型并等待显存释放，再直通下游 |
| Murphys 深度清理显存与内存 | `MurphysCleanMemory` | easy cleanGpuUsed 增强克隆：全量卸模型+多轮 gc+显存缓存清理，可选清 easy-use/节点缓存（内存大头），直通下游 |

## 安装

1. 文件夹放进 `ComfyUI/custom_nodes/`（或 git clone）；
2. 重启 ComfyUI。

## 外部提示词增强

- 技能驱动：`skills/<name>/SKILL.md` 作为系统提示词；内置 `krea2-prompt-fusion`；节点带「导入 skill」按钮。
- 双区请求：`# tag 区` / `# 主要描述区` / `# 额外备注`，缺项即无，代词回指还原。
- 动态图片输入图一…图十二：有图自动图生图模式。
- 模型列表拉取（服务端代理免 CORS）、思考启用/档位联动、上下文预算守卫、think 块清理。
- 路由：`GET /externalprompt/skills`、`POST /externalprompt/import_skill`、`POST /externalprompt/models`。

## 自锁闩（连发 / 单发）

- **启用自锁=关**：连发模式，每次排队原样直通（大抽卡）。
- **启用自锁=开 + 自锁开关=关**：单发语义——直通本次输入并记录；执行完成后前端自动把「自锁开关」翻真。
- **启用自锁=开 + 自锁开关=开**：复用冻结值（STRING 时「锁定文本」可手改且优先）；不直通新输入。
- 不满意：手动把自锁开关切回关 → 下一轮重新捕获并再自动上锁。
- `value` 为任意类型；MODEL/LATENT 等不可编辑输入时「锁定文本」自动隐藏。
- 记录按节点 unique_id 隔离，进程内有效，重启清空。

## Basalt 卸载模型

`POST /v1/unload` 卸载 basalt 当前模型 → 等待 N 秒 → 直通。走默认输入缓存：输入文本变化（重抽）才真执行卸载，锁定复用时缓存跳过，不再以 NaN 污染下游缓存键。

## 深度清理显存与内存

`easy cleanGpuUsed` 的增强克隆：清理死模型句柄、全量卸载（`unload_all_models`）、三轮 gc、`soft_empty_cache` + `empty_cache`/`ipc_collect`。
可选清空 easy-use 的 TaggedCache（默认开，等价 `remove_cache('*')`）与 ComfyUI 核心执行缓存（默认关——它释放内存最多，但会连节点复用缓存一起清掉）。
ANY 直通，可插任意连线；控制台打印清理前后的显存/内存对比。

## 示例：提示词请求整合子工作流

`examples/prompt_request_subgraph.json` —— 在 ComfyUI 里直接打开（Open / 拖入画布）。含「提示词请求整合」子图（32 内部节点）：把角色 tag / 画风 tag / 主要描述 / 额外备注拼成双区请求串（`# tag 区：` → `  - 角色 tag：`、`  - 画风 tag：`，`# 主要描述区：`，`# 额外备注：`；空节自动跳过），对应内置 `krea2-prompt-fusion` 技能的输入约定。输出「整合请求输出」接外部提示词增强节点的「请求文本」。依赖：PrimitiveStringMultiline、ComfySwitchNode（核心内置）；JoinStringMulti（comfyui-kjnodes）、GoohaiAnyExists（Goohaitools-comfyui），缺则 Manager 安装。示例文案（角色/画风 tag、备注）已全部置空，仅保留格式模板与接口标签。

## 写自己的 skill

`skills/<name>/` 放 `SKILL.md`（frontmatter + 正文），描述目标模型提示词格式与改写规则；参考内置 `krea2-prompt-fusion`。

## License

MIT
