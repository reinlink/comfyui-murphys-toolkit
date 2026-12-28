# -*- coding: utf-8 -*-
"""Murphys 实时 LoRA 加载器：文件夹实时拉取 + 逐条开关/强度 + 总开关 + C站(Civitai)信息与触发词。

后端职责：
- 节点执行：按前端面板状态（lora_panel 额外输入 = JSON 字符串，由 web/js/murphys_lora_loader.js 自绘面板序列化；
  已声明进 INPUT_TYPES.optional——comfy 执行器只把声明过的输入传给节点函数，未声明的会被静默丢弃）
  逐个加载启用的 LoRA。用绝对路径直载（comfy.utils.load_torch_file + comfy.sd.load_lora_for_models，
  与核心 LoraLoader 内部一致），绕过 folder_paths 解析，因此任意文件夹都可用。
- 路由（导入时注册）：
  - POST /murphyslora/scan          {folder}      -> {ok, folder, loras:[{name,rel,path,size}]}
  - POST /murphyslora/civitai       {path}        -> {ok, info:{...}}   sha256 -> Civitai by-hash，内存缓存
  - POST /murphyslora/trigger_words {paths:[...]} -> {ok, words, missing:[...]}  启用 LoRA 触发词去重合并

显示名称只给 basename（重名时退回相对路径），完整路径只留在数据里供后端加载。
"""

import asyncio
import hashlib
import json
import logging
import os
import re
from collections import Counter

import aiohttp
from aiohttp import web
from server import PromptServer

_ROUTE_PREFIX = "/murphyslora"
_CIVI_BASE = "https://civitai.com/api/v1/model-versions/by-hash/"
_SHA_CHUNK = 1 << 22  # 4 MiB
_CIVI_CONCURRENCY = 4
_MAX_TRIGGER_PATHS = 32
_EXT_FALLBACK = (".safetensors", ".ckpt", ".pt", ".bin")

# path -> (mtime, size, sha256)：文件变动（mtime/size）即失效重算
_SHA_CACHE: dict = {}
# sha256 -> Civitai info dict（进程内有效；404 结果也缓存，瞬时错误不缓存）
_CIVI_CACHE: dict = {}
# 单条已加载 LoRA 缓存 (path, state_dict, metadata)，与核心 LoraLoader.loaded_lora 同策略
_LAST_LORA: tuple = (None, None, None)


def _lora_extensions() -> set:
    """跟随 ComfyUI loras 目录注册的扩展名白名单（装了 GGUF 插件时自动兼容 .gguf）。"""
    try:
        import folder_paths
        exts = folder_paths.folder_names_and_paths.get("loras", ([], ()))[1]
        exts = {str(e).lower() for e in exts} if exts else set()
    except Exception:
        exts = set()
    return exts or set(_EXT_FALLBACK)


def scan_folder(folder: str) -> list:
    """递归扫描文件夹返回 LoRA 文件清单；rel 作键、basename 作显示名（重名退回相对路径去扩展名）。"""
    folder = os.path.normpath(str(folder).strip().strip('"'))
    if not folder:
        raise ValueError("文件夹路径为空")
    if not os.path.isdir(folder):
        raise ValueError("文件夹不存在: " + folder)
    exts = _lora_extensions()
    found = []
    for root, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for fn in sorted(files):
            if os.path.splitext(fn)[1].lower() in exts:
                p = os.path.join(root, fn)
                try:
                    size = os.path.getsize(p)
                except OSError:
                    continue
                rel = os.path.relpath(p, folder).replace(os.sep, "/")
                found.append((rel, p, size))
    found.sort(key=lambda t: t[0].lower())
    base_counts = Counter(os.path.splitext(os.path.basename(p))[0].lower() for _, p, _ in found)
    loras = []
    for rel, p, size in found:
        base = os.path.splitext(os.path.basename(p))[0]
        name = base if base_counts[base.lower()] == 1 else os.path.splitext(rel)[0]
        loras.append({"name": name, "rel": rel, "path": p, "size": size})
    return loras


