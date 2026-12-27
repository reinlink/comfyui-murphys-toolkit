# -*- coding: utf-8 -*-
"""Murphys Toolkit — ComfyUI 自制插件工具包。

合并各节点模块，便于统一维护与发布：
- Murphys 外部提示词增强 · 通用（技能 · 外部API）  —— ExternalPromptEnhancer
- Murphys 自锁闩 · 通用（任意输入）               —— MurphysLatch
- Murphys Basalt 卸载模型                         —— BasaltUnload（显存/内存释放闸门）
- Murphys 深度清理显存与内存                       —— MurphysCleanMemory（easy cleanGpuUsed 增强克隆）
- Murphys 切换（布尔输出）                         —— MurphysSwitchBool（原生切换 + 布尔输出）
- Murphys 反向切换（布尔输出）                      —— MurphysRouteSwitch（反向切换：分流 + 布尔输出）
- Murphys 实时 LoRA 加载器                        —— MurphysRealtimeLoraLoader（文件夹实时拉取 + 逐条开关/强度 + 总开关 + C站信息/触发词）

服务端路由（提示词增强配套）：
- GET  /externalprompt/skills
- POST /externalprompt/import_skill  {name, content}
- POST /externalprompt/models        {base_url, api_key}

实时 LoRA 加载器路由：
- POST /murphyslora/list_dir      {path}       → 页内文件夹窗口目录列举（空路径=盘符）
- POST /murphyslora/scan          {folder}
- POST /murphyslora/civitai       {path}
- POST /murphyslora/trigger_words {paths}
"""

import re

from aiohttp import web
from server import PromptServer

from .murphys_prompt_enhancer import (
    SKILLS_DIR,
    list_skills,
    fetch_models_proxy,
    set_models_cache,
    NODE_CLASS_MAPPINGS as _ENH_MAP,
    NODE_DISPLAY_NAME_MAPPINGS as _ENH_DISP,
)
from .murphys_latch import (
    NODE_CLASS_MAPPINGS as _LT_MAP,
    NODE_DISPLAY_NAME_MAPPINGS as _LT_DISP,
)
from .murphys_basalt_unload import (
    NODE_CLASS_MAPPINGS as _BS_MAP,
    NODE_DISPLAY_NAME_MAPPINGS as _BS_DISP,
)
from .murphys_clean_memory import (
    NODE_CLASS_MAPPINGS as _CM_MAP,
    NODE_DISPLAY_NAME_MAPPINGS as _CM_DISP,
)
from .murphys_bool_switch import (
    NODE_CLASS_MAPPINGS as _BSW_MAP,
    NODE_DISPLAY_NAME_MAPPINGS as _BSW_DISP,
)
from .murphys_route_switch import (
    NODE_CLASS_MAPPINGS as _RS_MAP,
    NODE_DISPLAY_NAME_MAPPINGS as _RS_DISP,
)
from .murphys_lora_loader import (
    NODE_CLASS_MAPPINGS as _LRL_MAP,
    NODE_DISPLAY_NAME_MAPPINGS as _LRL_DISP,
)

NODE_CLASS_MAPPINGS = {**_ENH_MAP, **_LT_MAP, **_BS_MAP, **_CM_MAP, **_BSW_MAP, **_RS_MAP, **_LRL_MAP}
NODE_DISPLAY_NAME_MAPPINGS = {**_ENH_DISP, **_LT_DISP, **_BS_DISP, **_CM_DISP, **_BSW_DISP, **_RS_DISP, **_LRL_DISP}
WEB_DIRECTORY = "./web/js"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]


@PromptServer.instance.routes.get("/externalprompt/skills")
async def ep_list_skills(request):
    return web.json_response({"skills": list_skills()})


@PromptServer.instance.routes.post("/externalprompt/import_skill")
async def ep_import_skill(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "invalid json"}, status=400)
    name = str(body.get("name", "")).strip()
    content = str(body.get("content", ""))
    if not name or not content:
        return web.json_response({"ok": False, "error": "name/content required"}, status=400)
    name = re.sub(r"[^\w\u4e00-\u9fff-]", "_", name)[:64]
    skill_dir = SKILLS_DIR / name
    skill_dir.mkdir(parents=True, exist_ok=True)
    (skill_dir / "SKILL.md").write_text(content, encoding="utf-8")
    return web.json_response({"ok": True, "name": name, "skills": list_skills()})


@PromptServer.instance.routes.post("/externalprompt/force_refresh")
async def ep_force_refresh(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "invalid json"}, status=400)
    ids = [str(i) for i in (body.get("ids") or [])]
    if ids:
        from .murphys_prompt_enhancer import mark_force_refresh
        mark_force_refresh(ids)
    return web.json_response({"ok": True, "marked": ids})


_MUTE_DEBUG: dict = {}


@PromptServer.instance.routes.post("/externalprompt/mute_debug")
async def ep_mute_debug(request):
    try:
        _MUTE_DEBUG.update(await request.json())
    except Exception:
        pass
    return web.json_response({"ok": True})


@PromptServer.instance.routes.get("/externalprompt/mute_debug")
async def ep_mute_debug_get(request):
    return web.json_response({"ok": True, "debug": _MUTE_DEBUG})


@PromptServer.instance.routes.post("/externalprompt/basalt_unload")
async def ep_basalt_unload(request):
    import os as _os
    import urllib.request as _ur
    port = _os.environ.get("MURPHYS_BASALT_PORT", "8081")
    try:
        req = _ur.Request("http://127.0.0.1:{}/v1/unload".format(port), data=b"{}", headers={"Content-Type": "application/json"}, method="POST")
        with _ur.urlopen(req, timeout=30) as r:
            body = r.read(512).decode("utf-8", "replace")
        return web.json_response({"ok": True, "resp": body[:200]})
    except Exception as e:
        return web.json_response({"ok": False, "error": str(e)})


@PromptServer.instance.routes.get("/externalprompt/api_log")
async def ep_api_log(request):
    from .murphys_prompt_enhancer import _API_LOG
    return web.json_response({"ok": True, "log": list(_API_LOG)})


@PromptServer.instance.routes.get("/externalprompt/latch_state")
async def ep_latch_state(request):
    from .murphys_latch import _LATCH_STORE
    uid = request.query.get("id", "")
    ent = _LATCH_STORE.get(uid)
    if not ent:
        return web.json_response({"ok": True, "state": None})
    value, ts = ent
    return web.json_response({"ok": True, "state": {"value": value, "ts": ts}})


@PromptServer.instance.routes.post("/externalprompt/models")
async def ep_models(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "invalid json"}, status=400)
    base_url = str(body.get("base_url", "")).strip().rstrip("/")
    api_key = str(body.get("api_key", "")).strip()
    if not base_url:
        return web.json_response({"ok": False, "error": "base_url required"}, status=400)
    try:
        ids = await fetch_models_proxy(base_url, api_key)
        set_models_cache(ids)
        return web.json_response({"ok": True, "models": ids})
    except Exception as e:
        return web.json_response({"ok": False, "error": str(e)}, status=502)
