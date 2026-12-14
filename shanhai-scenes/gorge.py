"""Procedural karst valley, tiled palaces and ferry. Units are normalized to the beasts."""
import numpy as np
from math import sin,cos,tau,pi,sqrt
from functools import lru_cache
@lru_cache(None)
def ink(h):
    return tuple(int(h[i:i+2],16)/255 for i in (0,2,4))
class Build:
    def __init__(self,seed=1):
        self.v=[];self.c=[];self.f=[];self.seed=np.random.default_rng(seed)
        self.r=self.seed.uniform
    def face(self,p,col,m=0,gain=1.):
        c=ink(col) if isinstance(col,str) else col
        k=len(self.v);self.v.extend(p);self.c.extend([(*[x*gain for x in c],m)]*len(p))
        self.f.extend((k,k+i,k+i+1) for i in range(1,len(p)-1))
    def add(self,v,f,c):
        self.f.extend(np.array(f)+len(self.v));self.v.extend(v);self.c.extend(c)
    def finish(self):
        return tuple(np.array(x,dtype=d) for x,d in zip((self.v,self.f,self.c),'fif'))
    def box(self,x,y,z,a,b,h,c,m=0):
        v=[(x+u*a,y+w*b,z) for u,w in [(-1,-1),(1,-1),(1,1),(-1,1)]]
        q=[(a,b,z+h) for a,b,_ in v];self.face(q,c,m)
        for i in range(4):self.face((v[i-1],v[i],q[i],q[i-1]),c,m)
    def cone(self,x,y,z,r,h,c,m=0,n=7,r2=0):
        v=[(cos(tau*j/n),sin(tau*j/n)) for j in range(n)]
        q=[(x+a*r,y+b*r,z) for a,b in v];s=[(x+a*r2,y+b*r2,z+h) for a,b in v]
        self.face(s,c,m)
        for i in range(n):self.face((q[i-1],q[i],s[i],s[i-1]),c,m)
    def block(self,x,y,z,a,b,h,angle=0.):
        # Sloped cut faces with rough columnar weathering
        n=18
        r=self.r(.78,1.21,n)
        ox=self.r(-.18,.18);oy=self.r(-.14,.14)
        k=len(self.v)
        for i,u in enumerate([0,.29,.54,.79,.94,1.]):
            radius=(1.62,1.26,1.,.85,.66,.49)[i]
            for j in range(n):
                theta=tau*j/n+angle
                q=r[j]*radius*self.r(.864,1.15)
                v=x+a*(q*cos(theta)+(1-u)*ox),y+b*(q*sin(theta)+(1-u)*oy),z+h*(u+self.r(-.06,.049)*(1-.76*u))
                self.v.append(v)
                hue=self.r(.65,1.21)*(1.-.48*(1.-u))
                self.c.append((.28*hue,.337*hue,.353*hue,6))
                if i:
                    m=k+n*i;w=(j+1)%n
                    self.f.extend([(m+j-n,m+w-n,m+j),(m+j,m+w-n,m+w)])
        self.face(self.v[-n:],'394948',6)
    def pine(self,x,y,z,h):
        self.cone(x,y,z,h*.027,h,'392b26',n=5,r2=.004*h)
        if h>.5:
            # Wind-bent mountain pine, clusters layered on a spreading crown.
            for i in range(12):
                theta=i*2.4
                p=i/12;d=h*(.51-.408*p)
                u=x+d*cos(theta);v=y+d*sin(theta);e=z+(.38+.584*p)*h
                col=('1b3532','254941','203733','264740')[i%4]
                self.face([(x-.02*h,y,e-.137*h),(x+.02*h,y,e-.171*h),(u,v,e)],'332929')
                for k in range(7):
                    rx=u+h*self.r(-.124,.124);ry=v+h*self.r(-.119,.119)
                    size=self.r(.076,.183)*h
                    self.cone(rx,ry,e+self.r(-.028,.032)*h,size,.076*h,col,7,5,size*.52)
            return
        for j in range(4):
            sx=x+self.r(-.11,.11)*h;sy=y+self.r(-.11,.11)*h
            self.cone(sx,sy,z+(.33+.15*j)*h,h*(.29-.044*j),h*(.21-.018*j),('123432','183d38','254640','365548')[j],7,n=7,r2=h*.032)
    def hall(self,x,y,z,sz,levels=1,hero=False):
        self.box(x,y,z,sz*.8,sz*.684,.148*sz,'435055',6)
        z+=.141*sz
        for stage in range(levels):
            w=sz*.91**stage
            self.box(x,y,z,.598*w,.456*w,.463*w,'612e27')
            self.box(x,y,z+.407*w,.701*w,.552*w,.087*w,'b87c42',3)
            for k in (-1,1):
                for j in (-1,0,1):
                    self.box(x+w*.61*k,y+j*w*.323,z+.14*w,.01*w,.1*w,.21*w,'ff9a39' if self.r()<.78 else '994122',4)
                    self.box(x+.403*j*w,y+k*w*.463,z+.14*w,.14*w,.01*w,.21*w,'ffc858' if self.r()<.69 else '9c4b28',4)
                    if hero:
                        self.box(x+k*.685*w,y+j*w*.515,z,.032*w,.033*w,.446*w,'96331a')
                        self.box(x+j*.65*w,y+k*w*.50,z,.031*w,.027*w,.436*w,'96331a')
                        for m in (-1,1):
                            self.box(x+.403*j*w+m*.064*w,y+k*w*.478,z+.14*w,.008*w,.007*w,.22*w,'9d4623')
                            self.box(x+k*w*.629,y+j*.323*w+m*.043*w,z+.138*w,.009*w,.007*w,.217*w,'712815')
            for side in range(4):
                def roof(a,d,f=0):
                    q=a*(.158+.842*d)
                    px=(q,d*.823) if side%2==0 else (d,(.158+.842*d)*a*.823)
                    sign=1. if side<2 else -1.
                    return (x+sign*w*px[0],y+sign*w*px[1],z+w*(.94-.43*(2*d-d*d)+.226*d*d*abs(a)**4+f))
                columns=16 if hero else 6
                for j in range(columns):
                    a=-1.+j*2/columns;b=a+2/columns
                    for f,g in [(0.,.44),(.44,.777),(.777,1.)]:
                        self.face([roof(a,f),roof(b,f),roof(b,g),roof(a,g)],'2d434d' if j%2 else '243544',3)
                        if hero:
                            self.face([roof(a,f),roof(a+.022,f,.012),roof(a+.022,g,.012),roof(a,g)],'526978',3)
                    self.face([roof(a,1.),roof(b,1.),roof(b,1.,-.045),roof(a,1.,-.045)],'bb8449',3)
                if hero:
                    xx,yy,zz=roof(.953,1)
                    self.cone(xx,yy,zz-.205*w,.045*w,.138*w,'ff5621',4,n=9,r2=.057*w)
            z+=.782*w
        self.cone(x,y,z,.116*sz,(.156 if sz>1.2 else .42)*sz,'bd8a4c',3)
    def island(self,x,y,h,r):
        self.block(x,y,-.85,r,r*.72,h+.85)
        for j in range(4):
            a=j*1.6
            self.block(x+.71*r*cos(a),y+.52*r*sin(a),-.76,.39*r,.42*r,.74+h*self.r(.5,1.18))
        for j in range(4):
            a=j*1.61
            self.pine(x+r*.32*cos(a),y+r*.225*sin(a),h-.051,self.r(.183,.57))

