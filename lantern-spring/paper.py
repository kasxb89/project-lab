"""Folded card stock and block printed patterns. All dimensions are in metres."""
import bpy, math, random, functools
from math import sin,cos,pi,tau,radians,sqrt
from mathutils import Vector
import numpy as np
S=bpy.context.scene
FPS=24
def group(name):
    c=bpy.data.collections.new(name)
    S.collection.children.link(c)
    return c
def obj(name,data,c,par=None,xyz=(0,0,0)):
    ob=bpy.data.objects.new(name,data);c.objects.link(ob)
    if par:ob.parent=par
    ob.location=xyz
    if not data: ob.empty_display_size=.13
    return ob
def key(o,path,value,t):
    setattr(o,path,value);o.keyframe_insert(data_path=path,frame=1+FPS*t)
def curve(o,path,pairs):
    for t,v in pairs:key(o,path,v,t)
def rgb(code):
    def channel(n):
        x=n/255
        return x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4
    return tuple(channel(int(code[i:i+2],16)) for i in (0,2,4))+(1,)
@functools.lru_cache(None)
def mat(name,code):
    m=bpy.data.materials.new(name)
    m.diffuse_color=rgb(code)
    m['washi']=True
    return m
def paint(code):
    if type(code)!=str:return code
    return mat('木版色 · '+code,code)
def lightink(name,color,power=1):
    m=bpy.data.materials.new(name);m.diffuse_color=rgb(color);m.use_nodes=True
    ns=m.node_tree.nodes;ns.clear()
    em=ns.new('ShaderNodeEmission');em.inputs[0].default_value=rgb(color);em.inputs[1].default_value=power
    out=ns.new('ShaderNodeOutputMaterial');out.location=(320,0)
    m.node_tree.links.new(em.outputs[0],out.inputs[0]);return m
class Cuts:
    def __init__(self):
        self.v=[];self.f=[];self.m={};self.idx=[]
    def face(self,p,col):
        c=paint(col);self.idx.append(self.m.setdefault(c,len(self.m)))
        start=len(self.v);self.v+=p;self.f.append(tuple(range(start,start+len(p))))
    def mesh(self,name):
        me=bpy.data.meshes.new(name);me.from_pydata(self.v,[],self.f);me.update()
        for m in self.m: me.materials.append(m)
        me.polygons.foreach_set('material_index',self.idx);return me
    def ink(self,p,z,col):
        self.face([(x,y,z) for x,y in p],col)
    def solid(self,p,z,col,edge='763933',thick=.035,under=None):
        self.ink(p,z,col);self.ink(p[::-1],z-thick,under or col)
        for (x,y),(u,v) in zip(p,p[1:]+p[:1]):
            self.face([(x,y,z),(x,y,z-thick),(u,v,z-thick),(u,v,z)],edge)
    def circle(self,x,y,r,z,c,n=24,ry=None,a=0):
        self.ink([(x+r*cos(t)*cos(a)-(ry or r)*sin(t)*sin(a),y+r*cos(t)*sin(a)+(ry or r)*sin(t)*cos(a)) for t in [j*tau/n for j in range(n)]],z,c)
    def ring(self,r,w,z,c,n=128,r0=None,z0=None):
        u=r-w if r0==None else r0
        for i in range(n):
            a=i*tau/n;b=(i+1)*tau/n
            self.face([polar(r,a,z),polar(r,b,z),polar(u,b,z if z0==None else z0),polar(u,a,z if z0==None else z0)],c)
    def line(self,p,q,w,z,c):
        x,y=p;u,v=q;d=math.hypot(u-x,v-y)
        if d<1e-8:return
        dx,dy=(u-x)*w/d/2,(v-y)*w/d/2
        self.ink([(x+dy,y-dx),(u+dy,v-dx),(u-dy,v+dx),(x-dy,y+dx)],z,c)
    def flower(self,x,y,r,z,color,heart,phase=0):
        for j in range(5):
            a=tau*j/5+phase
            self.circle(x+.51*r*cos(a),y+.51*r*sin(a),.55*r,z,color,8,r*.339,a)
        self.circle(x,y,r*.245,z+.0025,heart,9)
def polar(r,a,z=None):
    x,y=r*cos(a),r*sin(a)
    return (x,y,z) if z!=None else (x,y)
def mix(x,y,a):return x+(y-x)*a
def smooth(a,b,t):
    f=min(1,max(0,(t-a)/(b-a)));return f*f*(3-2*f)
