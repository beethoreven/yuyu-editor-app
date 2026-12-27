"""把 Real-ESRGAN 官方的 realesr-general-x4v3 權重轉成 ONNX，放大 2 倍。
用法：convert_realesrgan.py general.pth wdn.pth out.onnx
wdn 是去雜訊較強的版本，兩份各取一半，手機影片的雜訊和細節比較平衡。"""
import collections, hashlib, io, pickle, sys, zipfile
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


# 官方 v0.2.5.0 發布的兩個檔案。內容不同就不處理。
SOURCES = {
    'general': '8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292',
    'wdn': '1641f8c4464b9f097c9fdda5589273713f67cf59f3d909e0bd688f0cee269dca',
}


def rebuild(storage, offset, size, stride, *_):
    """依檔案寫的位置和間隔取出一塊數字；範圍超出來源就會讀到別的記憶體，要先擋下。"""
    whole = all(isinstance(n, int) and n >= 0 for n in (offset, *size, *stride))
    if not whole or len(size) != len(stride) or offset + sum((n - 1) * s for n, s in zip(size, stride) if n) >= len(storage):
        raise pickle.UnpicklingError('權重的範圍不對')
    return np.lib.stride_tricks.as_strided(storage[offset:], size, [s * 4 for s in stride]).copy()


def load(path, expected):
    with open(path, 'rb') as f:
        data = f.read()
    if hashlib.sha256(data).hexdigest() != expected:
        sys.exit(f'{path} 不是官方發布的檔案')
    z = zipfile.ZipFile(io.BytesIO(data))
    root = z.namelist()[0].split('/')[0]

    class Reader(pickle.Unpickler):
        """只認得這種檔案需要的三個名稱，其他一律拒絕。"""
        def find_class(self, module, name):
            if (module, name) == ('collections', 'OrderedDict'): return collections.OrderedDict
            if (module, name) == ('torch', 'FloatStorage'): return np.float32
            if (module, name) == ('torch._utils', '_rebuild_tensor_v2'): return rebuild
            raise pickle.UnpicklingError(f'{module}.{name}')

        def persistent_load(self, pid):
            return np.frombuffer(z.read(f'{root}/data/{pid[2]}'), dtype=pid[1])

    with z.open(f'{root}/data.pkl') as f:
        return Reader(f).load()['params']


a, b = load(sys.argv[1], SOURCES['general']), load(sys.argv[2], SOURCES['wdn'])
params = {k: (a[k] + b[k]) / 2 for k in a}
nodes, inits = [], []
half = lambda name, v: inits.append(numpy_helper.from_array(v.astype(np.float16), name))
x = 'half'
nodes.append(helper.make_node('Cast', ['input'], ['half'], to=TensorProto.FLOAT16))
last = max(int(k.split('.')[1]) for k in params)
for i in range(last + 1):
    w = params[f'body.{i}.weight']
    if w.ndim == 4:
        half(f'w{i}', w); half(f'b{i}', params[f'body.{i}.bias'])
        nodes.append(helper.make_node('Conv', [x, f'w{i}', f'b{i}'], [f'x{i}'], kernel_shape=[3, 3], pads=[1, 1, 1, 1]))
    else:
        half(f'p{i}', w.reshape(-1, 1, 1))
        nodes.append(helper.make_node('PRelu', [x, f'p{i}'], [f'x{i}']))
    x = f'x{i}'
nodes.append(helper.make_node('DepthToSpace', [x], ['detail4'], blocksize=4, mode='CRD'))
nodes.append(helper.make_node('AveragePool', ['detail4'], ['detail'], kernel_shape=[2, 2], strides=[2, 2]))
inits.append(numpy_helper.from_array(np.array([1, 1, 2, 2], np.float32), 'scales'))
nodes.append(helper.make_node('Resize', ['half', '', 'scales'], ['base'], mode='nearest', nearest_mode='floor', coordinate_transformation_mode='asymmetric'))
nodes.append(helper.make_node('Add', ['detail', 'base'], ['sum']))
nodes.append(helper.make_node('Cast', ['sum'], ['output'], to=TensorProto.FLOAT))
port = lambda n, h, w: helper.make_tensor_value_info(n, TensorProto.FLOAT, [1, 3, h, w])
g = helper.make_graph(nodes, 'realesr', [port('input', 'h', 'w')], [port('output', 'H', 'W')], inits)
m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17)], ir_version=9)
onnx.checker.check_model(m)
onnx.save(m, sys.argv[3])