@lru_cache(None)
def panorama():
    g=Build(87)
    for j in range(94):
        theta=2.4*j;z=g.r(13.,43.)
        x=cos(theta)*z;y=sin(theta)*z
        if abs(y)<9.5:continue
        h=g.r(3.,14.)*(1. if z>21. else .68)
        g.island(x,y,h,g.r(1.05,3.19))
        if j%4==0:g.hall(x,y,h,.353,3)
    for side in [1]:
        for i in range(-12,13):
            x=i*1.89+g.r(-.43,.43);y=side*g.r(6.9,10.5)
            h=g.r(.54,4.31)
            g.island(x,y,h,g.r(.74,1.27))
            if i%2==0:g.hall(x,y,h,.34,g.seed.integers(1,5))
            for k in range(2):
                dx=x+g.r(-.68,.68);dy=y-side*g.r(1.63,2.39)
                hz=g.r(.09,.46)
                g.block(dx,dy,-.36,.72,.43,hz+.36)
                g.hall(dx,dy,hz,.35,1 if k else 2)
    return g.finish()

@lru_cache(None)
def site(mode):
    g=Build(4617)
    if mode in ['cat','stag','bird','sleep','gate']:
        for i in range(-7,24):
            if mode=='cat' and 6<=i<=12:continue
            if mode!='cat' and abs(i)>3:continue
            if mode=='bird':continue
            for j in (-1,0,1):
                y=j*.72
                g.block(i,y,-2.34,.95,.808,2.308)
                g.box(i,y,-.15,.51,.365,.149,'39434b',6)
                for _ in range(9):
                    k=i+g.r(-.5,.5)
                    w=g.r(.03,.152)
                    g.block(k,y+np.sign(j)*.329,-.16,w,w*.67,.18+g.r(.06,.11) if j else .16)
            if i%3==0 and mode in ('cat','stag'):g.pine(i,.99,0.,g.r(.63,1.85))
        floor=-1.1
    else:floor=.0
    if mode in ('bird','flight'):
        g.block(0,0,-2.75,1.08,1.,1.376)
        g.hall(-.04,0,-1.567,1.45,1,True)
        g.cone(0,0,-.17,.234,.16,'524633',3,12,.165)
    if mode=='gate':
        # A ceremonial gate between the viewer and the fox, facing along X.
        gate0=len(g.v)
        for j in (-1,1):
            g.box(1.921,-.51+j*.329,0.,.103,.173,.523,'4c5352',6)
            for k in range(6):
                x=2.+k*.082
                g.box(x,-.51+j*.528,-.06,.044,.055,.46-k*.048,'535250',6)
                g.box(x+.044,-.51+j*.442,.214-k*.037,.015,.015,.058,'b88f4d',3)
                g.cone(x+.044,-.51+j*.442,.27-k*.037,.017,.039,'ffaa35',4,8,.016)
        g.box(1.921,-.51,.404,.105,.526,.162,'474945',6)
        g.hall(1.921,-.51,.551,.566,1,True)
        # Gate is a human-scale foreground object beneath the fox eye.
        g.v[gate0:]=[(1.96+(x-1.96)*.595,-.457+(y+.51)*.632,.474*z) for x,y,z in g.v[gate0:]]
    if mode in ('stag','lake','paw','gate','sleep','fish'):
        for side in (-1,1):
            for i in range(-5,6):
                x=i*.923;y=side*g.r(3.72,4.62)
                if side==-1:continue
                h=g.r(.08,.41)
                g.block(x,y,-.51,.781,.534,.51+h)
                g.hall(x,y,h,.314,g.seed.integers(1,4),i%3==0)
                if i%2:g.pine(x+.282,y-.33,h-.101,.635)
        for i in [1]:
            g.island(-3.5,i*2.69,2.193,1.07)
            g.hall(-3.5,i*2.69,2.193,.462,4,True)
    if not g.f:g.box(15,25,-1.,.01,.01,.01,'354656')
    return g.finish()

