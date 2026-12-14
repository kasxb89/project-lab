"""A thin, in-memory GPU renderer for our animated mesh data.
The light map and mirrored geometry use the exact poses of the main pass.
"""
from metal import *
from functools import lru_cache
import time

def normal(v,f):
    a,b,c=v[f.T]
    n=np.cross(b-a,c-a)
    n/=np.sqrt(np.maximum(np.einsum('ij,ij->i',n,n),1e-18))[:,None]
    flat=f.ravel()
    out=np.stack([np.bincount(flat,weights=x.repeat(3),minlength=len(v)) for x in n.T],1).astype('f')
    return out/np.sqrt(np.maximum(np.einsum('ij,ij->i',out,out),1e-15))[:,None]

def unit(a):
    v=np.asarray(a,'f')
    return v/(np.linalg.norm(v)+1e-9)

def camera(eye,target,roll=0.):
    forward=unit(target-eye)
    right=unit(np.cross(forward,[0,0,1]))
    up=np.cross(right,forward)
    c,s=np.cos(roll),np.sin(roll)
    return np.array([eye,right*c+up*s,up*c-right*s,forward],'f')

def pack(model):
    return np.column_stack([*model[0:1],normal(model[0],model[1]),model[2]]).astype('f'),np.ascontiguousarray(model[1],'uint32')

