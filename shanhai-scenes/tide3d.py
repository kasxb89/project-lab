"""World space kinetic accents: ejected water, drifting leaves and luminous paper."""
from blocking import *
from functools import lru_cache
def unitv(a):
    return a/np.maximum(np.linalg.norm(a,axis=-1,keepdims=True),1.e-8)
def dotmesh(p,v,r,c):
    # Tapered octahedra elongated by the open shutter interval
    n=len(p)
    z=unitv(v)
    x=unitv(np.cross(z,[0.,1.,0.]))
    y=np.cross(z,x)
    r=r.reshape(-1,1)
    a=x*r;b=y*r;d=z*r+v*.0049
    g=np.stack([a,b,-a,-b,d,-d],1)
    f=np.array([[0,1,4],[1,2,4],[2,3,4],[3,0,4],[1,0,5],[2,1,5],[3,2,5],[0,3,5]])
    return ((p[:,None,:]+g).reshape(-1,3).astype('f'),(f+np.arange(n)[:,None,None]*6).reshape(-1,3).astype('i'),c.repeat(6,0).astype('f'))
@lru_cache(None)
def spread(seed,n):
    rand=np.random.default_rng(seed)
    return rand.uniform(0,1,(9,n))
def burst(t,time,pos,size,n,seed,dust=False):
    j,k,w,g,s,b,a,h,q=spread(seed,n)
    phase=np.floor(53.*j)*6.283185/53.
    az=phase+.135*(k-.5)
    dr=np.column_stack([np.cos(az),np.sin(az),np.zeros(n)])
    life=t-time-b*b*.215
    # The outer lip breaks up into coherent narrow fingers of droplets.
    speed=(.33+.15*g+.52*abs(np.sin(1.63*phase))) * (.54+.81*w) * size
    v=dr*speed[:,None]
    v[:,2]=size*(.32+1.62*np.sin(3.5*phase)**2)*(.36+1.28*g)
    p=pos+dr*(size*(.083+.043*q))[:,None]+v*life[:,None]
    p[:,2]-=size*2.58*life**2
    v[:,2]-=size*5.16*life
    r=size*(.0011+.0069*s**4)*np.minimum(1.,np.maximum(life,0)*95)*np.clip(p[:,2]*195.,0.,1.)
    r*=np.clip((1.21-life)*4.,0.,1.)
    color=V(.79,.915,1.) if not dust else V(1.,.547,.123)
    c=np.column_stack([(a*.61+.416)[:,None]*color,np.full(n,4 if dust else 8)])
    return dotmesh(p,v,r,c)
@lru_cache(None)
def sphere():
    lon=48;lat=32
    a,b=np.meshgrid(np.linspace(0,2*pi,lon,endpoint=False),np.linspace(-pi/2,pi/2,lat))
    points=np.stack([np.cos(a)*np.cos(b),np.sin(a)*np.cos(b),np.sin(b)],-1).reshape(-1,3)
    j=np.arange((lat-1)*lon)
    k=np.where(j%lon==lon-1,j-lon+1,j+1)
    f=np.concatenate([np.stack([j,k,j+lon],-1),np.stack([k,k+lon,j+lon],-1)]).astype('i')
    return points,f
def drop(t):
    q=wings3d.points(t);d=max(0,t-38.776);f=ease((t-36.18)/2.57)
    near=q['head']*.852+q['beak']*.148+V(0,-.092,-.009)
    point=mix(near,q['beak']+V(0,-.004,-.015),f)
    if d>0:
        p=wings3d.points(38.776)['beak']
        point=p+V(.053*d,-.004,-.016-1.696*d*d)
    v,faces=sphere()
    r=.021+.015*f+.005*exp(-((t-38.725)/.09)**2)
    xyz=point+v*V(r,r,r*(1.31+.17*sin(t*16.)))
    return xyz.astype('f'),faces,np.tile(V(.68,.82,.87,9),(len(v),1))
def petals(t,x):
    n=170
    j,k,w,g,s,b,a,h,q=spread(777,n)
    age=(t*.223+q)%1.
    z=4.1*(1.-age)
    y=(k-.5)*6.
    cx=x+(j-.5)*14.+.56*np.sin(age*6.3+17.*b)
    d=np.column_stack([np.cos(t*7.3+g*61.),np.sin(t*7.3+g*61.),np.cos(t*3.1+a*19.)])
    color=np.column_stack([.47+.53*a,.087+.45*s,.025+.06*w,np.full(n,3)])
    r=(.006+.014*h)*np.minimum(1,z*4.)
    return dotmesh(np.column_stack([cx,y,z]),2*d,r,color)
def lights(t):
    g=gorge.Build(415)
    for j in range(69):
        x,y=g.r(-3.1,3.2),g.r(-3.,3.)
        h=g.r(-2.69,.3)+(t-55)*g.r(.46,.88)
        if x*x+y*y<1.5:x-=2.13
        x+=.086*sin(t+j);y+=.144*cos(j+t*1.1)
        sz=g.r(.025,.062)
        g.cone(x,y,h,sz*.671,sz*1.94,'ff6633',4,8,sz)
        g.cone(x,y,h,sz*.62,sz*.34,'ffcc66',4,8,sz*.86)
        g.cone(x,y,h-.041*sz,sz*.685,.064*sz,'692f24',3,8,sz*.671)
    return g.finish()
def effects(t):
    if 35<=t<947/24:yield 'dew',drop(t)
    if t<4.25:yield 'falling',petals(t,0.)
    if 4.25<=t<8.75:
        yield 'crag',petals(t,9.)
        yield 'rock',burst(t,5.329,V(4.728,-.186,0.),.491,430,17,True)
        yield 'rock2',burst(t,7.36,V(14.13,-.18,0.),.581,520,18,True)
    if 8.75<=t<358/24:
        yield 'leaves',petals(t,1.49)
        yield 'stones',burst(t,12.883,V(2.46,-.184,.019),.53,477,306,True)
    if 20.<t<25:
        yield 'step1',burst(t,21.78,V(1.87,-.18,.0),.336,502,84)
    if 39.45<=t<42.5:
        yield 'foam',burst(t,39.681,V(-1.947,0,0),1.647,2758,113)
        yield 'wash',burst(t,40.121,V(-1.986,-.091,0),1.21,2506,441)
    if 42.5<=t<50:
        yield 'crown1',burst(t,45.295,V(1.171,-.182,0),.607,2466,183)
        yield 'crown2',burst(t,45.344,V(1.215,-.234,.0),.357,1316,428)
        yield 'other',burst(t,47.18,V(1.956,.179,.0),.546,1528,843)
        yield 'exit',burst(t,49.075,V(2.74,-.176,.0),.62,1528,307)
    if t>=55:yield 'lanterns',lights(t)