def _sha256_of(path: str) -> str:
    """文件 sha256（按 mtime+size 缓存）——Civitai by-hash 查询的钥匙。"""
    st = os.stat(path)
    ent = _SHA_CACHE.get(path)
    if ent is not None and ent[0] == st.st_mtime and ent[1] == st.st_size:
        return ent[2]
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(_SHA_CHUNK)
            if not chunk:
                break
            h.update(chunk)
    digest = h.hexdigest()
    _SHA_CACHE[path] = (st.st_mtime, st.st_size, digest)
    return digest


def _resolve_proxy():
    """Civitai 查询的代理：env（MURPHYS_CIVI_PROXY / HTTPS_PROXY / https_proxy）优先，
    其次 Windows 用户级 IE 代理设置（ProxyEnable=1 时的 ProxyServer）；都无则直连。
    """
    for k in ("MURPHYS_CIVI_PROXY", "HTTPS_PROXY", "https_proxy"):
        v = os.environ.get(k)
        if v:
            return v if "://" in v else "http://" + v
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Internet Settings") as k:
            enable, _ = winreg.QueryValueEx(k, "ProxyEnable")
            if not enable:
                return None
            server, _ = winreg.QueryValueEx(k, "ProxyServer")
        server = str(server or "").strip()
        if not server:
            return None
        for part in server.split(";"):
            if part.lower().startswith("https="):
                v = part.split("=", 1)[1].strip()
                return v if "://" in v else "http://" + v
        if "=" in server:
            return None
        return server if "://" in server else "http://" + server
    except Exception:
        return None


_LOCAL_TRIGGER_HINTS = ("trigger", "触发")
_WRAP_RE = re.compile(r"<([a-zA-Z_][\w-]*)(?:\s[^>]*)?>([^<]+)</\1>")
_LOCAL_DOC_KEYS = frozenset((
    "comments", "comment", "ss_training_comment", "description", "modelspec.description",
    "ss_documentation", "documentation", "notes", "ss_notes", "usage", "how_to_use",
))


def _collapse_newlines(text) -> str:
    """清除换行：末尾换行直接删；中间换行（含连续多个）统一换成 ", "。"""
    t = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    t = re.sub(r"\n+$", "", t)
    t = re.sub(r"\n+", ", ", t)
    t = re.sub(r",\s*,", ",", t)
    return t


def _tokenize_trigger_words(value: str):
    """逗号/换行/顿号/分号/竖线分隔的词表；超长 token（疑似散文）跳过。"""
    toks = []
    for part in re.split(r"[,\n;、|]+", value):
        t = part.strip().strip("'\"")
        if t and len(t) <= 60 and t.lower() not in ("none", "null", "nan"):
            toks.append(t)
    return toks


def _local_trigger_info(path: str) -> dict:
    """safetensors 头部元数据读触发词/作者/底模（自练 LoRA 未上 C 站时兜底）；只读头部不加载张量。"""
    out = {"words": [], "author": None, "baseModel": None, "outputName": None}
    metadata = {}
    try:
        from safetensors import safe_open
        with safe_open(path, framework="pt") as f:
            metadata = f.metadata() or {}
    except Exception:
        return out
    for k, v in metadata.items():
        kl = str(k).lower()
        if kl in ("ss_output_name", "name"):
            out["outputName"] = out["outputName"] or str(v)
        elif kl == "author":
            out["author"] = str(v)
        elif kl in ("ss_base_model_version", "base_model"):
            out["baseModel"] = str(v)
    for k, v in metadata.items():
        kl = str(k).lower()
        if not isinstance(v, str):
            continue
        hinted = any(h in kl for h in _LOCAL_TRIGGER_HINTS)
        doc = kl in _LOCAL_DOC_KEYS or kl.endswith(".description")
        if hinted or doc:
            wraps = _WRAP_RE.findall(v)
            if wraps:
                # <style>xx</style> / <artists>xx</artists> 类包装标签：取内层文本作触发词
                for _tag, inner in wraps:
                    t = inner.strip()
                    if t and len(t) <= 60 and t.lower() not in ("none", "null", "nan") and t not in out["words"]:
                        out["words"].append(t)
            else:
                for t in _tokenize_trigger_words(v):
                    if t not in out["words"]:
                        out["words"].append(t)
    return out


