#!/usr/bin/env python3
"""볼탱이 3D(.glb) 웹 배포용 경량화 스크립트.

원본 TRELLIS 출력은 1024x1024 PNG 텍스처(모델당 약 1.1MB)를 그대로 담고 있어
13종 합계 약 18MB가 됩니다. 이 스크립트는 메시 형상/UV/정점은 건드리지 않고
  1) baseColor PNG 텍스처를 JPEG(q=90)로 재인코딩하고
  2) 인덱스 accessor를 uint32 -> uint16(정점 65,535개 미만)으로 낮춰
GLB 크기를 줄입니다. 원본 파일은 읽기만 하며 수정하지 않습니다.

사용법:
  python3 scripts/optimize_glb_web.py <src_dir> <out_dir> [--map id=CHAR_ID ...] [--quality 90]
예:
  python3 scripts/optimize_glb_web.py /workspace/downloads/boltaeng-3d-2026-12-19 assets/models3d \
      --map 01=F20_MILKTEA --map 02=M10_GAMJA ...
"""
import argparse
import io
import json
import pathlib
import struct

import numpy as np
from PIL import Image

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942


def read_glb(path):
    data = pathlib.Path(path).read_bytes()
    magic, version, length = struct.unpack_from('<III', data, 0)
    assert magic == GLB_MAGIC and version == 2 and length == len(data), f'not a glTF 2.0 GLB: {path}'
    offset, doc, binary = 12, None, b''
    while offset < length:
        chunk_len, chunk_type = struct.unpack_from('<II', data, offset)
        payload = data[offset + 8:offset + 8 + chunk_len]
        if chunk_type == CHUNK_JSON:
            doc = json.loads(payload)
        elif chunk_type == CHUNK_BIN:
            binary = payload
        offset += 8 + chunk_len
    assert doc is not None, 'missing JSON chunk'
    return doc, binary


def write_glb(path, doc, binary):
    json_bytes = json.dumps(doc, separators=(',', ':')).encode('utf-8')
    json_bytes += b' ' * ((4 - len(json_bytes) % 4) % 4)
    bin_bytes = binary + b'\x00' * ((4 - len(binary) % 4) % 4)
    total = 12 + 8 + len(json_bytes) + (8 + len(bin_bytes) if bin_bytes else 0)
    out = bytearray()
    out += struct.pack('<III', GLB_MAGIC, 2, total)
    out += struct.pack('<II', len(json_bytes), CHUNK_JSON) + json_bytes
    if bin_bytes:
        out += struct.pack('<II', len(bin_bytes), CHUNK_BIN) + bin_bytes
    pathlib.Path(path).write_bytes(bytes(out))


def view_bytes(doc, binary, index):
    view = doc['bufferViews'][index]
    start = view.get('byteOffset', 0)
    return binary[start:start + view['byteLength']]


def reencode_image(doc, images_payload, image_index, quality, max_size):
    raw = images_payload[image_index]
    img = Image.open(io.BytesIO(raw))
    if img.mode not in ('RGB', 'L'):
        img = img.convert('RGB')
    if max(img.size) > max_size:
        img = img.resize((max_size, max_size), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=quality, optimize=True, progressive=False)
    return buf.getvalue()


def mesh_stats(path):
    import trimesh
    scene = trimesh.load(path, force='scene')
    geoms = list(scene.geometry.values())
    return (sum(len(g.vertices) for g in geoms), sum(len(g.faces) for g in geoms), len(geoms))