def at(obj,n):return send(obj,'objectAtIndexedSubscript:',P,(U,),n)
D=__import__('ctypes').c_double
ZSIZE=1536
class Clear(Structure): _fields_=[('r',D),('g',D),('b',D),('a',D)]
class Stage(Render):
    def __init__(self,w=1080,h=1920):
        self.w=w;self.h=h
        self.pool=send(cls('NSAutoreleasePool'),'new')
        self.device=d=check(M.MTLCreateSystemDefaultDevice(),None)
        self.queue=send(d,'newCommandQueue')
        e=P()
        src=ns((root/'stage.metal').read_text())
        lib=check(send(d,'newLibraryWithSource:options:error:',P,(P,P,P),src,None,byref(e)),e)
        def function(name):return check(send(lib,'newFunctionWithName:',P,(P,),ns(name)),None)
        self.pipes=[]
        for i in range(2):
            spec=send(cls('MTLRenderPipelineDescriptor'),'new')
            send(spec,'setVertexFunction:',None,(P,),function('toLight' if i==0 else 'toFilm'))
            if i:
                send(spec,'setFragmentFunction:',None,(P,),function('surface'))
                for k,fmt in enumerate((70,115)):
                    send(at(send(spec,'colorAttachments'),k),'setPixelFormat:',None,(U,),fmt)
            send(spec,'setDepthAttachmentPixelFormat:',None,(U,),252)
            self.pipes.append(check(send(d,'newRenderPipelineStateWithDescriptor:error:',P,(P,P),spec,byref(e)),e))
        desc=send(cls('MTLDepthStencilDescriptor'),'new')
        send(desc,'setDepthCompareFunction:',None,(U,),1)
        send(desc,'setDepthWriteEnabled:',None,(I,),1)
        self.ztest=send(d,'newDepthStencilStateWithDescriptor:',P,(P,),desc)
        self.pipe=check(send(d,'newComputePipelineStateWithFunction:error:',P,(P,P),function('resolve'),byref(e)),e)
        def tex(fmt,x=w,y=h):
            desc=send(cls('MTLTextureDescriptor'),'texture2DDescriptorWithPixelFormat:width:height:mipmapped:',P,(U,U,U,I),fmt,x,y,0)
            send(desc,'setStorageMode:',None,(U,),2)
            send(desc,'setUsage:',None,(U,),5)
            return check(send(d,'newTextureWithDescriptor:',P,(P,),desc),None)
        self.shadow=tex(252,ZSIZE,ZSIZE)
        self.z=tex(252)
        self.col=tex(70);self.normal=tex(115)
        self.buf=send(d,'newBufferWithLength:options:',P,(U,U),w*h*4,0)
        self.addr=send(self.buf,'contents')
        self.cache={};self.storage={}
    def layer(self,key,model,static=False):
        if static and key in self.storage:return self.storage[key][0]
        vert,tri=pack(model)
        sizes=(vert.nbytes,tri.nbytes)
        if key not in self.storage or self.storage[key][1]!=sizes:
            if key in self.storage:
                for ob in self.storage[key][0][:2]:send(ob,'release',None)
            vb,ib=(send(self.device,'newBufferWithLength:options:',P,(U,U),size,0) for size in sizes)
            self.storage[key]=((vb,ib,tri.size),sizes)
            memmove(send(ib,'contents'),tri.ctypes.data,tri.nbytes)
        vb,ib,count=self.storage[key][0]
        memmove(send(vb,'contents'),vert.ctypes.data,vert.nbytes)
        return vb,ib,count
    def sky(self,name):
        if name not in self.cache:
            sky=root/(name+'.png')
            if sky.is_file():
                raw=cv2.cvtColor(cv2.imread(str(sky)),cv2.COLOR_BGR2RGBA)
            else:
                upper,lower=((17,24,64),(229,112,75)) if name=='skyfire' else ((14,80,147),(222,236,247))
                raw=np.empty((512,1024,4),dtype=np.uint8)
                raw[:,:,:3]=np.linspace(upper,lower,len(raw))[:,None,:]
                raw[:,:,3]=255
            self.cache[name]=self.upload(raw)
        return self.cache[name]
    def run(self,meshes,param,sky):
        par=np.ascontiguousarray(param,dtype='f')
        pool=send(cls('NSAutoreleasePool'),'new')
        cmd=send(self.queue,'commandBuffer')
        def attach(slot,texture):
            send(slot,'setTexture:',None,(P,),texture)
            send(slot,'setLoadAction:',None,(U,),2)
            send(slot,'setStoreAction:',None,(U,),1)
        for i in range(2):
            desc=send(cls('MTLRenderPassDescriptor'),'renderPassDescriptor')
            attach(send(desc,'depthAttachment'),self.z if i else self.shadow)
            if i:
                for k,texture in enumerate([self.col,self.normal]):
                    slot=at(send(desc,'colorAttachments'),k)
                    attach(slot,texture)
                    send(slot,'setClearColor:',None,(Clear,),Clear(0,0,0,0))
            enc=send(cmd,'renderCommandEncoderWithDescriptor:',P,(P,),desc)
            send(enc,'setRenderPipelineState:',None,(P,),self.pipes[i])
            send(enc,'setDepthStencilState:',None,(P,),self.ztest)
            send(enc,'setVertexBytes:length:atIndex:',None,(P,U,U),par.ctypes.data,par.nbytes,1)
            for g,(vb,ib,count) in enumerate(meshes):
                send(enc,'setVertexBuffer:offset:atIndex:',None,(P,U,U),vb,0,0)
                instances=2 if i and param[32]>0 else 1
                send(enc,'drawIndexedPrimitives:indexCount:indexType:indexBuffer:indexBufferOffset:instanceCount:',None,(U,U,U,P,U,U),3,count,1,ib,0,instances)
            send(enc,'endEncoding',None)
        enc=send(cmd,'computeCommandEncoder')
        send(enc,'setComputePipelineState:',None,(P,),self.pipe)
        for k,tex in enumerate([self.col,self.normal,self.shadow,self.sky(sky)]):
            send(enc,'setTexture:atIndex:',None,(P,U),tex,k)
        send(enc,'setBuffer:offset:atIndex:',None,(P,U,U),self.buf,0,0)
        send(enc,'setBytes:length:atIndex:',None,(P,U,U),par.ctypes.data,par.nbytes,1)
        send(enc,'dispatchThreads:threadsPerThreadgroup:',None,(Size,Size),Size(self.w,self.h,1),Size(16,16,1))
        send(enc,'endEncoding',None)
        send(cmd,'commit',None);send(cmd,'waitUntilCompleted',None)
        if send(cmd,'status',U)!=4:check(None,send(cmd,'error'))
        buf=np.empty((self.h,self.w,4),dtype='u1')
        memmove(buf.ctypes.data,self.addr,buf.nbytes)
        send(pool,'drain',None)
        return cv2.cvtColor(buf,cv2.COLOR_BGRA2BGR)