async def _civitai_by_hash(sha: str) -> dict:
    """sha256 -> Civitai model-version 信息（内存缓存；404=确实不在 C 站，也缓存）。"""
    ent = _CIVI_CACHE.get(sha)
    if ent is not None:
        return ent
    timeout = aiohttp.ClientTimeout(total=20)
    try:
        async with aiohttp.ClientSession(timeout=timeout, proxy=_resolve_proxy()) as session:
            async with session.get(_CIVI_BASE + sha) as resp:
                if resp.status == 404:
                    info = {"found": False, "status": 404}
                    _CIVI_CACHE[sha] = info
                    return info
                if resp.status != 200:
                    return {"found": False, "error": "Civitai HTTP " + str(resp.status)}
                j = await resp.json(content_type=None)
    except Exception as e:
        msg = str(e).strip() or type(e).__name__
        return {"found": False, "error": msg + "（Civitai 连接失败，检查代理/网络）"}
    model = j.get("model") or {}
    creator = model.get("creator")
    if isinstance(creator, str):
        creator_name = creator
    elif isinstance(creator, dict):
        creator_name = creator.get("username") or creator.get("name")
    else:
        creator_name = None
    stats = j.get("stats") or {}
    mid = model.get("id") or j.get("modelId")
    images = []
    for im in j.get("images") or []:
        u = im.get("url") if isinstance(im, dict) else None
        if u:
            images.append(u)
        if len(images) >= 6:
            break
    info = {
        "found": True,
        "versionName": j.get("name"),
        "modelName": model.get("name"),
        "creator": creator_name,
        "baseModel": j.get("baseModel"),
        "trainedWords": [str(w).strip() for w in (j.get("trainedWords") or []) if str(w).strip()],
        "images": images,
        "downloadCount": stats.get("downloadCount"),
        "ratingCount": stats.get("ratingCount"),
        "rating": stats.get("rating"),
        "nsfw": j.get("nsfw"),
        "modelUrl": ("https://civitai.com/models/" + str(mid)) if mid else None,
    }
    _CIVI_CACHE[sha] = info
    return info


def _list_dir(path: str) -> dict:
    """页内文件夹窗口的目录列举：空路径→盘符列表；否则子目录 + parent（面包屑用）。"""
    import string
    path = str(path or "").strip()
    if not path:
        drives = [c + ":\\" for c in string.ascii_uppercase if os.path.isdir(c + ":\\")]
        # 运行中实例注册的 loras 目录（可移植，不硬编码）：页内窗口空路径首开时定位用它
        default_loras = None
        try:
            import folder_paths
            dirs = list(folder_paths.get_folder_paths("loras") or [])
            if not dirs:
                dirs = list(folder_paths.folder_names_and_paths.get("loras", ([], ()))[0] or [])
            default_loras = dirs[0] if dirs else None
        except Exception:
            default_loras = None
        return {"path": "", "parent": None, "default_loras": default_loras,
                "entries": [{"name": d, "path": d, "is_dir": True} for d in drives]}
    path = os.path.normpath(path)
    if not os.path.isdir(path):
        raise ValueError("目录不存在: " + path)
    try:
        names = sorted(os.listdir(path), key=lambda s: s.lower())
    except Exception as e:
        raise ValueError("无法读取目录: " + str(e))
    entries = []
    for n in names:
        if n.startswith("."):
            continue
        p = os.path.join(path, n)
        if os.path.isdir(p):
            entries.append({"name": n, "path": p, "is_dir": True})
    parent = os.path.dirname(path)
    return {"path": path, "parent": parent or None, "entries": entries}


@PromptServer.instance.routes.post(_ROUTE_PREFIX + "/list_dir")
async def _route_list_dir(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "invalid json"}, status=400)
    path = str(body.get("path", ""))
    try:
        info = await asyncio.to_thread(_list_dir, path)
    except Exception as e:
        return web.json_response({"ok": False, "error": str(e)})
    return web.json_response({"ok": True, **info})


@PromptServer.instance.routes.post(_ROUTE_PREFIX + "/scan")
async def _route_scan(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "invalid json"}, status=400)
    folder = str(body.get("folder", ""))
    if not folder.strip():
        return web.json_response({"ok": False, "error": "folder required"}, status=400)
    try:
        loras = await asyncio.to_thread(scan_folder, folder)
    except Exception as e:
        return web.json_response({"ok": False, "error": str(e)})
    return web.json_response({"ok": True, "folder": os.path.normpath(folder.strip().strip('"')), "loras": loras})


