"""Minimal Apple Silicon compute path. No build directory or intermediate frames."""
from ctypes import CDLL, CFUNCTYPE, Structure, c_void_p as P, c_uint64 as U, c_int as I, c_char_p as S, byref, string_at, memmove, sizeof
from functools import lru_cache
from pathlib import Path
import numpy as np, cv2, importlib
M=CDLL('/System/Library/Frameworks/Metal.framework/Metal')
O=CDLL('/usr/lib/libobjc.A.dylib')
F=CDLL('/System/Library/Frameworks/Foundation.framework/Foundation')
M.MTLCreateSystemDefaultDevice.restype=P
O.sel_registerName.argtypes=[S];O.sel_registerName.restype=P
O.objc_getClass.argtypes=[S];O.objc_getClass.restype=P
class Size(Structure):_fields_=[('w',U),('h',U),('d',U)]
class Region(Structure):_fields_=[('o',Size),('size',Size)]
@lru_cache(None)
def impl(name,ret,types):
    return O.sel_registerName(name.encode()),CFUNCTYPE(ret,P,P,*types)(('objc_msgSend',O))
def send(obj,name,ret=P,types=(),*args):
    selector,fn=impl(name,ret,types)
    return fn(obj,selector,*args)
def cls(s):return O.objc_getClass(s.encode())
def ns(s):return send(cls('NSString'),'stringWithUTF8String:',P,(S,),s.encode())
def check(v,err):
    if not v:raise RuntimeError(send(send(err,'localizedDescription'),'UTF8String',S).decode() if err else 'No Metal context')
    return v
W,H=1080,1920
root=Path(__file__).resolve().parent
class Render:
    def upload(self,raw):
        raw=np.ascontiguousarray(raw,dtype='u1')
        h,w,c=raw.shape
        assert c==4
        desc=send(cls('MTLTextureDescriptor'),'texture2DDescriptorWithPixelFormat:width:height:mipmapped:',P,(U,U,U,I),70,w,h,0)
        send(desc,'setStorageMode:',None,(U,),0)
        t=check(send(self.device,'newTextureWithDescriptor:',P,(P,),desc),None)
        send(t,'replaceRegion:mipmapLevel:withBytes:bytesPerRow:',None,(Region,U,P,U),Region(Size(0,0,0),Size(w,h,1)),0,raw.ctypes.data,w*4)
        return t
