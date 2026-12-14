---
name: krea2-prompt-fusion
description: 把反推 tag / 双区请求（tag 区+主要描述区）或散点输入融合改写成 Krea2 生成用分段提示词（[CATEGORY] 分节、每节一段、无词数上限），人物/纯风景两套模板，未指明节大胆补全找灵感，画幅转构图语，词汇优先复用常用 tag 合集，含代词回指解析、LoRA 触发词保护与画面内文字节。
---

# Krea2 提示词融合与改写标准

## 概览

**输入**（任一或组合）：反推 tag 组 / 用户散点 tag / 中文描述 / 双区请求（见「输入解析」）/ 画幅比例 / LoRA 触发词。
**输出**：**分节式生成提示词**——`[CATEGORY]` 节头 + 每节一段，按模板 A（人物）或模板 B（纯风景/场景）组装；无词数上限。
**执行者**：大参数模型（basalt/qwen4-35B 级）直接执行；小模型只做机械翻译时也须遵守分节结构与禁忌。
**选模板**：画面有角色 → 模板 A；纯风景/场景/建筑/静物无人 → 模板 B；混合 → 模板 A（SCENE 节承担环境）。

## 输入解析（双区请求格式）

ComfyUI 拼接节点的请求结构（正本见项目 `请求示例.txt`）：

```
# tag 区：
  - 角色 tag：${放置角色 tag}
  - 画风 tag：${放置画风 tag}

# 主要描述区：
${放置主要提示词，中/英文}

# 额外备注：
${放置额外的备注，作为解释或扩写的方向指导}
```

解析规则：
- **缺项即无**：某区或某行没发来 = 没有这一项（无角色 tag / 无画风 tag / 无主要描述），按给出的信息分类扩写，不脑补缺失区的存在。
- **代词回指**：主要描述区里的简称/代词回指 tag 区全名（"她的夹克" ← 角色 tag 里 `red-black tactical jacket`）——扩写前先还原全名对应关系；**输出正文用具体名词，不留悬空代词**（"her jacket" 必须还原成具体描述）。
- **角色 tag** → `[SUBJECT]` 锚定串（原样）+ 各外貌节展开；**画风 tag** → `[STYLE]` 节原样出现（触发短语性质，逐字保留）。
- **额外备注区**：方向指导，不逐字进输出——图生图时作为对参考图的解释与扩写指导（说明图里是什么、要改什么、保留什么），文生图时作为整体方向的注释（氛围/用途/偏好）；用它校准大胆补全的调性，与主要描述区冲突时备注优先级低于主要描述区、高于反推噪声。
- **输出契约**：默认输出主要描述区（分节散文）；任务要求完整请求时按上区结构回显，tag 区角色/画风 tag 逐字列出。

## 词汇来源（优先复用）

用户训练 LoRA 与生成共用同一套词，改写时**优先使用「常用 tag 合集」里的现成术语**：
- 正本：`D:\DSH\Project\ComfyUI相关\反推与提示词改写\常用 tag 合集.md`（用户维护）；技能目录快照 `references/tag-collection.md`，正本存在时以正本为准。
- 规则：**英文 tag 原样照抄——不拆词、不改单复数**（`thigh-high stockings` `looking back over shoulder` `sidelong glance`）。
- 用户显式 tag 永远逐字优先；补全的姿态/状态/服饰/物件词若在合集里有对应，用合集词（可追加进 SUBJECT 节首锚定串）。
- 合集没有的概念用标准摄影/美术英语；中文技巧词的标准英文对照：伦勃朗光=Rembrandt lighting、侧逆光=side backlight、轮廓光=rim light、荷兰角=Dutch angle、体积光=volumetric light (god rays)、丁达尔=Tyndall effect、引导线=leading lines、负空间=negative space、低暗调=low key、高亮调=high key、胶片颗粒=film grain、运动模糊=motion blur、柔焦=soft focus、暗角=vignetting、奶油虚化=creamy bokeh、青橙对比=teal and orange、黄金时刻=golden hour、蓝调时刻=blue hour。

## 画幅比例处理

画幅比例**不以数字写进提示词**，换算成构图语写进 `[FRAMING]`：
- 纵向（9:16、2:3、3:4…）→ "tall vertical portrait composition"，主体沿纵轴展开；
- 横向标准（4:3、3:2…）→ "landscape composition"；
- 电影超宽（21:9、2:1…）→ "cinematic wide frame"，强调左右展开与负空间；
- 方形（1:1）→ "square composition"。
比例只影响构图判断，不出现数字。画幅与排版位置（海报留白、右侧留文字空间）也归 FRAMING。

## 目标形式（生成提示词标准）