@PromptServer.instance.routes.post(_ROUTE_PREFIX + "/civitai")
async def _route_civitai(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "invalid json"}, status=400)
    path = str(body.get("path", ""))
    if not path or not os.path.isfile(path):
        return web.json_response({"ok": False, "error": "文件不存在: " + path}, status=400)
    try:
        sha = await asyncio.to_thread(_sha256_of, path)
    except Exception as e:
        return web.json_response({"ok": False, "error": str(e)})
    info = await _civitai_by_hash(sha)
    local = await asyncio.to_thread(_local_trigger_info, path)
    info = dict(info)
    info["local"] = local
    return web.json_response({"ok": True, "info": info})


@PromptServer.instance.routes.post(_ROUTE_PREFIX + "/trigger_words")
async def _route_trigger_words(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "invalid json"}, status=400)
    paths = [str(p) for p in (body.get("paths") or []) if p][:_MAX_TRIGGER_PATHS]
    if not paths:
        return web.json_response({"ok": False, "error": "paths required"}, status=400)
    sem = asyncio.Semaphore(_CIVI_CONCURRENCY)

    async def _one(p):
        if not os.path.isfile(p):
            return (p, None)
        async with sem:
            try:
                sha = await asyncio.to_thread(_sha256_of, p)
                return (p, await _civitai_by_hash(sha))
            except Exception:
                return (p, None)

    results = await asyncio.gather(*(_one(p) for p in paths))
    segments, missing, no_words, local_names = [], [], [], []

    for p, info in results:
        base = os.path.basename(p)
        found = bool(info and info.get("found"))
        tw = (info.get("trainedWords") or []) if found else []
        seg = [str(w).strip() for w in tw if str(w).strip()]
        if not seg:
            local = _local_trigger_info(p)  # 头部读取，毫秒级
            seg = list(local.get("words") or [])
            if seg:
                local_names.append(base)
            elif found:
                no_words.append(base)
            else:
                missing.append(base)
        if seg:
            segments.append(", ".join(seg))
    # 每个 LoRA 一段、换行分隔：多角色场景能分清各自的触发词从哪开始
    return web.json_response({"ok": True, "words": "\n".join(segments), "missing": missing, "no_words": no_words, "local": local_names})


