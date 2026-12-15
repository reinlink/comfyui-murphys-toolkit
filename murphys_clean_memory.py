# -*- coding: utf-8 -*-
r"""ComfyUI 节点：深度清理显存 + 系统内存（easy cleanGpuUsed 的增强克隆）。

847（easy cleanGpuUsed）= gc.collect + mm.unload_all_models + mm.soft_empty_cache + remove_cache('*')，
释放的主要是显存；内存不下来的常见原因：
1. gc 只跑一遍，循环引用与碎片回收不彻底；
2. current_loaded_models 里残留死模型句柄（核心自带 cleanup_models 处理）；
3. ComfyUI 核心执行缓存（execution.py CacheSet → LRUCache）在 RAM 里扣着图像/latent 张量，
   847 不清它——清它也会清掉节点复用缓存，所以做成可选开关（默认关）。

本节点默认执行：
- mm.cleanup_models_gc() / cleanup_models()  —— 清理死模型句柄；
- mm.unload_all_models()                     —— 全量卸载（显存 + CPU 卸载权重副本）；
- gc.collect() ×3                            —— 多轮破循环引用（内存）；
- mm.soft_empty_cache(force=True) + torch.cuda.empty_cache()/ipc_collect() —— 显存缓存块；
- 可选「清理easy-use缓存」（默认开，等价 847 的 remove_cache('*')）；
- 可选「清理ComfyUI节点缓存」（默认关，释放 RAM 最多，但会清掉复用缓存）。

ANY 直通：输入/输出均为 "*" 通配（与 BasaltUnload 同款），可插在任意连线上。
控制台打印清理前后的显存/内存对比，便于验证效果。
"""

import gc
import sys


class Any(str):
    """通配输出类型：与任何输入类型比较都视为匹配（同 VHS Unbatch 的做法）。"""

    def __ne__(self, other):
        return False

    __hash__ = str.__hash__


def _log(msg):
    print("[MurphysCleanMemory] {}".format(msg))


def _mem_snapshot():
    """返回显存已用/总量与系统内存已用/总量的可读快照串。"""
    parts = []
    try:
        import torch
        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            parts.append("VRAM {:.0f}/{:.0f} MiB".format((total - free) / 1048576.0, total / 1048576.0))
    except Exception:
        pass
    try:
        import ctypes

        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]

        st = MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))
        used_gib = (st.ullTotalPhys - st.ullAvailPhys) / 1073741824.0
        parts.append("RAM {:.1f}/{:.1f} GiB".format(used_gib, st.ullTotalPhys / 1073741824.0))
    except Exception:
        pass
    return "  ".join(parts) if parts else "(无快照)"


def _purge_cache_obj(c, depth=0):
    """递归清空 BasicCache/LRUCache/RAMPressureCache 的内部 dict（核心没有 clear 方法）。"""
    if depth > 4 or c is None:
        return
    subs = getattr(c, "subcaches", None)
    if isinstance(subs, dict):
        for v in list(subs.values()):
            _purge_cache_obj(v, depth + 1)
        subs.clear()
    for attr in ("cache", "used_generation", "children"):
        d = getattr(c, attr, None)
        if isinstance(d, dict):
            d.clear()


def _clear_core_caches():
    """gc 扫描 execution.CacheSet 实例并清空其缓存；返回处理个数。"""
    execution = sys.modules.get("execution")
    if execution is None:
        try:
            import execution  # ComfyUI 根目录在 sys.path 上
        except Exception:
            return 0
    cls = getattr(execution, "CacheSet", None)
    if cls is None:
        return 0
    found = 0
    for obj in gc.get_objects():
        if isinstance(obj, cls):
            for c in getattr(obj, "all", None) or []:
                _purge_cache_obj(c)
            found += 1
    return found


def _clear_easy_use_cache():
    """清 easy-use 的 TaggedCache（等价其 remove_cache('*')）。先找模块，再鸭子类型兜底。"""
    for name, mod in list(sys.modules.items()):
        if name.endswith("libs.cache"):
            rc = getattr(mod, "remove_cache", None)
            if callable(rc):
                try:
                    rc("*")
                    return True
                except Exception as e:
                    _log("easy-use 缓存清理失败: {}".format(e))
    hit = False
    try:
        for obj in gc.get_objects():
            if type(obj).__name__ == "TaggedCache" and isinstance(getattr(obj, "_data", None), dict):
                obj._data.clear()
                hit = True
    except Exception:
        pass
    return hit


class MurphysCleanMemory:
    """深度清理显存 + 系统内存 → 直通。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "data": ("*", {
                    "tooltip": "任意类型输入，原样直通：先做显存+内存清理，再放行给下游",
                }),
                "清理easy-use缓存": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "清空 easy-use 的 TaggedCache（图像/latent 张量缓存，等价 847 的 remove_cache('*')），默认开",
                }),
                "清理ComfyUI节点缓存": ("BOOLEAN", {
                    "default": False,
                    "tooltip": "清空 ComfyUI 核心执行缓存（RAM 里扣着的图像/latent 输出张量，释放内存最多，但会清掉节点复用缓存），默认关",
                }),
            }
        }

    RETURN_TYPES = (Any("*"),)
    RETURN_NAMES = ("data",)
    FUNCTION = "clean_and_pass"
    CATEGORY = "Murphys Toolkit/显存"
    DESCRIPTION = (
        "easy cleanGpuUsed 增强克隆：卸载全部模型 + 多轮 gc + 显存缓存块清理，"
        "可选清 easy-use 缓存与 ComfyUI 节点缓存（内存大头）。完成后直通下游。"
    )

    def clean_and_pass(self, data, **kw):
        clean_easy = bool(kw.get("清理easy-use缓存", True))
        clean_core = bool(kw.get("清理ComfyUI节点缓存", False))
        before = _mem_snapshot()
        try:
            import comfy.model_management as mm
            mm.cleanup_models_gc()
            mm.cleanup_models()
            mm.unload_all_models()
        except Exception as e:
            _log("模型卸载异常（继续执行）: {}".format(e))
        for _ in range(3):
            gc.collect()
        try:
            import comfy.model_management as mm
            mm.soft_empty_cache(force=True)
        except Exception:
            pass
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.synchronize()
                torch.cuda.empty_cache()
                torch.cuda.ipc_collect()
        except Exception:
            pass
        if clean_easy:
            ok = _clear_easy_use_cache()
            _log("easy-use 缓存: {}".format("已清" if ok else "未找到/跳过"))
        if clean_core:
            n = _clear_core_caches()
            _log("ComfyUI 节点缓存: 已清 {} 个 CacheSet".format(n))
        gc.collect()
        _log("清理前 [{}] → 清理后 [{}]".format(before, _mem_snapshot()))
        return (data,)


NODE_CLASS_MAPPINGS = {
    "MurphysCleanMemory": MurphysCleanMemory,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MurphysCleanMemory": "Murphys 深度清理显存与内存",
}
