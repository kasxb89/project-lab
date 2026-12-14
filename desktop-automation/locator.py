"""Match a control template against a local image without interacting with a desktop."""
import argparse
from typing import Optional

import cv2
import numpy as np
from PIL import Image


class ImageEngine:
    @staticmethod
    def pil_to_cv2(pil_img):
        return cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)

    @staticmethod
    def match_template(screen: Image.Image, template: Image.Image,
                       confidence=0.85) -> Optional[tuple[int,int,float]]:
        """标准模板匹配"""
        if template.width < 3 or template.height < 3:
            return None
        s = ImageEngine.pil_to_cv2(screen)
        t = ImageEngine.pil_to_cv2(template)
        th, tw = t.shape[:2]
        sh, sw = s.shape[:2]
        if th > sh or tw > sw or np.ptp(t, axis=(0, 1)).max() == 0:
            return None
        res = cv2.matchTemplate(s, t, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if max_val >= confidence:
            return (max_loc[0] + tw // 2, max_loc[1] + th // 2, float(max_val))
        return None

    @staticmethod
    def match_multiscale(screen: Image.Image, template: Image.Image,
                         scales=(0.9, 0.95, 1.0, 1.05, 1.1),
                         confidence=0.82) -> Optional[tuple[int,int,float,float]]:
        """
        多尺度模板匹配。
        返回 (x, y, scale, confidence) 或 None
        """
        s = ImageEngine.pil_to_cv2(screen)
        t_orig = ImageEngine.pil_to_cv2(template)
        best = None  # (x, y, scale, conf)

        for scale in scales:
            tw = int(t_orig.shape[1] * scale)
            th = int(t_orig.shape[0] * scale)
            if tw < 5 or th < 5:
                continue
            t_scaled = cv2.resize(t_orig, (tw, th))
            if t_scaled.shape[0] > s.shape[0] or t_scaled.shape[1] > s.shape[1]:
                continue
            if np.ptp(t_scaled, axis=(0, 1)).max() == 0:
                continue
            res = cv2.matchTemplate(s, t_scaled, cv2.TM_CCOEFF_NORMED)
            _, max_val, _, max_loc = cv2.minMaxLoc(res)
            if max_val >= confidence:
                if best is None or max_val > best[3]:
                    best = (max_loc[0] + tw // 2, max_loc[1] + th // 2, scale, float(max_val))
        return best

    @staticmethod
    def match_edges(screen: Image.Image, template: Image.Image,
                    confidence=0.78) -> Optional[tuple[int,int,float]]:
        """
        边缘匹配 —— 先 Canny 再模板匹配，抗颜色/主题变化。
        """
        s = ImageEngine.pil_to_cv2(screen)
        t = ImageEngine.pil_to_cv2(template)
        th, tw = t.shape[:2]
        if th < 10 or tw < 10 or th > s.shape[0] or tw > s.shape[1]:
            return None

        s_gray = cv2.cvtColor(s, cv2.COLOR_BGR2GRAY)
        t_gray = cv2.cvtColor(t, cv2.COLOR_BGR2GRAY)
        s_edge = cv2.Canny(s_gray, 50, 150)
        t_edge = cv2.Canny(t_gray, 50, 150)
        if not np.any(t_edge):
            return None
        res = cv2.matchTemplate(s_edge, t_edge, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if max_val >= confidence:
            return (max_loc[0] + tw // 2, max_loc[1] + th // 2, float(max_val))
        return None

    @staticmethod
    def match_orb(screen: Image.Image, template: Image.Image,
                  min_matches=8) -> Optional[tuple[int,int,float]]:
        """
        ORB 特征点匹配 —— 抗旋转/缩放/视角变化。
        对按钮这种小目标可能不稳定，作为补充手段。
        """
        s = ImageEngine.pil_to_cv2(screen)
        t = ImageEngine.pil_to_cv2(template)
        if t.shape[0] < 20 or t.shape[1] < 20:
            return None

        orb = cv2.ORB_create(nfeatures=500)
        kp1, des1 = orb.detectAndCompute(t, None)
        kp2, des2 = orb.detectAndCompute(s, None)
        if des1 is None or des2 is None or len(kp1) < 4 or len(kp2) < 4:
            return None

        bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        matches = bf.match(des1, des2)
        if len(matches) >= min_matches:
            pts = np.float32([kp2[m.trainIdx].pt for m in matches])
            cx, cy = int(pts[:, 0].mean()), int(pts[:, 1].mean())
            conf = min(1.0, len(matches) / 30.0)
            return (cx, cy, conf)
        return None

    @staticmethod
    def auto_crop_button(screen: Image.Image, cx: int, cy: int,
                         max_w=160, max_h=60) -> tuple[Image.Image, tuple[int,int,int,int]]:
        """
        自动检测按钮边界并裁剪。
        返回 (cropped_image, (left, top, width, height))
        """
        arr = np.array(screen)
        h, w = arr.shape[:2]
        cy = max(0, min(cy, h - 1))
        cx = max(0, min(cx, w - 1))
        click_color = arr[cy, cx].astype(np.int32)
        threshold = 35

        # 向上
        top = cy
        for _ in range(max_h):
            if top <= 0:
                break
            diff = int(np.abs(arr[top - 1, cx].astype(np.int32) - click_color).max())
            if diff > threshold:
                break
            top -= 1

        # 向下
        bottom = cy
        for _ in range(max_h):
            if bottom >= h - 1:
                break
            diff = int(np.abs(arr[bottom + 1, cx].astype(np.int32) - click_color).max())
            if diff > threshold:
                break
            bottom += 1

        # 向左
        left = cx
        for _ in range(max_w):
            if left <= 0:
                break
            diff = int(np.abs(arr[cy, left - 1].astype(np.int32) - click_color).max())
            if diff > threshold:
                break
            left -= 1

        # 向右
        right = cx
        for _ in range(max_w):
            if right >= w - 1:
                break
            diff = int(np.abs(arr[cy, right + 1].astype(np.int32) - click_color).max())
            if diff > threshold:
                break
            right += 1

        # Padding
        left, top = max(0, left - 4), max(0, top - 4)
        right, bottom = min(w, right + 4), min(h, bottom + 4)
        if right - left < 8:
            left, right = cx - 8, cx + 8
        if bottom - top < 8:
            top, bottom = cy - 8, cy + 8

        left, top = max(left, 0), max(top, 0)
        right, bottom = min(w, right), min(h, bottom)
        cropped = screen.crop((left, top, right, bottom))
        return cropped, (left, top, right - left, bottom - top)


if __name__ == "__main__":
    methods = {"exact": ImageEngine.match_template, "scales": ImageEngine.match_multiscale,
               "edges": ImageEngine.match_edges, "orb": ImageEngine.match_orb}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("template")
    parser.add_argument("--method", choices=methods, default="scales")
    args = parser.parse_args()
    with Image.open(args.image) as image, Image.open(args.template) as template:
        result = methods[args.method](image.convert("RGB"), template.convert("RGB"))
    print(result if result else "No match")