class MurphysRealtimeLoraLoader:
    """实时 LoRA 加载器：面板状态由前端自绘 widget 序列化（lora_panel 输入），执行时逐个加载启用的 LoRA。

    面板行为（前端实现）：文件夹拉取列表、每行开关+强度、总开关全开全关、C 站信息弹窗、
    触发词获取到可编辑文本框；本节点只负责按状态加载与直通触发词文本。
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL", {"tooltip": "要施加 LoRA 的扩散模型。"}),
                "文件夹": ("STRING", {"default": "", "tooltip": "LoRA 文件夹绝对路径；填好后点面板上的「🔄 拉取列表」实时扫描（含子目录）。"}),
                "清除触发词换行": ("BOOLEAN", {"default": False, "tooltip": "开：输出时把触发词里的换行统一换成「, 」（连续换行合一处、末尾换行清除）；编辑框本身始终保留换行分段便于编辑；关：输出保留换行。"}),
                "触发词": ("STRING", {"default": "", "multiline": True, "tooltip": "「✨ 获取触发词」自动填入（每个 LoRA 一段、换行分隔），可手动修改；开「清除触发词换行」后换行统一换成「, 」；内容从「触发词」输出口输出。"}),
            },
            "optional": {
                "clip": ("CLIP", {"tooltip": "可选：接上则照常施加 LoRA 的文本编码器侧权重（触发词的关联就存在这一侧）；不接（CLIP 直连文本编码的旧接法）则只施加模型侧 + CLIP 直通，控制台会提醒。"}),
                "lora_panel": ("STRING", {"default": "{}", "tooltip": "前端自绘面板序列化的 JSON 字符串（自动维护，无需手填）；后端解析后逐个加载启用的 LoRA。必须声明在 INPUT_TYPES 里，comfy 执行器才会把它传给节点函数（未声明的额外输入会被静默丢弃）。"}),
            },
        }

    RETURN_TYPES = ("MODEL", "CLIP", "STRING")
    RETURN_NAMES = ("MODEL", "CLIP", "触发词")
    OUTPUT_TOOLTIPS = ("施加 LoRA 后的模型。", "施加 LoRA 后的 CLIP。", "触发词编辑框的当前内容（原样直通，供拼提示词）。")
    FUNCTION = "load"
    CATEGORY = "Murphys Toolkit/LoRA"
    DESCRIPTION = "实时 LoRA 加载器：文件夹实时拉取列表，每个 LoRA 独立开关/强度，总开关全开全关，C 站信息查询与触发词获取；触发词编辑框内容从输出口直通。"
    SEARCH_ALIASES = ["lora", "lora loader", "实时 lora", "lora 加载器"]

    def load(self, model, clip=None, 文件夹="", 清除触发词换行=False, 触发词="", **kwargs):
        panel = kwargs.get("lora_panel")
        if isinstance(panel, str):
            try:
                panel = json.loads(panel)
            except Exception:
                panel = {}
        if not isinstance(panel, dict):
            panel = {}
            if "lora_panel" not in kwargs:
                logging.warning("[Murphys 实时 LoRA 加载器] lora_panel 没到后端 — 本次不会加载任何 LoRA")
        rows = panel.get("rows")
        if not isinstance(rows, list):
            rows = []
        applied = 0
        skipped = []
        clip_missing = False
        for row in rows:
            if not isinstance(row, dict) or row.get("on") is False:
                continue
            try:
                strength = float(row.get("strength", 1.0))
            except (TypeError, ValueError):
                strength = 1.0
            if strength == 0.0:
                continue
            path = self._resolve_path(row, 文件夹)
            if path is None:
                skipped.append(str(row.get("name") or row.get("rel") or "?"))
                continue
            lora, metadata = self._load_state(path)
            if lora is None:
                skipped.append(str(row.get("name") or "?"))
                continue
            import comfy.sd
            strength_clip = strength if clip is not None else 0.0
            model, clip = comfy.sd.load_lora_for_models(
                model, clip, lora, strength, strength_clip, lora_metadata=metadata
            )
            applied += 1
            if clip is None:
                clip_missing = True
        if clip_missing and applied:
            logging.warning("[Murphys 实时 LoRA 加载器] CLIP 未接：本次只施加了模型侧（LoRA 文本编码器侧权重被跳过）。")
        if skipped:
            logging.warning("[Murphys 实时 LoRA 加载器] 跳过（未找到或加载失败）: " + ", ".join(skipped[:8]))
        if rows:
            logging.info("[Murphys 实时 LoRA 加载器] 本次施加 %d 个 LoRA，跳过 %d 个", applied, len(skipped))
        out = 触发词 if isinstance(触发词, str) else ""
        if 清除触发词换行:
            out = _collapse_newlines(out)
        return (model, clip, out)

    @staticmethod
    def _resolve_path(row, 文件夹):
        """优先用扫描时记录的绝对路径；文件被移动时退回 文件夹+相对路径 再解析。"""
        path = row.get("path")
        if path and os.path.isfile(path):
            return path
        rel = row.get("rel")
        if rel and 文件夹:
            p = os.path.join(os.path.normpath(str(文件夹).strip().strip('"')), *str(rel).split("/"))
            if os.path.isfile(p):
                return p
        return None

    @staticmethod
    def _load_state(path):
        global _LAST_LORA
        import comfy.utils
        if _LAST_LORA[0] == path:
            return _LAST_LORA[1], _LAST_LORA[2]
        try:
            lora, metadata = comfy.utils.load_torch_file(path, safe_load=True, return_metadata=True)
        except Exception as e:
            logging.warning("[Murphys 实时 LoRA 加载器] 加载失败 {} : {}".format(path, e))
            return None, None
        _LAST_LORA = (path, lora, metadata)
        return lora, metadata


NODE_CLASS_MAPPINGS = {
    "MurphysRealtimeLoraLoader": MurphysRealtimeLoraLoader,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "MurphysRealtimeLoraLoader": "Murphys 实时 LoRA 加载器",
}
