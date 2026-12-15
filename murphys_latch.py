# -*- coding: utf-8 -*-
"""Murphys 自锁闩 · 通用：支持任意输入的自锁结构（连发/单发模式）。

语义：
- 启用自锁=关：不启用结构，每次排队原样直通输入（连发 / 大抽卡）。
- 启用自锁=开 + 自锁开关=关：直通本次输入并记录进进程内存储；
  前端在执行完成后自动把「自锁开关」翻为真（单发：每扣一次扳机确认一次）。
- 启用自锁=开 + 自锁开关=开：复用记录/冻结值，不直通新输入：
    STRING：手改的「锁定文本」优先，其次存储值；
    其他类型（MODEL/LATENT 等不可编辑源）：存储的原对象；
    「锁定文本」控件仅在 value 连接且链路类型为 STRING 时显示（前端联动）。
- 存储按 unique_id 隔离，进程内有效，重启 ComfyUI 清空。
"""

_LATCH_STORE: dict = {}  # uid -> (value, ts_ms)


class Any(str):
    """通配类型：与任何输入类型比较都视为匹配（同 VHS Unbatch / GoohaiAnyExists 做法）。"""

    def __ne__(self, other):
        return False

    def __eq__(self, other):
        return True

    # 定义 __eq__ 会让 Python 丢弃继承的 __hash__；不补回来则 Any 输出不可哈希，
    # ComfyUI 执行缓存键失效 → 锁定文本没变也整链重跑
    __hash__ = str.__hash__

    def __str__(self):
        return "*"


ANY = Any("*")


class MurphysLatch:
    """自锁闩：任意类型输入的连发/单发闸门。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "启用自锁": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "启用自锁结构。关=连发模式：每次排队原样直通输入（大抽卡）。开=进入单发语义（见「自锁开关」）。",
                }),
            },
            "optional": {
                "自锁开关": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "开=单发模式：复用已记录的冻结值，不直通新输入（锁定文本可编辑，STRING 时）。关=捕获本次输入后由前端自动翻回真；不满意时可手动切回关重新抽一次。仅在「启用自锁」开启时存在（前端物理增删）。",
                }),
                "锁定文本": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "tooltip": "锁定期间复用的成品提示词，可直接手改（优先于自动记录值）。仅当 value 输入连接且类型为 STRING 时存在；MODEL/LATENT 等不可编辑输入时移除。",
                }),
                "value": (ANY, {"tooltip": "任意类型输入（STRING/MODEL/LATENT/IMAGE…），自锁期间冻结复用。"}),
            },
            "hidden": {"unique_id": "UNIQUE_ID", "prompt": "PROMPT"},
        }

    RETURN_TYPES = (ANY,)
    RETURN_NAMES = ("value",)
    FUNCTION = "latch"
    CATEGORY = "Murphys Toolkit/自锁"
    DESCRIPTION = "任意输入的自锁闸门：连发（直通）/单发（冻结复用+可编辑文本）。"

    def latch(self, 启用自锁, 自锁开关=False, 锁定文本="", value=None, unique_id=None, prompt=None):
        uid = str(unique_id or "")
        if 自锁开关:
            # 单发锁定：手改文本优先 → 存储值 → 首次则捕获当前值
            if 锁定文本 and 锁定文本.strip():
                return (锁定文本,)
            if uid in _LATCH_STORE:
                return (_LATCH_STORE[uid][0],)
            if uid:
                import time as _t
                _LATCH_STORE[uid] = (value, int(_t.time() * 1000))
            return (value,)
        # 锁关：无论「启用自锁」为何状态都记录本次值（轮询据此回填锁定文本）
        if uid:
            import time as _t
            _LATCH_STORE[uid] = (value, int(_t.time() * 1000))
        # 锁关的每一轮都标记上游增强节点强制重抽：
        # 连发模式（启用自锁关）逐轮出新货；捕获轮标记对下一轮无害（锁定时上游被 mute 跳过）
        try:
            if isinstance(prompt, dict):
                ids = [k for k, v in prompt.items() if isinstance(v, dict) and v.get("class_type") == "ExternalPromptEnhancer"]
                if ids:
                    from .murphys_prompt_enhancer import mark_force_refresh
                    mark_force_refresh(ids)
        except Exception:
            pass
        return (value,)


NODE_CLASS_MAPPINGS = {
    "MurphysLatch": MurphysLatch,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "MurphysLatch": "Murphys 自锁闩 · 通用（任意输入）",
}
