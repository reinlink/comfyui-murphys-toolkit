"""外部提示词处理节点本体。"""

import base64
import io
import json
import os
import re
import urllib.request
import urllib.error
from pathlib import Path

import numpy as np
from PIL import Image

SKILLS_DIR = Path(__file__).parent / "skills"
DEFAULT_SKILL = "krea2-prompt-fusion"
MODEL_PLACEHOLDER = "请点击此处选择模型"

# 服务端模型缓存：/externalprompt/models 拉取成功后写入，INPUT_TYPES 动态读取
_MODELS_CACHE: list = []

# 自锁闩重抽标记：latch 捕获重抽时写入增强节点 unique_id，IS_CHANGED 消费一次强制缓存失效
_FORCE_REFRESH: set = set()

# API 调用环形日志（诊断多余请求用）
_API_LOG: list = []


def _log_api(model, ok, length, sys_len=0):
    import time as _t
    _API_LOG.append({"ts": int(_t.time() * 1000), "model": model, "ok": ok, "len": length, "sys_len": sys_len})
    if len(_API_LOG) > 20:
        del _API_LOG[:-20]


def mark_force_refresh(ids):
    for i in ids:
        _FORCE_REFRESH.add(str(i))


def set_models_cache(ids):
    global _MODELS_CACHE
    _MODELS_CACHE = [str(i) for i in (ids or [])]


def model_list_options():
    return [MODEL_PLACEHOLDER] + list(_MODELS_CACHE)

# 双区请求模板（正本：项目 请求示例.txt，含额外备注区）
REQUEST_TEMPLATE = """# tag 区：
  - 角色 tag：{char_tags}
  - 画风 tag：{style_tags}

# 主要描述区：
{main_desc}

# 额外备注：
{notes}
"""

MODE_T2I = "文生图模式（无图片输入）：请求文本作为整体方向，备注区作为注释校准扩写调性。"
MODE_I2I = "图生图模式（有参考图输入）：附带的图片是参考/底图，备注区作为对图片的解释与扩写指导（说明图里是什么、要改什么、保留什么）。"


def list_skills():
    if not SKILLS_DIR.exists():
        return []
    out = []
    for d in sorted(SKILLS_DIR.iterdir()):
        if d.is_dir() and (d / "SKILL.md").exists():
            out.append(d.name)
    return out


def _load_skill(name: str) -> str:
    d = SKILLS_DIR / name
    parts = []
    p = d / "SKILL.md"
    if p.exists():
        parts.append(p.read_text(encoding="utf-8"))
    else:
        for f in d.glob("*.md"):
            parts.append(f.read_text(encoding="utf-8"))
            break
    # 常用 tag 合集随技能一起注入：模型读不到本地文件，合集必须在请求里才会被有意复用。
    # 多候选取 mtime 最新：用户更新正本「常用 tag 合集.md」后下次运行自动生效，无需手动同步；
    # 环境变量 MURPHYS_TAG_COLLECTION 可独占指定（换机器/自定义源时用）。
    cands = []
    env_p = os.environ.get("MURPHYS_TAG_COLLECTION")
    if env_p:
        cands.append(Path(env_p))
    else:
        cands.extend([
            d / "tag-collection.md",
            d / "references" / "tag-collection.md",
            d / "常用 tag 合集.md",
            Path(r"D:\DSH\Project\ComfyUI相关\反推与提示词改写\常用 tag 合集.md"),
        ])
    best = None
    for c in cands:
        try:
            if c.exists() and (best is None or c.stat().st_mtime > best.stat().st_mtime):
                best = c
        except OSError:
            continue
    if best is not None:
        parts.append("\n## 常用 tag 合集（原样照抄用词表）\n" + best.read_text(encoding="utf-8"))
    return "\n\n".join(parts)


async def fetch_models_proxy(base_url: str, api_key: str):
    """服务端代理拉取 {base_url}/models，避免浏览器 CORS。"""
    url = base_url + "/models"
    req = urllib.request.Request(url)
    if api_key:
        req.add_header("Authorization", "Bearer " + api_key)

    def _do():
        with urllib.request.urlopen(req, timeout=30) as r:
            data = json.loads(r.read().decode("utf-8"))
        items = data.get("data", data) if isinstance(data, dict) else data
        ids = []
        for it in items:
            if isinstance(it, dict) and it.get("id"):
                ids.append(str(it["id"]))
            elif isinstance(it, str):
                ids.append(it)
        return sorted(ids)

    import asyncio
    return await asyncio.to_thread(_do)


