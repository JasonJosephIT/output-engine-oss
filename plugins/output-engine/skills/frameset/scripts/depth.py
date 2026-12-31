"""Depth map from a reference frame with Depth Anything V2 (ONNX; DirectML GPU on Windows, else CPU).

usage: python depth.py <in> <out16.png> --model <model.onnx> [--short 518] [--preview <out8.png>] [--no-guided]

Writes a 16-bit greyscale PNG at the input's size, near = bright, far = dark (the depth-ControlNet convention).
The frame is resized so its short side is --short (518, the model's training size; larger gave no gain in
tests), and a guided filter with the photo as guide snaps depth edges to the photo's edges after upscaling.
"""
import argparse, os, time
import numpy as np
from PIL import Image
import onnxruntime as ort

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def infer(sess, img, short):
    w, h = img.size
    s = short / min(w, h)
    nw, nh = max(14, round(w * s / 14) * 14), max(14, round(h * s / 14) * 14)
    x = ((np.asarray(img.resize((nw, nh), Image.BICUBIC), np.float32) / 255.0 - MEAN) / STD).transpose(2, 0, 1)[None]
    inp = sess.get_inputs()[0]
    if 'float16' in inp.type:
        x = x.astype(np.float16)
    d = sess.run(None, {inp.name: x})[0].astype(np.float32).squeeze()
    return np.asarray(Image.fromarray(d).resize((w, h), Image.BICUBIC), np.float32)


def box(a, r):
    p = np.pad(a, r + 1, mode='edge')
    c = p.cumsum(0).cumsum(1)
    k = 2 * r + 1
    s = c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]
    return s[:a.shape[0], :a.shape[1]] / (k * k)


def guided(guide, src, r, eps=1e-3):
    mI, mp = box(guide, r), box(src, r)
    a = (box(guide * src, r) - mI * mp) / (box(guide * guide, r) - mI * mI + eps)
    return box(a, r) * guide + box(mp - a * mI, r)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('inp'); ap.add_argument('out')
    ap.add_argument('--model', required=True)
    ap.add_argument('--short', type=int, default=518)
    ap.add_argument('--preview')
    ap.add_argument('--no-guided', action='store_true')
    a = ap.parse_args()
    t = time.time()
    img = Image.open(a.inp).convert('RGB')
    so = ort.SessionOptions(); so.log_severity_level = 3
    prov = [p for p in ('DmlExecutionProvider', 'CPUExecutionProvider') if p in ort.get_available_providers()]
    sess = ort.InferenceSession(a.model, so, providers=prov)
    d = infer(sess, img, a.short)
    lo, hi = np.percentile(d, 0.5), np.percentile(d, 99.5)
    d = np.clip((d - lo) / max(hi - lo, 1e-6), 0, 1)
    if not a.no_guided:
        g = np.asarray(img.convert('L'), np.float32) / 255.0
        d = np.clip(guided(g, d, r=max(2, min(img.size) // 270)), 0, 1)
    Image.fromarray((d * 65535).astype(np.uint16)).save(a.out)
    if a.preview:
        Image.fromarray((d * 255).astype(np.uint8)).save(a.preview)
    print(f'{img.size[0]}x{img.size[1]} {os.path.basename(a.model)} {sess.get_providers()[0]} {time.time() - t:.1f}s')


if __name__ == '__main__':
    main()