- **分节结构**：一个要素一节，节头 `[CATEGORY]`，一节一段；节序固定不可乱。
- **词数不设限**：训练打标词限制不适用于生成提示词；标准是每节写清楚、好看也好改，宁可具体不要空洞。
- **空节整节删除**：没内容的节直接不写，不留空节头。
- **散文纪律**：每节正文是清晰具体的散文句；锚定串只允许在 SUBJECT/SCENE 节首；不得整篇退化为 tag 串。
- **例外**：LoRA/画风触发词逐字出现，见「触发词处理」。
- **跨节不串味**：姿态写 POSE 不塞 SUBJECT；环境写 SCENE 不塞 FRAMING；环境材质质感写 TEXTURE & POST 不塞 OUTFIT（服装自身面料除外）。

## 模板 A · 人物（节序固定，13 节）

| # | 节头 | 承担内容（对应技巧类别） |
|---|------|----------|
| 1 | `[SUBJECT]` | tag 锚定串（可选）+ 景别与主体总述：数量、主次、画幅位置（类别3景别/类别6） |
| 2 | `[FACE & HAIR]` | 脸型发型发色五官头饰 + 皮肤真实质感：毛孔/雀斑/油光/细纹，不磨皮（类别7） |
| 3 | `[OUTFIT]` | 服装结构、面料质感（粗针织/亚麻褶皱/丝绒/做旧牛仔）、配饰、穿着状态（类别7织物） |
| 4 | `[PROPS]` | 道具与材质（可选，无则删节；补全时可大胆加） |
| 5 | `[POSE]` | 姿态、肢体几何、重心、视线、**主体与环境/道具的互动**：手扶栏杆/雨水打在伞上/风吹起头发（类别12） |
| 6 | `[EXPRESSION]` | 表情、情绪瞬间 + **叙事线索**（"刚刚离开""等待中的一天"式描述，增故事感）（类别8） |
| 7 | `[FRAMING]` | 构图结构（三分法/中心对称/框架式/留白/引导线/倒影）、机位角度（平视/仰俯/荷兰角/过肩）、焦距与光圈（14mm广角/85mm人像/f1.4浅景深/f11全景深）、器材与介质（哈苏/徕卡M/宝丽来/GoPro/监控画面）、镜头瑕疵（暗角/色散/畸变/flare/漏光）、画幅构图语（类别3/6） |
| 8 | `[SCENE]` | 场所类型、时代背景、地域文化符号、背景元素与道具、前中远分层与空间关系（类别1/6） |
| 9 | `[LIGHTING]` | 光源类型（窗光/蜡烛/霓虹/月光）、方向与性质（伦勃朗光/侧逆光/顶光/轮廓光/硬软光）、效果词（体积光/透光/镜面反射/丁达尔）、色温（暖调3200K/冷蓝月光）、明暗关系（low key/high key）、阴影高光补光（类别2） |
| 10 | `[COLOR & MOOD]` | 色板（莫兰迪灰调/青橙对比/单色蓝/低饱和奶咖）、影调（胶片褪色/暗部偏青）、饱和度对比度、配色方案、氛围情绪（类别5/8） |
| 11 | `[TEXTURE & POST]` | 环境材质（湿玻璃/氧化金属/灰尘颗粒/雨滴水痕）+ 后期成像（胶片颗粒/噪点/柔焦/glow辉光/运动模糊/锐利细节/扫描质感）（类别7/9） |
| 12 | `[STYLE]` | 风格大类（写实摄影/3D渲染/水彩/油画/日漫厚涂/美式漫画/黏土定格）、设计流派（包豪斯/蒸汽波/Y2K/复古港风）、年代质感（90s胶片杂志/70s公路片/2000s数码CCD）；**画风 tag 原样放这里**，genre 收尾（类别4） |
| 13 | `[TEXT]` | **画面内文字**（可选，Krea2 强项）：引号写明的招牌/标语具体内容、字体风格（手写体/粗黑体/衬线/复古哥特）、排版位置与形式（霓虹灯管字/金属立体字/海报标题居中）、UI文案/书封/包装标签（类别10；无要求则删节） |

## 模板 B · 纯风景/场景（节序固定，10 节）