def verify_mesh_unchanged(src_path, dst_path):
    src_v, src_f, src_g = mesh_stats(src_path)
    dst_v, dst_f, dst_g = mesh_stats(dst_path)
    assert (src_v, src_f, src_g) == (dst_v, dst_f, dst_g), (
        f'mesh changed for {dst_path.name}: src={(src_v, src_f, src_g)} dst={(dst_v, dst_f, dst_g)}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src_dir')
    ap.add_argument('out_dir')
    ap.add_argument('--map', action='append', default=[], help='srcId=CHAR_ID')
    ap.add_argument('--quality', type=int, default=90)
    ap.add_argument('--max-texture', type=int, default=1024)
    args = ap.parse_args()

    mapping = dict(item.split('=', 1) for item in args.map)
    src_dir = pathlib.Path(args.src_dir)
    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = []

    for src_path in sorted(src_dir.glob('*.glb')):
        src_id = src_path.stem
        char_id = mapping.get(src_id, src_id)
        doc, binary = read_glb(src_path)

        # 1) 텍스처 JPEG 재인코딩 (원본 PNG -> JPEG). 01(원본 GLB)은 256px 이하라 그대로 둔다.
        new_payloads = {}
        for index, image in enumerate(doc.get('images', [])):
            if 'bufferView' not in image:
                continue
            raw = view_bytes(doc, binary, image['bufferView'])
            if len(raw) < 200 * 1024:  # 작은 텍스처(예: 01번 256px)는 손대지 않음
                continue
            new_payloads[image['bufferView']] = reencode_image(
                doc, {image['bufferView']: raw}, image['bufferView'], args.quality, args.max_texture)
            image['mimeType'] = 'image/jpeg'

        # 2) 재질 보정: TRELLIS 출력은 metallicFactor를 생략해 기본값 1.0(완전 금속)이 되고,
        #    환경맵이 없는 게임 씬에서 색이 어둡고 회색으로 죽는다. 점토 피규어 질감으로 되돌린다.
        for material in doc.get('materials', []):
            pbr = material.setdefault('pbrMetallicRoughness', {})
            pbr['metallicFactor'] = 0.0
            pbr.setdefault('roughnessFactor', 0.85)
            material['doubleSided'] = True

        # 3) 인덱스 accessor uint32 -> uint16 (정점 65,535개 이하일 때만)
        max_index = -1
        for accessor in doc.get('accessors', []):
            if accessor.get('type') == 'SCALAR' and accessor['componentType'] == 5125:
                view = doc['bufferViews'][accessor['bufferView']]
                if view.get('byteStride') not in (None, 4):
                    continue  # 인터리브된 정점 버퍼는 건드리지 않는다
                raw = view_bytes(doc, binary, accessor['bufferView'])
                arr = np.frombuffer(raw, dtype='<u4')
                if arr.size and int(arr.max()) < 65536:
                    new_payloads[accessor['bufferView']] = arr.astype('<u2').tobytes()
                    accessor['componentType'] = 5123
                    max_index = max(max_index, int(arr.max()))

        # 4) 버퍼뷰를 앞에서부터 다시 쌓아 BIN 재구성 (4바이트 정렬 유지)
        views = doc['bufferViews']
        order = sorted(range(len(views)), key=lambda i: views[i].get('byteOffset', 0))
        rebuilt = bytearray()
        for index in order:
            view = views[index]
            payload = new_payloads.get(index)
            if payload is None:
                payload = view_bytes(doc, binary, index)
            rebuilt += b'\x00' * ((4 - len(rebuilt) % 4) % 4)
            view['byteOffset'] = len(rebuilt)
            view['byteLength'] = len(payload)
            rebuilt += payload
        rebuilt += b'\x00' * ((4 - len(rebuilt) % 4) % 4)
        for buffer in doc.get('buffers', []):
            buffer['byteLength'] = len(rebuilt)

        # 5) 검증: 메시·정점·면 수가 원본과 같은지 trimesh로 대조
        assert len(doc.get('meshes', [])) > 0

        dst_path = out_dir / f'{char_id}.glb'
        write_glb(dst_path, doc, bytes(rebuilt))
        verify_mesh_unchanged(src_path, dst_path)
        rows.append({
            'srcId': src_id,
            'charId': char_id,
            'srcBytes': src_path.stat().st_size,
            'webBytes': dst_path.stat().st_size,
        })
        print(f'{src_id} -> {char_id:14s} {src_path.stat().st_size/1024:8.0f} KB -> {dst_path.stat().st_size/1024:8.0f} KB')

    total_src = sum(r['srcBytes'] for r in rows)
    total_web = sum(r['webBytes'] for r in rows)
    print(f'total {total_src/1024/1024:.1f} MB -> {total_web/1024/1024:.1f} MB ({100*total_web/total_src:.0f}%)')
    (out_dir / '_optimize-report.json').write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