def _tensor_to_data_url(tensor) -> str:
    """torch [B,H,W,C] float 0-1 -> 压缩到最长边 1024 -> JPEG base64 data url。"""
    img = tensor[0].cpu().numpy()
    img = (np.clip(img, 0, 1) * 255).astype(np.uint8)
    pil = Image.fromarray(img)
    w, h = pil.size
    scale = 1024.0 / max(w, h)
    if scale < 1:
        pil = pil.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
    buf = io.BytesIO()
    pil.convert("RGB").save(buf, format="JPEG", quality=85)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return "data:image/jpeg;base64," + b64


def _estimate_tokens(text: str, n_images: int) -> int:
    # 粗略估算：CJK 为主 ~1.5 字符/token，混合文本取 2；图片按 ~1200 token/张
    return len(text) // 2 + n_images * 1200


def _clean_output(s: str) -> str:
    s = re.sub(r"<think>.*?</think>", "", s, flags=re.S)
    s = re.sub(r"<think>.*", "", s, flags=re.S)  # 泄漏的未闭合 think
    s = s.strip()
    if s.startswith("```") and s.endswith("```"):
        s = re.sub(r"^``*[a-zA-Z]*\n", "", s)
        s = s[: s.rfind("```")]
    return s.strip()


class ExternalPromptEnhancer:
    @classmethod
    def INPUT_TYPES(cls):
        required = {
            "请求文本": ("STRING", {
                "default": "",
                "multiline": True,
                "tooltip": "主要请求文本。推荐按双区格式填写：# tag 区（角色 tag/画风 tag）、# 主要描述区、# 额外备注。",
            }),
            "输出语言": (["中文", "英文"], {"default": "中文", "tooltip": "成品提示词的描述语言。用户明确要求的画面文字保持原文。"}),
            "技能": (list_skills() or [DEFAULT_SKILL], {
                "default": DEFAULT_SKILL if DEFAULT_SKILL in list_skills() else (list_skills() or [DEFAULT_SKILL])[0],
                "tooltip": "本地 skill（skills/ 目录下的 SKILL.md），作为系统提示词注入。点击节点上「导入 skill」按钮可导入新技能。",
            }),
            "api地址": ("STRING", {
                "default": "http://127.0.0.1:8081/v1",
                "tooltip": "OpenAI 兼容 API 地址（如 basalt 的 http://127.0.0.1:8081/v1）。",
            }),
            "api key": ("STRING", {
                "default": "",
                "multiline": False,
                "tooltip": "API Key（前端已做隐藏显示）；留空则不带 Authorization 头。",
            }),
            "模型名称": ("STRING", {"default": "", "tooltip": "手动输入请求的模型名称；也可用「拉取模型列表」后从列表选择自动填入。"}),
            "模型列表": (model_list_options(), {"tooltip": "从 api地址 拉取可选模型；选择后自动填入「模型名称」并复位为本占位值（服务端校验安全）。"}),
            "最大输出token": ("INT", {"default": 4096, "min": 1, "max": 262144, "step": 1, "tooltip": "模型单次输出的最大 token。"}),
            "上下文长度": ("INT", {"default": 32768, "min": 1024, "max": 2097152, "step": 1024, "tooltip": "模型的上下文长度；超预算时自动压缩技能注入量并记录警告。"}),
            "思考启用": ("BOOLEAN", {"default": False, "tooltip": "是否启用模型的深度思考。"}),
        }
        optional = {
            "思考档位": (["默认(服务器)", "low", "medium", "high"], {
                "default": "默认(服务器)",
                "tooltip": "深度思考档位；「默认(服务器)」= 使用服务器默认档位。仅在「思考启用」开启时存在（前端物理增删）。",
            }),
        }
        for i in range(1, 13):
            cn = "一二三四五六七八九十"
            label = "图" + (cn[i - 1] if i <= 10 else ("十一" if i == 11 else "十二"))
            optional[label] = ("IMAGE", {"tooltip": f"参考图{label}。连接后前端会自动出现下一个连接点；有图片输入时自动进入图生图模式。"})
        return {"required": required, "optional": optional, "hidden": {"prompt": "PROMPT", "extra_pnginfo": "EXTRA_pnginfo", "unique_id": "UNIQUE_ID"}}

    @classmethod
    def IS_CHANGED(cls, unique_id=None, **kw):
        # 自锁闩要求重抽时强制一次缓存失效（重抽成品提示词），否则走正常输入缓存
        uid = str(unique_id or "")
        if uid in _FORCE_REFRESH:
            _FORCE_REFRESH.discard(uid)
            return float("nan")
        return "stable"

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("成品提示词",)
    FUNCTION = "run"
    CATEGORY = "Murphys Toolkit/提示词"
    OUTPUT_NODE = False

    def run(self, 请求文本, 输出语言, 技能, api地址, **kw):
        api_key = kw.get("api key", "") or ""
        模型名称 = (kw.get("模型名称", "") or "").strip()
        最大输出token = int(kw.get("最大输出token", 4096))
        上下文长度 = int(kw.get("上下文长度", 32768))
        思考启用 = bool(kw.get("思考启用", False))
        思考档位 = kw.get("思考档位", "默认(服务器)")

        images = []
        for i in range(1, 13):
            cn = "一二三四五六七八九十"
            label = "图" + (cn[i - 1] if i <= 10 else ("十一" if i == 11 else "十二"))
            t = kw.get(label)
            if t is not None:
                images.append(t)

        if not 模型名称:
            raise ValueError("模型名称为空：请手动填写，或用「拉取模型列表」选择后自动填入。")

        skill_text = _load_skill(技能)
        if not skill_text:
            skill_text = "（未找到技能文件，按分节提示词标准输出：[CATEGORY] 分节、每节一段、无词数上限。）"

        # 上下文预算：超限时压缩技能注入
        user_text = (请求文本 or "").strip()
        est = _estimate_tokens(skill_text + user_text, len(images))
        warn = ""
        if est > 上下文长度 * 0.9 and len(skill_text) > 2000:
            keep = int((上下文长度 * 0.9 - _estimate_tokens(user_text, len(images))) * 2)
            if keep > 1000:
                skill_text = skill_text[:keep] + "\n\n（技能内容因上下文预算被截断）"
                warn = "context trimmed"
            else:
                skill_text = skill_text[:1000]
                warn = "context heavily trimmed"
        if warn:
            import sys
            print(f"[ExternalPromptKrea2] {warn}: est={est} ctx={上下文长度}", file=sys.stderr)

        lang_rule = "成品提示词的正文使用英文；节头保持 [CATEGORY] 英文。" if 输出语言 == "英文" else "成品提示词的正文使用中文；节头保持 [CATEGORY] 英文。"
        mode_rule = MODE_I2I if images else MODE_T2I

        system = (
            f"{skill_text}\n\n"
            "---\n"
            "## 本次任务的请求格式（双区 + 备注区）\n"
            + REQUEST_TEMPLATE.format(char_tags="（缺项即无，不脑补）", style_tags="（缺项即无，不脑补）", main_desc="（主要提示词，中/英文）", notes="（额外的备注：解释或扩写的方向指导）")
            + "\n---\n"
            f"## 模式\n{mode_rule}\n## 输出语言\n{lang_rule}\n"
            "## 输出纪律\n只输出成品提示词本身（分节格式），不要输出解释、不要输出思考过程、不要包代码块。"
        )

        content = [{"type": "text", "text": user_text or MODE_T2I}]
        for t in images:
            content.append({"type": "image_url", "image_url": {"url": _tensor_to_data_url(t)}})

        messages = [
            {"role": "system", "content": system},
            {"role": "user", "content": content if images else (user_text or MODE_T2I)},
        ]

        payload = {
            "model": 模型名称,
            "messages": messages,
            "max_tokens": 最大输出token,
            "stream": False,
        }
        if 思考启用:
            payload["chat_template_kwargs"] = {"enable_thinking": True}
            if 思考档位 and 思考档位 != "默认(服务器)":
                payload["reasoning_effort"] = 思考档位
        elif 思考档位 and 思考档位 != "默认(服务器)":
            payload["reasoning_effort"] = 思考档位  # 单独关思考但指定档位：透传

        base = api地址.strip().rstrip("/")
        req = urllib.request.Request(base + "/chat/completions", data=json.dumps(payload).encode("utf-8"), method="POST")
        req.add_header("Content-Type", "application/json")
        if api_key:
            req.add_header("Authorization", "Bearer " + api_key)

        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                data = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:800]
            raise ValueError(f"API HTTP {e.code}: {body}") from None
        except urllib.error.URLError as e:
            raise ValueError(f"API 连接失败（{base}）：{e.reason}") from None

        try:
            out = data["choices"][0]["message"]["content"]
        except (KeyError, IndexError):
            raise ValueError(f"API 返回异常：{json.dumps(data, ensure_ascii=False)[:500]}") from None

        result = _clean_output(out)
        _log_api(模型名称, True, len(result), len(system))
        return (result,)

NODE_CLASS_MAPPINGS = {
    "ExternalPromptEnhancer": ExternalPromptEnhancer,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ExternalPromptEnhancer": "Murphys 外部提示词增强 · 通用（技能 · 外部API）",
}