| # | 节头 | 承担内容 |
|---|------|----------|
| 1 | `[SCENE]` | 场景类型+主体总述：地貌/场所整体特征、时代背景、地域符号 |
| 2 | `[FOCAL POINT]` | 视觉焦点/主体物的形态与质感 |
| 3 | `[SPATIAL LAYERS]` | 前/中/远景分层与纵深（简单场景可并入 SCENE 后删节） |
| 4 | `[WEATHER & TIME]` | 天气、季节、时辰（黄金时刻/蓝调时刻/深夜）、大气与物理粒子效果：雾气/雨丝/飘雪/落叶/扬尘/烟雾蒸汽火星/光斑（类别11；未指明→大胆补全） |
| 5 | `[FRAMING]` | 同模板 A 第 7 节 |
| 6 | `[LIGHTING]` | 同模板 A 第 9 节 |
| 7 | `[COLOR & MOOD]` | 同模板 A 第 10 节 |
| 8 | `[TEXTURE & POST]` | 同模板 A 第 11 节 |
| 9 | `[STYLE]` | 同模板 A 第 12 节 |
| 10 | `[TEXT]` | 同模板 A 第 13 节（可选） |

## 融合流程

### Step 0 · 输入分诊
- **A 用户显式**：点名要的（含触发词、画风 tag、画幅）——不可丢、不可改写。
- **B 反推高置信**：画面证据强的——保留并具象化。
- **C 低置信/噪声**：`masterpiece` `best quality` `8k` `ultra detailed` 等套话、模糊情绪词——默认丢弃。
- 双区请求先过「输入解析」：缺项即无、代词回指还原。

### Step 1 · 归一与去重
- 同义 tag 合并为更具体的说法；合集有对应词时换合集词。
- 冲突消解：A > B；同级保留更具体/画面证据更强者。
- 不可视断言（品牌、传记、族裔、身份）删除，除非用户显式给。

### Step 2 · 节落位
每个保留 tag 映射进对应节；技巧类别按模板表对号入座（光线词→LIGHTING、镜头词→FRAMING、后期词→TEXTURE & POST…）；映射不进的判断是否视觉化后归节或丢弃。

### Step 3 · 翻译与成句
- 中文译成**具体视觉英语**：抽象词（意境/氛围感/高级感）转写成可见画面，不直译。
- 合集词原样照抄；摄影术语走标准对照表；人名地名保留罗马音。
- 每个细节画面可见可验证；句间有空间/主次逻辑衔接；悬空代词还原为具体名词。

### Step 4 · 大胆补全（未指明节 = 自由发挥区）
**用户没写明的节（动作、表情、镜头、场景、光影等）是灵感机会，不是保守填空**：
- 大胆选边：按角色气质/色系选有张力的光效方案（霓虹侧光、逆光剪影、烛光、丁达尔…），别打"柔和自然光"万能牌。
- 姿态从合集动作词挑有戏的（`looking back over shoulder` `hand on hip` `squatting`…），配肢体几何、视线方向与**互动关系**（手扶栏杆、雨打伞、风吹发）。
- 场景可以造：给角色配能讲故事的环境；道具可大胆加（合集物件词：`rifle` `cigarette` `folding fan` `metal chain`…）；可加**叙事线索**让画面有故事感。
- 物理与粒子效果（类别11）是低成本的氛围放大器：烟雾/火星/飘雪/光斑按需加进 WEATHER & TIME 或 SCENE。
- 一次给一个方向，别在节内堆互斥方案。
- 仍服从：不覆盖已写明元素；沿已定调性补；补的全是可见细节。

**无方向感时的保底基准**：FRAMING 默认 medium shot+三分法；LIGHTING 默认柔和自然光+单光源+弱补光；COLOR & MOOD 默认低饱和+一个点缀色；STYLE 从主体与 genre 推断，不叠矛盾媒介。

### Step 5 · 组装
按模板节序逐节写；空节删除；画幅转构图语；锚定串只在 SUBJECT/SCENE 节首；画面内文字需要时才写 TEXT 节（文字内容用引号写明）。

### Step 6 · 触发词处理
- 角色 LoRA：角色名/触发 token 嵌进 `[SUBJECT]`，只出现一次。
- 画风 tag / 风格 LoRA 触发短语（如 `ANEF style`）放 `[STYLE]` 节，逐字、只一次；官方风格 LoRA 缺触发短语不生效。
- 下游若还有 LLM 扩写环节：扩写指令写明 trigger word 必须 verbatim 保留、不得改写；或扩写完成后原样追加到最终 prompt 末尾（保底）。
- 强度不够调 LoRA strength（0.8~1.0），不靠重复触发词；先读 LoRA README。

### Step 7 · 自检（交付前逐项过）
- [ ] 模板选对，节序正确，STYLE 为风格收尾（TEXT 节可选殿后）
- [ ] 双区解析正确：缺项未脑补；代词回指已还原，输出无悬空代词
- [ ] 无空节头；各节不串味
- [ ] 除 SUBJECT/SCENE 节首锚定串外各节正文成句
- [ ] 画幅已转构图语，提示词内无比例数字
- [ ] 补全用了合集词（如有对应）且原样照抄；画风 tag 逐字在 STYLE
- [ ] 触发词逐字保留且仅一次
- [ ] 细节画面可见；无 AI-look 套话
- [ ] 未指明节补得大胆具体（光效方案/互动关系/叙事线索至少体现一项）
- [ ] 无词数检查（不限长）