@lru_cache(None)
def ferry():
    g=Build()
    n=32;xs=np.linspace(-.5,.52,n)
    for s in (-1,1):
        def edge(x,d):
            return (x,s*(.077+.047*d)*sqrt(max(0.,1.-3.69*x*x)),.012+.029*d+.27*x*x)
        for j in range(n-1):
            a=xs[j];b=xs[j+1]
            g.face([edge(a,0.),edge(b,0.),edge(b,1.),edge(a,1.)],'703a26')
            g.face([edge(a,1.),edge(b,1.),(b,0,.038+.27*b*b),(a,0,.038+.27*a*a)],'8b5836')
        for k in [-.243,.094]:
            g.box(k,s*.093,.035,.008,.008,.17,'803722')
        g.box(-.08,s*.093,.121,.181,.004,.05,'ff8e33',4)
    for i in range(16):
        def arc(x,u):return(x,.136*cos(u*pi/16),.154+.11*sin(u*pi/16))
        g.face([arc(-.312,i),arc(.133,i),arc(.133,i+1),arc(-.312,i+1)],'283544' if i%2 else '3d4f52')
    # Bamboo roof hoops, lattice and gilded gunwales.
    for side in (-1,1):
        for x in np.linspace(-.26,.089,10):
            g.box(x,side*.099,.081,.0035,.005,.101,'51271c')
        for z in (.085,.136,.16):
            g.box(-.087,side*.102,z,.195,.004,.004,'542820')
        for i in range(n-1):
            a0,a1=xs[i:i+2]
            def rim(x,d):return (x,side*.127*sqrt(max(.0,1-3.69*x*x)),.041+.27*x*x+d)
            g.face([rim(a0,0),rim(a1,0),rim(a1,.009),rim(a0,.009)],'cc8a40',3)
    for x in np.linspace(-.302,.118,13):
        for i in range(16):
            def hoop(y,k):return (x+y,.139*cos(k*pi/16),.154+.113*sin(k*pi/16))
            g.face([hoop(0,i),hoop(.007,i),hoop(.007,i+1),hoop(0,i+1)],'896b46',3)
    g.cone(.273,0,.062,.048,.148,'b62111',0,12,.028)
    for k in range(12):
        q=k/12;r=(k+1)/12
        def hem(u,j):
            return (.258-.109*j-.026*j*sin(4*u),-.033+.068*u+.023*j,.199-.044*u-j*(.055+.029*cos(2*u))+.01*sin(17*u)*j)
        g.face([hem(q,0),hem(r,0),hem(r,1),hem(q,1)],'d9381c' if k%2 else '9f1916')
    g.cone(.362,0,.111,.004,.082,'824120',3)
    for z in [.121,.163]:
        g.cone(.362,0,z,.027,.006,'5f3422',3,8,.026)
    g.face([(.203,-.025,.267),(.212,-.025,.267),(.484,-.08,-.064),(.472,-.08,-.064)],'8c5435')
    g.cone(.273,0,.21,.023,.045,'422c1f',0,10,.026)
    g.cone(.273,0,.247,.053,.03,'69513a',0,16)
    g.box(.309,0,.174,.055,.014,.028,'bc220c')
    g.cone(.362,0,.122,.023,.041,'ffbf3f',4,9,.021)
    return g.finish()

def ship(t):
    if 14.916<=t<25.:
        return np.array([2.92-.152*(t-15),-2.24+.044*(t-15),.008]),.421
    if 39.45<=t<42.5: return np.array([-.79+.24*(t-40),-1.11,.006]),.52
    if 42.5<=t<50:return np.array([1.77+.036*(t-45.3),-.739+.043*(t-45.3),.006]),.315
    return None,0.

def boat(t):
    pos,size=ship(t)
    if pos is None:return None
    v,f,c=ferry()
    d=np.sin(7.*t)*.054+.139*np.exp(-((t-47.07)/.45)**2)*sin(9.*t)
    a=.61+.11*sin(t)
    mat=np.array([[cos(a)*cos(d),sin(a)*cos(d),sin(d)],[-sin(a),cos(a),0],[-cos(a)*sin(d),-sin(a)*sin(d),cos(d)]])
    return ((v*size@mat+pos).astype('f'),f,c)

