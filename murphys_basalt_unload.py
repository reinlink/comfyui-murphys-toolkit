# -*- coding: utf-8 -*-
r"""ComfyUI 节点：卸载本机 basalt 服务已加载的模型，等待若干秒后放行。

参考 I:\Local-LLM\basalt\卸载当前模型.cmd 的实现：
    POST http://127.0.0.1:<port>/v1/unload  (JSON body {})
    然后等待 N 秒（给显存释放留时间），再把输入原样直通给下游。

设计要点：
- ANY 直通：输入/输出均为 "*" 通配类型（与 VideoHelperSuite Unbatch 同款 Any 包装），
  可插在任意一条连线上执行；下游节点在本节点完成后才会执行，天然形成"闸门"。
- IS_CHANGED 返回 NaN：强制缓存失效，保证每次排队运行都真正执行卸载，
  而不是被 ComfyUI 的输出缓存跳过。
- 卸载失败（服务未启动/端口不通）视为"无模型可卸"，打控制台警告后照常放行。
"""

import time
import urllib.request


class Any(str):
    """通配输出类型：与任何输入类型比较都视为匹配（同 VHS Unbatch 的做法）。"""

    def __ne__(self, other):
        return False

    __hash__ = str.__hash__


class BasaltUnload:
    """卸载 basalt 当前模型 -> 等待 -> 直通。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "data": ("*", {
                    "tooltip": "任意类型输入，原样直通：先卸载 basalt 模型并等待指定秒数，再放行给下游",
                }),
                "port": ("INT", {
                    "default": 8081,
                    "min": 1,
                    "max": 65535,
                    "step": 1,
                    "tooltip": "basalt 服务的 API 端口（默认 8081）",
                }),
                "wait_seconds": ("FLOAT", {
                    "default": 3.0,
                    "min": 0.0,
                    "max": 600.0,
                    "step": 0.5,
                    "tooltip": "卸载请求后等待的秒数，给显存释放留时间（默认 3 秒，对应 卸载当前模型.cmd 的 timeout /t 3）",
                }),
            }
        }

    RETURN_TYPES = (Any("*"),)
    RETURN_NAMES = ("data",)
    FUNCTION = "unload_and_pass"
    CATEGORY = "Murphys Toolkit/显存"
    DESCRIPTION = (
        "POST /v1/unload 卸载本机 basalt 服务当前已加载的模型，"
        "等待 wait_seconds 秒后把 data 原样放行给下游。"
        "服务连不通时视为无模型可卸，仅打印警告并照常放行。"
    )

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # NaN != NaN -> 缓存永远失效，保证每次排队运行都执行卸载
        return float("NaN")

    def unload_and_pass(self, data, port, wait_seconds):
        wait = self._sleep_seconds(wait_seconds)
        self._unload(port)
        if wait > 0:
            time.sleep(wait)
        return (data,)

    @staticmethod
    def _sleep_seconds(wait_seconds):
        try:
            wait = float(wait_seconds)
        except (TypeError, ValueError):
            wait = 3.0
        return max(0.0, wait)

    @staticmethod
    def _unload(port):
        try:
            port = int(port)
        except (TypeError, ValueError):
            print("[BasaltUnload] 端口无效（{!r}），跳过卸载，照常放行".format(port))
            return
        url = "http://127.0.0.1:{}/v1/unload".format(port)
        req = urllib.request.Request(
            url,
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                body = resp.read(512).decode("utf-8", "replace").strip()
                print("[BasaltUnload] {} -> HTTP {} {}".format(url, resp.status, body))
        except Exception as e:
            print(
                "[BasaltUnload] 卸载请求失败（服务可能未运行，视为无模型可卸，继续放行）: "
                "{} -> {}".format(url, e)
            )


NODE_CLASS_MAPPINGS = {
    "BasaltUnload": BasaltUnload,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "BasaltUnload": "Murphys Basalt 卸载模型",
}