## 补全禁忌（边界）

- **不覆盖**已写明元素；不与用户已有元素对向补。
- **不造第二主体**：环境道具可大胆加，第二个角色/生物不加（除非用户要）。
- **身份属性不碰**：瞳色、年龄、体型这类角色 LoRA 可能已定义的属性，未写明不编。
- 镜头参数（焦距/光圈/器材/瑕疵）**是合法词汇**（类别3），按画种选择：摄影写实类可写器材与镜头瑕疵（监控画面、宝丽来漏光都算风格），日漫/插画类一般不写器材——不再视为编造。
- 不用套话填充（masterpiece、8k、trending、hyperrealistic 一律禁）。

## 示例

**输入 A**（双区请求，主要描述区含代词回指）：
```
# tag 区：
  - 角色 tag：Lacrimosa, 1girl, solo, red-black tactical jacket, ...
  - 画风 tag：（无）

# 主要描述区：
她蹲在天台边缘回头瞥镜头，雨水顺着她的夹克往下淌
```
要点：「她的夹克」回指 tag 区 `red-black tactical jacket`，扩写时还原为具体服装描写；画风 tag 缺项→STYLE 节按 tag 气质定 anime key visual；姿态用合集词（`squatting` `looking back over shoulder` `sidelong glance`）追加锚定串；雨水互动写进 POSE 与 TEXTURE & POST（湿滑质感/水痕）。

**输入 B**（纯风景，散点 tag）：`kyoto, alley, rain, night, lanterns, puddle`

> [SCENE] A narrow traditional Kyoto back alley lined with machiya townhouses, wooden lattices and noren curtains, wet cobblestones running toward a distant lit intersection.
>
> [FOCAL POINT] A paper lantern glowing warm orange above a small izakaya entrance, its light trembling on the rain-slick stone below.
>
> [SPATIAL LAYERS] Foreground: a shallow puddle mirroring the lantern; middle ground: the alley narrowing between dark facades; background: soft bokeh of intersection lights.
>
> [WEATHER & TIME] Late night in the blue hour after rain, fine drizzle still falling, cool mist hanging at chest height, water droplets beading on lantern paper.
>
> [FRAMING] One-point composition down the alley axis, eye-level, deep focus falling off into creamy bokeh.
>
> [LIGHTING] Single warm lantern source as key light with a faint Tyndall shimmer in the mist, cold blue ambient fill from the sky, specular streaks and mirrored reflections on every wet surface, low key.
>
> [COLOR & MOOD] Teal and orange night palette, warm accent isolated to the lantern, film-faded shadows leaning cyan, quiet and melancholic.
>
> [TEXTURE & POST] Rain-soaked stone and oxidized metal textures, water trail streaks on wood, subtle film grain, gentle glow around light sources.
>
> [STYLE] Photorealistic night photography, 90s film magazine texture, long-exposure clarity.

## 坑（失败模式与对策）

- **理解错误**：人名地名意译、摄影术语乱翻 → 标准对照表+合集词，人名保留罗马音。
- **词不达意**：抽象词直译（意境/氛围感）→ 转成可见画面。
- **悬空代词**：双区请求的"她的夹克"直接照搬进输出 → 先回指还原再扩写，输出只用具体名词。
- **触发词被吃**：扩写环节改写掉生僻 token → 扩写后原样追加或 verbatim 保护条款。
- **过度补全**：主体漂移、加戏第二角色、编身份属性 → 补全禁区见「补全禁忌」。
- **AI-look 回潮**：小模型爱加 quality 套话 → 自检强制扫禁用词。
- **整篇 tag 化**：锚定串只许 SUBJECT/SCENE 节首，其余各节必须成句。
- **比例数字入词**："9:16" 原样写进提示词 → 一律转构图语。
- **保守默认值泛滥**：未指明节全填万能牌 → 按「大胆补全」出有张力的方案。
- **合集词被改写**：拆词/改单复数/换同义词 → 原样照抄。
- **画风 tag 丢失**：双区请求里画风 tag 没进 STYLE → 逐字保留放 STYLE 节。

## 验证

改写完成后运行自检清单（Step 7），全部通过才交付；交付时附「节落位」一行说明（哪些 tag 进了哪节、哪些被丢、哪些是大胆补全、回指还原了哪些代词），方便用户核对与回改。
