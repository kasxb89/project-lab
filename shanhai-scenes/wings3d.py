"""Bifang and Wen Yao articulated geometry, in right-handed world metres.
All pose functions consume timeline seconds. Local X points towards travel,
Z is up, and the right wing folds towards negative Y. Static topology is
maintained through the entire action, so poses can be baked in Blender.
"""
import numpy as np
from math import sin,cos,pi,exp,sqrt
from functools import lru_cache

A=lambda v: np.asarray(v,dtype=np.float64)
X,Y,Z=np.eye(3)
def unit(v): return v / np.maximum(np.linalg.norm(v,axis=-1,keepdims=True),1.e-9)
def sat(x): return np.clip(x,0.,1.)
def smooth(a,b,x):
    y=min(1.,max(0.,(x-a)/(b-a)))
    return y*y*(3-2*y)
def pulse(t,a,w): return exp(-((t-a)/w)**2)
def rot(yaw=0.,pitch=0.,roll=0.):
    c,s=cos(yaw),sin(yaw)
    u,v=cos(pitch),sin(pitch)
    a,b=cos(roll),sin(roll)
    return A([[u*c,u*s,v],[-s*a-c*v*b,c*a-s*v*b,u*b],[s*b-c*v*a,-c*b-s*v*a,u*a]])

def stroke(t,isbird,side):
    if isbird:
        if t<29.375:
            # Vertical braking just before touchdown, fingers tucked on recovery.
            a=(t-24.72)*4.494
            lift=.18+.86*sin(a)+.058*sin(2*a)
            tip=.09+1.05*sin(a-.695)
            brake=smooth(28.55,29.37,t)
            lift=lift*(1.-brake)+brake*1.063
            tip=tip*(1.-brake)+brake*1.413
            return lift,tip,.29*(1+cos(a-.49))*.5*(1.-brake),a
        h=t-29.375
        swing=exp(-1.33*h)
        a=h*4.57
        lift=.39+.67*cos(a)*swing+.12*sin(2.8*h)
        tip=.51+.91*cos(a-.66)*swing+.128*sin(2.8*h-.83)
        fold=smooth(30.67,32.31,t)*.64-.53*pulse(t,33.63,.61)+.27*smooth(33.95,35.43,t)
        return lift-.76*fold,tip-.98*fold,fold,a
    a=(t-40.30)*5.75
    return .18+1.00*cos(a),.14+1.24*cos(a-.61),.23*(1.+sin(a-.21))*.5,a

def skeleton(t,bird=True):
    if not bird:
        a=(t-40.30)*5.75
        r=rot(.092*sin(a),.071*cos(a+.34),.242*sin(.82*a-.14))
        c=A((0,0,-.061*cos(a-.62)))
        cp=[c + r[0]*1.011]
        return c,r,c+r[0]*1.04,r,None,None,None
    if t<29.375:
        a=(t-24.72)*4.494
        approach=smooth(28.38,29.36,t)
        r=rot(.058*cos(a*.41),-.042*sin(a-.41)+.32*approach,(.31*sin(1.45*(t-25.)-.78)+.073*cos(a))*(1.-approach))
        c=A((0.,0.,-.115*sin(a-.75)*(1.-approach)))
        # Long S neck extends outwards to stabilize the head. Pull it back to land.
        f=.06*sin(a-.8)
        b=.048*sin(a)
        yaw=.21*sin(2.53*t)
        head=c+A((1.54-.52*approach,.108*sin(t*2.53),.417+f+.63*approach))
        hr=rot(yaw,-.21+.118*cos(a*.57)-.13*approach,-.054*sin(a*.77))
        knee=c+A((-.72+.54*approach,0.,-.228-.442*approach))
        foot=c+A((-1.81+2.01*approach,0.,-.318-1.352*approach))
        thigh=c-.217*r[0]-.167*r[2]
        ankle=c+A((-1.25+1.12*approach,0.,-.277-.789*approach))
    else:
        h=t-29.375
        sink=.182*pulse(t,29.636,.177)+.053*pulse(t,30.34,.42)
        peck=.37*pulse(t,30.38,.34)+.48*pulse(t,33.19,.389)+.24*pulse(t,34.55,.51)+.27*pulse(t,37.47,.52)+.529*smooth(37.31,39.41,t)
        cry=pulse(t,31.2,.42)+pulse(t,33.73,.37)
        r=rot(.046*sin(1.59*h),.24-.27*peck+.047*sin(h*3.69),.041*sin(3.24*h))
        c=A((.044*cos(1.58*h)-.052*sink,.035*sin(2.13*h),1.68-sink+.019*sin(3.11*h)))
        head=c+A((.818+.622*peck,.135*sin(h*2.21),1.278-.747*peck+.146*cry+.032*sin(3.75*h)))
        hr=rot(-.15+.243*sin(h*2.37)-.16*cry,-.257-.57*peck+.33*cry+.058*sin(h*4.54),-.126*sin(2.8*h))
        foot=A((.19,0.,.088))
        thigh=c-.215*r[0]-.149*r[2]
        knee=A((.135+sink*.96,.025*sin(h*2.7),1.185-sink*.9))
        ankle=A((-.013-sink*.87,.018*sin(h*2.63),.753-sink*.43))
    return c,r,head,hr,(thigh,knee,ankle,foot),None,None

def wingbases(t,bird,c,r,side):
    lift,tip,fold,phase=stroke(t,bird,side)
    scale=1. if bird else .658
    fore,span,up=r
    span=span*side
    def d(ang,sweep):
        return (span*cos(ang)+up*sin(ang))*cos(sweep)+fore*sin(sweep)
    root=c+(.247*fore+.179*span+.111*up)*(1.0 if bird else 1.32)
    elbow=root+scale*.706*d(lift,-.364-.32*fold)
    wrist=elbow+scale*.691*d(.69*lift+.31*tip,.456-.913*fold)
    hand=wrist+scale*.788*d(tip,-.221-1.06*fold)
    point=hand+scale*1.103*d(tip+.115*sin(phase-1.21),-.48-.88*fold)
    return A([root,elbow,wrist,hand,point])
def points(t,bird=None):
    if bird is None:bird=t<39.455
    c,r,h,hr,legs,_,_=skeleton(t,bird)
    eye=A((.062,-.176,.04)) if bird else A((.101,-.164,.078))
    tip=h+hr[0]*(.972 if bird else .322)-hr[2]*(.034 if bird else .034)
    tail=c-r[0]*(1.876 if bird else 2.149)-r[2]*(.26 if bird else .01)
    return dict(body=c,head=h,eye=h+eye@hr,eye2=h+(eye*[1,-1,1])@hr,beak=tip,
                wing=wingbases(t,bird,c,r,-1)[-1],wing2=wingbases(t,bird,c,r,1)[-1],
                foot=legs[-1] if bird else c-.21*r[2],tail=tail)


@lru_cache(maxsize=512)
def triangles(k,h,w,loop,inverse):
    a=np.arange(h*w*k,dtype=np.int32).reshape(k,h,w)
    b=np.roll(a,-1,axis=2) if loop else a[:,:,1:]
    if not loop:a=a[:,:,:-1]
    v0=a[:,:-1];v1=b[:,:-1];v2=b[:,1:];v3=a[:,1:]
    out=np.stack((v0,v1,v2,v2,v3,v0),axis=-1).reshape(-1,3)
    return out[:,::-1] if inverse else out
def cubic(path,y,axis=0):
    # Catmull-Rom, clamped ghost controls
    if axis:path=np.swapaxes(path,0,axis)
    n=len(path)
    s=sat(y)*(n-1)
    ii=np.minimum(s.astype(np.int32),n-2)
    f=(s-ii).reshape((-1,)+(1,)*(path.ndim-1))
    a=path[np.maximum(0,ii-1)]; b=path[ii];c=path[ii+1];d=path[np.minimum(n-1,ii+2)]
    m=b+.5*f*((c-a)+f*((2.*a-5.*b+4.*c-d)+f*(3.*(b-c)-a+d)))
    return np.swapaxes(m,0,axis) if axis else m
def gradient(keys,x):
    keys=A(keys)
    u=sat(x)*(len(keys)-1)
    j=np.minimum(u.astype(np.int32),len(keys)-2)
    return keys[j]+(u-j)[...,None]*(keys[j+1]-keys[j])
def chain(P,r,side=Y,s=4,w=14):
    P=A(P); r=A(r)
    if P.ndim==2:P=P[None]
    if r.ndim==1:r=r[...,None]
    if r.ndim==2:r=r[None]
    h=(P.shape[1]-1)*s+1
    f=np.linspace(0,1,h)
    center=cubic(P,f,1) if s>1 else P
    R=np.maximum(.0002,cubic(r,f,1) if s>1 else r)
    L=unit(np.gradient(center,axis=1))
    B=unit(np.cross(L,side));T=np.cross(B,L)
    v=np.arange(w)[None,None,:,None]*(2*pi/w)
    U=T[:,:,None,:]*np.cos(v)
    V=B[:,:,None,:]*np.sin(v)
    rad=R[:,:,None,:]
    pos=center[:,:,None,:]+rad[:,:,:,0:1]*U+rad[:,:,:,-1:]*V
    return pos,center,U,V,L

class Skin:
    def __init__(self,detail):
        self.V=[]; self.F=[]; self.C=[];self.n=0;self.d=detail
    def grid(self,pos,rgb,mat=0,loop=True,inv=False):
        if pos.ndim==3:pos=pos[None]
        k,h,w,_=pos.shape
        self.V.append(pos.reshape(-1,3))
        col=np.empty((k,h,w,4),np.float32)
        col[:,:,:,:3]=rgb
        col[:,:,:,3]=mat
        self.C.append(col.reshape(-1,4))
        self.F.append(triangles(k,h,w,loop,inv)+self.n)
        self.n+=k*h*w
    def pipe(self,P,r,c,mat=0,side=Y,s=3,w=12):
        if not self.d:s=max(1,s//2);w=max(4,w//2)
        pos,*_=chain(P,r,side,s,w)
        c=A(c)
        if c.ndim==2:c=gradient(c,np.linspace(0,1,pos.shape[1]))[:,None,:]
        self.grid(pos,c,mat)
    def ball(self,c,r,col,mat,space=None,n=12):
        n=n if self.d else max(6,n//2)
        angle=np.linspace(-1.569,1.569,n+1)[:,None]
        phi=np.arange(2*n)[None,:]*pi/n
        P=np.stack(np.broadcast_arrays(np.cos(phi)*np.cos(angle),np.sin(phi)*np.cos(angle),np.sin(angle)),axis=-1)*r
        if space is not None:P=P@space
        self.grid(P+A(c),col,mat)
    def done(self):
        return np.ascontiguousarray(np.concatenate(self.V),dtype='f'),np.ascontiguousarray(np.concatenate(self.F),dtype='i'),np.ascontiguousarray(np.clip(np.concatenate(self.C),0,[1.,1.,1.,5.]),dtype='f')
    
# The pennaceous vane and the rigid shaft have a different curvature. Use
# many fine overlapping, convex strips to catch rim light as the bird banks.
def plumes(g,root,tip,bend,width,normal,c0,c1,n=11,fine=False,side=False,spine=.42,feather=True,pattern=0):
    root=A(root);tip=A(tip);bend=A(bend).reshape(-1,3)
    d=tip-root
    V=unit(np.cross(d,normal))
    W=unit(np.cross(V,d))
    width=np.broadcast_to(width,(len(d),))[:,None,None,None]
    n=n if g.d else max(4,n//2)
    t=np.linspace(0.,1.,n)[None,:,None,None]
    asym=.125*t
    u=A([-1,-.82,-.29,-.055,.0,.055,.36,.88,1.] if g.d and fine else [-1.,-.12,0.,.12,1.] if g.d else [-1.,.0,1.])[None,None,:,None]
    # Raised shaft, a comb of barbs and unequal vanes.
    taper=(np.sin(.13+t*3.01)**(.39 if feather else .85))*(1.18-.57*t)
    vane=width*taper
    i=np.arange(len(root))[:,None,None,None]
    bristle=(.911+.102*np.cos(14.22*i+45.*t+4.*u)) if fine else 1.
    strip=root[:,None,None,:]+t*d[:,None,None,:]+4*t*(1.-t)*bend[:,None,None,:]
    strip=strip+vane*((u*.95+asym)*V[:,None,None,:]*bristle+(.26*(1.-u*u)+.123*u)*W[:,None,None,:])
    c0=A(c0).reshape(-1,1,1,3);c1=A(c1).reshape(-1,1,1,3)
    col=c0+t*(c1-c0)
    # Cinnabar stripe, vertical rachis brightening, golden tips, narrow
    # translucent fringe. Index-only modulations retain stable temporal detail.
    if pattern:
        mark=np.exp(-((t-.496-.063*np.cos(.315*i))/.099)**4)*(.64+.2*np.sin(.274*i))
        col=col+(A((.786,.122,.057))-col)*mark
    amplitude=(.88+.14*np.sin(91.44*i))*(.84+.13*np.cos(27.*t+i*14.+abs(u)*4.)+.19*(1.-abs(u))+.15*u)
    shade=amplitude*col
    shade+=A([.62,.477,.261])*spine*np.exp(-(u/.061)**2)*(1.-.63*t)
    shade+=A([1.,.68,.32])*spine*(.8*t**14+.48*abs(u)**8)*(.57+.33*np.cos(1.43*i))
    g.grid(strip,shade,2,False,side)

def wings(g,t,bird,c,r):
    for side in [-1,1]:
        lift,tip,fold,phase=stroke(t,bird,side)
        q=wingbases(t,bird,c,r,side)
        scale=1. if bird else .658
        forward,span,up=r;span=span*side
        g.pipe(q[:4],scale*A([(.132,.125),(.147,.116),(.111,.071),(.029,.023)]),
                 [[.135,.242,.284],[.327,.501,.516],[.08,.185,.21]],2,forward,s=4,w=16)
        if g.d:
            # Short marginal coverts wrap around the leading edge of the wing.
            kk=24
            u=np.linspace(.013,.699,kk)
            d=cubic(q,u)
            t0=unit(cubic(q,u+.001)-cubic(q,u-.001))
            t2=unit(np.cross(t0,forward))*side
            t1=unit(np.cross(t2,t0))*side
            a=A([1.346,.978,.568,.12,-.39,-.891,-1.24])[:,None]
            w0=np.sin(a)[...,None]; w1=np.cos(a)[...,None]
            nw=t1*w1+t2*w0
            radii=cubic(A([[.125,.132],[.116,.147],[.071,.111],[.023,.029],[.01,.01]]),u)
            direct=t1*radii[:,1:]*w1+t2*radii[:,:1]*w0
            i=np.arange(kk*len(a)).reshape(len(a),kk,1)
            root=d+scale*(direct-.01*nw)
            end=d+scale*(direct+.034*nw)+scale*t0*(.211+.029*np.cos(i*1.757))-scale*.078*t1
            ink=(.86+.17*np.cos(i*3.82))*A([.238,.431,.493])
            ink=np.where((np.cos(.55*i)>.68)&(np.sin(3.14*i)>.002),A([.87,.199,.093]),ink)
            plumes(g,root.reshape(-1,3),end.reshape(-1,3),(.025*nw).reshape(-1,3),scale*.056,nw.reshape(-1,3),[.041,.135,.228],ink.reshape(-1,3),7,False,False,.327)
        for m,(count,depth,offset,width,length) in enumerate([(30,0.,0.,.134,1.),(34,.053,.046,.111,.726),(32,.082,.074,.093,.564),(34,.101,.093,.078,.344),(29,.069,.046,.098,.443)]):
            if not g.d:
                if m in (2,4):continue
                count=count*2//3
            u=np.linspace(.006,.747 if m==0 else .776 if m==1 else .750,count)
            orig=cubic(q,u)
            angle=lift+.5*(tip-lift)*(1.+np.tanh(9.*(u-.364)))
            local=np.cos(angle[:,None])*span+np.sin(angle[:,None])*up
            perpendicular=np.cos(angle[:,None])*up-np.sin(angle[:,None])*span
            if m==4:depth=-.084
            w=sat((u-.276)/.477)
            # Inner secondary feathers point aft, the primary fan points outwards.
            sweep=(.13+1.19*w**1.33)*(1.-.435*fold)
            reach=scale*length*(1.10+.202*np.sin(u*4.)-.072*np.cos(8.3*u)+.046*np.sin(136*u))
            if m in (2,3,4):sweep*=.856
            normal=perpendicular
            root=orig+offset*scale*forward+scale*depth*perpendicular
            aft=(np.sin(sweep[:,None])*local-np.cos(sweep[:,None])*forward)
            trailing=.061+.127*sin(phase-.88)+.09*w*np.cos(phase*1.84-u*6.1)
            flex=(-.133+trailing+.06*np.sin(phase*3.4-u*38.))*perpendicular.T
            tips=root+reach[:,None]*(aft+flex.T)
            bend=reach[:,None]*(.087*perpendicular+.055*forward-.049*local)
            if m in (1,2,3):
                tips+=scale*.043*perpendicular
            # Lead edge catches steel blue, vermilion and refracted amber.
            c0=A([.122,.272,.322]);c1=A([.028,.096,.171])
            if m==1:
                c0=A([.082,.176,.269]);c1=A([.16,.382,.431])
            if m==2:
                c0=A([.038,.139,.2]);c1=A([.255,.533,.557])
                c1=np.where(((u>.158)&(u<.62))[:,None],A([.805,.17,.084]),c1)
            if m==3:
                c0=A([.171,.374,.401]);c1=A([.381,.6,.634])
            plumes(g,root,tips,bend,width*scale*(1.-.205*w),normal,c0,c1,n=16 if m==0 else 11,
                    fine=(m<2),side=False,spine=.41 if m==0 else .29,pattern=int(m in (1,4)))


def eye(g,t,h,r,side,bird):
    # Cornea with rotating iris, two reflections and a closing oblique lid.
    f,s,u=r
    eye=h+A([.062,.176*side,.04] if bird else [.101,.164*side,.078])@r
    normal=unit(side*s+.233*f+.071*u)
    tangent=unit(f-.233*side*s)
    up=unit(u-.071*side*s)
    size=.057 if bird else .049
    blink=(pulse(t,36.152,.061)+pulse(t,33.19,.069)+pulse(t,30.37,.05)+pulse(t,38.86,.049)) if bird else .012
    gaze=.29*sin(t*1.61)-.33*smooth(35.49,35.59,t)+.51*smooth(37.48,37.59,t)
    pitch=.135*cos(2.84*t)-.198
    rotZ=unit(normal+gaze*tangent+pitch*up)
    rotX=unit(tangent-gaze*normal)
    rotY=unit(np.cross(rotX,rotZ))*side
    n=64 if g.d else 24
    phi=np.arange(n)*pi*2/n
    circle=rotX*np.cos(phi[:,None])+rotY*np.sin(phi[:,None])
    rings=A([.001,.22,.349,.38,.41,.498,.712,.75,.81,.939,1.05,1.31,1.44])
    ir=A([[.012,.009,.012],[.014,.019,.022],[.033,.022,.025],[.195,.091,.028],[.85,.47,.061],[.791,.367,.038],
        [1.,.677,.161],[.742,.342,.029],[.156,.068,.018],[.089,.042,.014],[.031,.026,.023],[.19,.076,.043],[.131,.029,.016]])
    col=ir[:,None,:]*(1+.245*np.sin(phi*31.54)[None,:,None]+.125*np.cos(phi*16.)[None,:,None])
    col[3:9]*=(1.-.34*np.sin(phi)[None,:,None])
    axis=(rotZ*np.sqrt(np.maximum(0,1-rings**2))[:,None]+normal*((1.04-rings)*.57*(rings>1.))[:,None])[:,None,:]
    eye0=eye-.037*normal
    p=eye0+size*(axis+rings[:,None,None]*circle)
    shut=min(1.,blink*1.25)
    p-=.115*shut*normal
    g.grid(p,col,5,True,side>0)
    if g.d:
        # Specular glints sit over the corneal surface.
        for x,y,scale in [(.16,.28,.116),(.335,.134,.043),(-.288,-.369,.025)]:
            g.ball(eye0-.115*shut*normal+size*(rotZ*sqrt(1.-x*x-y*y)+x*rotX+y*rotY),size*scale,[1.,.896,.736],4,n=5)
    # Eyelids have a sculpted dark edge, cinnabar brow and feather arch.
    for sign in (-1.,1.):
        a=np.linspace(0.,pi,41 if g.d else 11)
        row=A([0.,.066,.19,.45,.71,1.2])[:,None]
        x=(1.044+.39*row)*np.cos(a)
        y=sign*(.854*(1.-min(1.,blink*1.32))+.693*row)*np.sin(a)-.103*x
        raised=np.sqrt(np.maximum(.004,1.26-x*x-y*y))+.05-.162*row
        eyelid=eye0+size*(x[...,None]*tangent+y[...,None]*up+raised[...,None]*normal)
        amber=A([[.103,.043,.025],[.042,.018,.009],[.175,.03,.012],[.35,.089,.047],[.51,.139,.059],[.621,.154,.062]])
        g.grid(eyelid,amber[:,None,:],0,False,sign*side<0.)
    return eye

def ruff(g,P,R,Q,C,c,side,tag=2):
    g.pipe(P,R,c,tag,side,s=3,w=10)
def birdface(g,t,h,r):
    Xh,Yh,Zh=r
    def rel(q):return A(q)@r+h
    # The cheek joins the nape; the warm throat contrasts against the blue crown.
    pe,_,_,_,_=chain(rel([[-.294,0,-.01],[-.214,0,.01],[-.104,0,.024],[.014,0,.017],[.119,0,.004],[.229,0,-.042],[.287,0,-.045]]),
                   [[.018,.021],[.128,.126],[.171,.174],[.176,.177],[.145,.153],[.084,.079],[.032,.021]],
                   Yh,5 if g.d else 2,48 if g.d else 20)
    local=(pe-h)@r.T
    x,y,z=np.moveaxis(local,-1,0)
    shade=sat((z-.059+.08*x)*38.)
    red=sat(1.16-np.abs(z-.061+x*.078)*15.43)*sat((.232-x)*13.)
    col=(1.-shade[...,None])*A([.909,.878,.79])+shade[...,None]*A([.063,.224,.289])
    col+=.095*np.cos(z[...,None]*202.+71.*x[...,None])
    col=col+red[...,None]*(A([.706,.062,.033])-col)
    g.grid(pe,col,2)
    # Slender ivory mandibles and warm vascular tissue down the seam.
    call=smooth(30.93,31.15,t)*(1.-smooth(31.415,31.76,t))+smooth(33.4,33.61,t)*(1.-smooth(33.805,34.028,t))
    for j in [-1.,1.]:
        xx=A([.061,.162,.269,.441,.676,.843,.972])
        heights=A([.069,.068,.059,.045,.029,.017,.002])*(1. if j>0 else .737)
        rw=A([.087,.106,.086,.068,.046,.022,.002])
        seam=-.031+.009*np.sin(xx*3.55)
        if j<0:seam-=call*.211*(xx-.085)
        yy=np.zeros_like(xx)
        coords=np.stack((xx,yy,seam+j*heights*.713),-1)
        beak,_,_,_,_=chain(rel(coords),np.stack((rw,heights),-1),Yh,s=4 if g.d else 2,w=28 if g.d else 12)
        col=np.ones_like(beak)*A([.97,.871,.72] if j>0 else [.872,.742,.602])
        hue=np.sin(np.arange(beak.shape[2])*2*pi/beak.shape[2])
        col*=A(.866+.14*hue+.068*np.cos(7*hue))[None,None,:,None]
        col+=.153*np.linspace(0.,1.,beak.shape[1])[None,:,None,None]
        g.grid(beak,col)
        g.pipe(rel(np.stack((xx,yy,seam),-1)),np.stack((rw*.94,.006*np.ones_like(rw)),-1),
                 [[.159,.065,.029],[.27,.088,.051],[.219,.086,.038]],0,Yh,3,12)
    for sign in (-1,1):
        eye(g,t,h,r,sign,True)
        nostril=rel([.279,.069*sign,.041])
        g.ball(nostril,[.063,.011,.009],[.169,.081,.062],0,r,n=8)
        g.pipe(rel([[.149,.126*sign,.084],[.026,.172*sign,.104],[-.131,.146*sign,.121],[-.273,.097*sign,.127],[-.41,.099*sign,.087]]),
               [.002,.024,.019,.016,.001],[[.743,.158,.039],[.774,.081,.037],[.272,.041,.021]],2,Yh,s=4,w=12)
        if g.d:
            # Brushy filaments rather than stripes painted on a sphere.
            i=np.arange(100)
            x=-.052+.048*np.cos(1.814*i)
            z=.003+.111*np.sin(2.539*i)
            y=np.sqrt(np.maximum(.00033,.172**2-.231*x*x-(z-.012)**2))*.971
            a=rel(np.stack((x,y*sign,z),-1))
            end=rel(np.stack((x-.172-.091*np.cos(.87*i),y*sign*.97,z+.047*np.sin(.78*i)),-1))
            c0=np.where((z>.08)[:,None],A([.806,.099,.055]),A([.73,.762,.739]))
            plumes(g,a,end,np.repeat([sign*.015*Yh],len(i),axis=0),.009,sign*Yh,c0,c0*.65,5,False,False,.116)
        if g.d:
            n=144
            k=np.arange(n)
            x=.153-.304*(k/n)
            angle=.41+2.29*np.sin(19.38*k)**2
            n0=np.column_stack((np.zeros(n),np.cos(angle),np.sin(angle)))@r
            rad=np.sqrt(np.maximum(.003,.17**2-.321*x*x))
            root=h+x[:,None]*Xh+.014*Zh+n0*rad[:,None]
            direction=(-.121-.056*np.sin(7.86*k))[:,None]*Xh
            end=root+direction+.031*n0+(.021*np.sin(k*2.27))[:,None]*Zh
            blue=(.82+.18*np.cos(2.22*k))[:,None]*A([.131,.302,.326])
            plumes(g,root,end,.011*n0,.012,n0,blue*.67,blue,7,False,False,.196)
            root=rel(np.column_stack((.14-.244*k/n,sign*(.133+.044*np.sin(pi*k/n)),.076+.024*np.sin(k*2.72)+.035*k/n)))
            end=root-.109*Xh+(.014+.018*np.sin(k*1.18))[:,None]*Zh
            red=(.83+.171*np.sin(14.74*k))[:,None]*A([.796,.097,.068])
            plumes(g,root,end,.017*Yh*sign,.006,Yh*sign,red,red*.71,6,False,False,.06)
    # Flame-shaped crest. Quills flex in response to motion and crosswind.
    count=19 if g.d else 9
    i=np.arange(count);w=i/(count-1)
    a=rel(np.stack((-.08-.07*np.cos(i),.117*(2*w-1),.142+.035*np.sin(pi*w)),-1))
    length=.457+.461*(np.cos(8.52*i)*.5+.5)
    b=rel(np.stack((-.091-length,.315*(2*w-1)+.059*np.cos(t*3.9+i*.594),.12+.469*(np.sin(1.62*i)*.5+.5)+.052*np.sin(5.5*t+.47*i)),-1))
    cn=np.where((i%4==1)[:,None],A([.881,.115,.056]),A([.023,.113,.126]))
    plumes(g,a,b,-.116*Zh,.046-.019*w,Yh,cn,cn*.65,15,False,False,.216,False)

def plumage(g,t,c,r,h,hr):
    f,s,u=r
    # Pectoral mass, deep ribcage and taper into the tail.
    body=c+A([[-.91,0,.067],[-.69,0,.049],[-.46,0,.023],[-.193,0,.012],[.14,0,-.017],[.356,0,-.025],[.506,0,.033],[.594,0,.058]])@r
    cr=A([(.061,.073),(.153,.119),(.227,.21),(.321,.322),(.36,.376),(.294,.344),(.191,.231),(.083,.119)])
    g.pipe(body,cr,[[.088,.178,.234],[.084,.235,.292],[.09,.217,.249],[.304,.439,.431]],2,s,4,38)
    if t<29.375:
        bow=h-c
        neck=A([c+.233*f,c+.405*f+.041*u,c+.334*bow+Z*.12,c+.457*bow+.067*Z,c+.599*bow-.041*Z,c+.714*bow+.053*Z,h-.193*hr[0]+.019*Z,h-.092*hr[0],h])
    else:
        neck=A([c+.21*f,c+.398*f+.057*u,c+.409*f+.29*Z,c+.317*f+.533*Z,c+.368*f+.609*(h-c)[2]*Z+.21*(h-c)[1]*Y,
                h-.384*hr[0]-.408*Z,h-.244*hr[0]-.128*Z,h-.153*hr[0]-.026*Z,h])
    radii=A([.301,.291,.225,.184,.155,.127,.11,.129,.116])
    p,k,a,b,l=chain(neck,radii,Y,s=6 if g.d else 2,w=38 if g.d else 18)
    arc=np.linspace(0,1,p.shape[1])[None,:,None]
    bottom=(.5-.5*np.sin(np.arange(p.shape[2])*2*pi/p.shape[2]))[None,None,:]
    tone=sat((arc-.106)*1.26*bottom**1.6)
    col=A([.104,.268,.309])*(1.-tone[...,None])+A([.865,.824,.765])*tone[...,None]
    col+=np.sin(np.arange(p.shape[2])*1.93)[None,None,:,None]*.065
    g.grid(p,col,2)
    if g.d:
        # Short overlapping feather tracts. Each row follows the moving neck.
        for geo,rad,axis,isbody in [(neck,radii,Y,False),(body,cr,s,True)]:
            m=19 if isbody else 25
            n=29 if isbody else 20
            rings,core,d0,d1,d2=chain(geo,rad,axis,s=5,w=n)
            a=np.linspace(.051,.946,m)
            v=cubic(rings[0],a)
            v0=cubic(core[0],a)
            normal=unit(v-v0[:,None,:])
            direction=cubic(d2[0],a)[:,None,:]
            ii=np.arange(n*m).reshape(m,n,1)
            size=(.194 if isbody else .151)+.046*np.cos(ii*15.4)
            wind=.011*np.sin(7*t+.49*ii)
            root=v-.015*normal+direction*.036*np.sin(.77*ii)
            end=root-direction*size+normal*(.048+wind+.038*np.sin(1.38*ii))
            curl=(normal*.025).reshape(-1,3)
            val=np.linspace(0.,1.,m)[:,None,None]
            throat=sat(.54-.53*np.sin(np.arange(n)*2*pi/n))[None,:,None]*val**1.1
            tint=A([.147,.423,.468])*(1.-throat)+A([.856,.83,.78])*throat
            mask=(np.cos(np.arange(n)*2*pi/n)**2>.92)[None,:,None]&(np.sin(.56+ii*1.1)>.27)
            tint=np.where(mask,A([.705,.107,.042]),tint)
            plumes(g,root.reshape(-1,3),end.reshape(-1,3),curl,.043 if isbody else .04,normal.reshape(-1,3),
                   (tint*.61).reshape(-1,3),tint.reshape(-1,3),n=6,spine=.326,side=False)
    i=np.arange(25 if g.d else 11)
    w=(i/(len(i)-1))*2-1
    bases=c+(-.63+.054*np.sin(.73*i))[:,None]*f+.12*w[:,None]*s+.039*u
    b=c+(-1.85+.274*w*w+.105*np.sin(1.67*i))[:,None]*f+(.574*w+.061*np.sin(i*4.+t*3.))[:,None]*s+(-.117-.145*w*w+.128*np.sin(t*3.4+i*1.82))[:,None]*u
    plumes(g,bases,b,.104*u,.095,u,[.061,.262,.329],[.244,.556,.597],14,True,False,.406)
    birdface(g,t,h,hr)

def birdleg(g,t,leg):
    thigh,knee,ankle,foot=leg
    g.pipe([thigh,knee,ankle,foot],[[.11,.134],[.06,.064],[.045,.054],[.033,.04]],[[.126,.155,.151],[.115,.104,.091],[.224,.194,.149]],0,Y,s=5,w=16)
    g.ball(ankle,[.072,.055,.082],[.216,.176,.129],0,n=8)
    g.ball(foot,[.081,.063,.049],[.181,.163,.119],0,n=8)
    if g.d:
        rs=np.linspace(.047,.94,19)
        ring=ankle+(foot-ankle)*rs[:,None]
        a=np.arange(12)*pi/6
        tangent=unit(foot-ankle)
        perp=np.cross(tangent,Y)
        for1=.046-.009*rs[:,None,None]+A([-.001,.005,.0])[None,:,None]
        geo=ring[:,None,None,:]+A([-.019,0,.006])[None,:,None,None]*tangent+for1[...,None]*(np.sin(a)[None,None,:,None]*perp+Y*np.cos(a)[None,None,:,None])
        g.grid(geo,[[[.161,.13,.101]],[[.336,.276,.212]],[[.235,.189,.141]]])
    release=smooth(28.67,29.36,t)
    for i,dy in enumerate([0,1,-1,0]):
        length=.362-.065*abs(dy)
        if i==3:length=-.183
        off=A((length*(2.*release-1),dy*.167*release,-.049-.126*(1.-release)))
        if i==3:off[0]=-.191
        toe=foot+off
        g.pipe([foot,foot+.38*off-.013*Z,foot+.77*off,toe],[.034,.038,.029,.017],
               [[.16,.127,.092],[.251,.212,.172],[.139,.123,.089]],0,Y,s=3,w=9)
        claw=unit(off)
        g.pipe([toe-.022*claw,toe+.042*claw,toe+.073*claw-.036*Z],[.022,.015,.001],[.062,.057,.05],5,Y,s=3,w=9)
def bird(t,detail=True):
    c,r,h,hr,legs,_,_=skeleton(t,True)
    g=Skin(detail)
    plumage(g,t,c,r,h,hr)
    birdleg(g,t,legs)
    wings(g,t,True,c,r)
    return g.done()


def fishes(t,x):
    # A propagating bend wave keeps the gills almost stable. Arc-length
    # loss at high tail deflections is paid for by contraction in X.
    y=np.maximum(-A(x)+.67,0)
    bend=.115*y**1.27*np.sin((t-40.18)*9.43-2.95*y)
    roll=.044*y*np.cos(t*4.53-2.36*y)
    shorten=.042*y**1.41*np.sin((t-40.18)*9.43-2.95*y)**2
    return np.stack((x+shorten,bend,roll),-1)
def fin(g,rays,delta,count):
    p=np.linspace(0.,1.,count)
    path=cubic(A(rays),p)
    w=np.linspace(0.,1.,12 if g.d else 5)
    rip=np.cos(16*pi*p)[:,None,None]
    loc=path[:,0,None,:]*(1-w[None,:,None])+path[:,1,None,:]*w[None,:,None]
    loc+=delta[None,None,:]*(.037*rip+.13)*np.sin(pi*w[None,:,None])
    loc+=delta[None,None,:]*.036*w[None,:,None]**2*np.sin(11.*p)[:,None,None]
    c=gradient([[.291,.094,.072],[.685,.103,.058],[.844,.162,.086],[.968,.603,.313]],w)
    c=c[None,:,:]*(.79+.224*rip)
    g.grid(loc,c,2,False)
    if g.d:
        g.pipe(loc[::3],np.linspace(.008,.001,loc.shape[1]),[[.483,.209,.129],[.959,.48,.231],[1.,.818,.592]],3,Z,1,5)
def bodyfish(g,t,c,r):
    # Hard scales overlap in staggered rows. Their gold outer chevrons
    # travel with the skin rather than sliding across a screen-space texture.
    xs=A([-1.409,-1.152,-.886,-.493,-.022,.314,.591,.893,1.144,1.298,1.347])
    rz=A([.047,.087,.113,.199,.261,.302,.313,.265,.211,.113,.033])
    rw=A([.047,.068,.101,.147,.208,.225,.217,.197,.154,.082,.059])
    spine=c+fishes(t,xs)@r
    p,core,AA,BB,tangent=chain(spine,np.stack((rw,rz),axis=-1),r[1],s=7 if g.d else 3,w=48 if g.d else 26)
    m=np.arange(p.shape[2])*2*pi/p.shape[2]
    base=sat(.5-.69*np.sin(m))
    ramps=A([[.043,.206,.255],[.031,.286,.337],[.114,.257,.286],[.342,.443,.406],[.832,.805,.714]])
    paint=gradient(ramps,base)
    g.grid(p,paint,3)
    nr=28 if g.d else 13
    ns=22 if g.d else 12
    theta=(np.arange(ns)[None,:]+.49*(np.arange(nr)%2)[:,None])*2*pi/ns
    a,b=(np.arange(nr)[:,None]+.69)/nr,(np.arange(ns)[None,:]+.5)/ns
    uu=(a*.668+.061).ravel()
    root=cubic(core[0],uu)
    d0=unit(cubic(tangent[0],uu))
    d1=unit(np.cross(d0,r[1])); d2=unit(np.cross(d1,d0))
    co,si=np.cos(theta)[:,:,None],np.sin(theta)[:,:,None]
    w=cubic(rw,uu)[:,None,None]
    h=cubic(rz,uu)[:,None,None]
    normal=unit(d2[:,None,:]*co+d1[:,None,:]*si)
    across=unit(np.cross(d0[:,None,:],normal))
    origin=root[:,None,:]+d2[:,None,:]*co*w+d1[:,None,:]*si*h
    v=np.linspace(-1.53,1.53,10 if g.d else 6)
    cx,cy=np.cos(v)[None,None,None,:,None],np.sin(v)[None,None,None,:,None]
    s=A([.001,.49,.84,.918,.978,1.] if g.d else [.001,.83,1.])[None,None,:,None,None]
    delta=across[:,:,None,None,:]*cy*s*(np.maximum(h[:,None],w[:,None])[:,None]*.217*(22./ns))
    delta-=d0[:,None,None,None,:]*cx*s*(.114*(28./nr))
    delta+=normal[:,:,None,None,:]*((.018+.018*cx)*np.sin(s*1.81)-.011)
    geo=origin[:,:,None,None,:]+delta
    ink=gradient(ramps,sat(.5-.65*si[:,:,:,0] if si.ndim==4 else .5-.65*si[...,0]))[:,:,None,None,:]
    glitter=np.sin(119.67*theta+114.*a)[:,:,None,None,None]
    tint=ink*(.78+.21*glitter+.121*cy+.427*cx*s)
    rim=sat(1.-abs(s-.934)*17.) if g.d else s**10
    tint=tint+rim*(.54+.41*glitter)*(A([.978,.705,.371])-tint)
    g.grid(geo.reshape(-1,geo.shape[-3],geo.shape[-2],3),tint.reshape(-1,geo.shape[-3],geo.shape[-2],3),3,False)
    # Split caudal fan and flowing outer rays.
    f,y,z=r
    base=c+fishes(t,-1.175)@r
    for side in (-1,1):
        norm=unit(y-.182*side*z)
        fins=[]
        for x,q in [(-2.161,.632),(-2.155,.525),(-2.068,.399),(-1.977,.307),(-1.855,.171),(-1.733,.102),(-1.671,.001)]:
            tip=c+fishes(t,x)@r+side*q*z+.074*y*sin(8*t+3.37*x)
            fins.append([base+side*q*.082*z,tip])
        fin(g,fins,side*norm,46 if g.d else 16)
        n=34 if g.d else 9
        j=np.arange(n)
        roots=base+.041*side*z+.01*j[:,None]*side*z/n
        coords=A([-2.048,.0,.412])[None]+np.stack((.134*np.cos(j*1.41),.032*np.cos(.838*j),.149*np.sin(j*1.69)),axis=1)
        coords[:,2]*=side
        ends=c+(fishes(t,coords[:,0])+coords*A([0.,1.,1.]))@r+.054*y*np.sin(t*7.-1.64*j)[:,None]
        plumes(g,roots,ends,.06*z*side,.009,norm,[.49,.043,.023],[1.,.561,.325],12,False,False,.246,False)
        # Pectoral fins
        fins=[]
        for x,q,zz in [(.35,.44,-.041),(.144,.546,-.083),(.005,.524,-.153),(.169,.44,-.289),(.303,.317,-.275),(.47,.263,-.253)]:
            tip=c+f*x+side*q*y+(zz+.103*cos(5.85*t+1.04*x))*z
            fins.append([c+.665*f+side*.157*y-.138*z,tip])
        fin(g,fins,z,22 if g.d else 11)
    for sx,sz,scale in [(.51,1.,.658),(-.427,1.,.242),(-.315,-1.,.376),(-.759,-1.,.284)]:
        start=c+fishes(t,sx)@r
        rays=[]
        for x,q in [(0.,.09),(-.24,.367),(-.498,.48),(-.929,.568),(-.784,.325),(-.921,.048)]:
            base=c+fishes(t,sx+x*scale*.71)@r+sz*z*(.206+.096*sx)
            tip=c+fishes(t,sx+x*scale)@r+sz*z*(.21+.083*sx+scale*q)+.026*y*sin(t*9.+x*6.9)
            rays.append([base,tip])
        fin(g,rays,y,23 if g.d else 11)

def fishface(g,t,h,r):
    forward,side,up=r
    def rel(q):return A(q)@r+h
    for sign in (-1,1):
        s=side*sign
        eye(g,t,h,r,sign,False)
        # Gilt cheek shields. The gill cover pumps subtly as the fish breathes.
        z0=A([-.226,-.192,-.142,-.059,.036,.123,.183,.226])
        for n in range(3):
            xs=-.052-.094*n-.072*np.cos(8*z0)
            ys=.201-.107*(z0/.231)**2+.01*n+.019*sin(9.55*t-.15*n)
            row=A([.0,.052,.124,.156])
            p=rel(np.stack(np.broadcast_arrays(xs[:,None]+row,sign*(ys[:,None]-.005-.018*row-.031*(row/.14)**2),z0[:,None]),-1))
            tint=gradient([[.805,.675,.453],[.176,.406,.405],[.052,.187,.246]],np.linspace(0.,1.,len(z0)))[:,None,:]
            col=tint*(.873+.196*np.cos(92*z0))[:,None,None]
            col=np.repeat(col,len(row),axis=1)
            col[:,0]=[.806,.488,.211]
            g.grid(p,col,3,False)
            g.pipe(p[:,0],np.full(len(p),.007),[.872,.501,.203],3,forward,1,6)
        g.pipe(rel([[.21,.102*sign,.113],[.091,.157*sign,.111],[.012,.189*sign,.116],[-.183,.176*sign,.173],[-.428,.118*sign,.246]]),
              [.001,.033,.043,.031,.003],[[.598,.137,.064],[.869,.156,.042],[.747,.267,.066],[.204,.226,.221]],3,side,4,12)
        g.ball(rel([.22,.101*sign,.085]),[.029,.021,.013],[.079,.059,.024],0,r,n=6)
        for j in range(2):
            u=np.linspace(0.,1.,20 if g.d else 10)
            d=1.+.45*j
            x=.26-.179*u-.633*u**2*d
            y=.069+.234*u+.035*np.cos(8.1*t+u*6.2)*u+.115*j*u
            z=-.044-.582*u+.285*u**2+.067*np.sin(8.*t-11.*u)*u+.128*j*u
            g.pipe(rel(np.stack((x,y*sign,z),-1)),.016*(1.-u**.866)+.0007,[[.911,.445,.141],[.717,.164,.057],[.951,.769,.463]],3,up,1,7)
    # Elliptic mouth and flared lips
    O=rel([.279,0,-.054])
    rr=rot(0.,.296+.131*cos(7.1*t),0.)@r
    g.ball(O,[.041,.109,.031],[.128,.028,.017],0,rr,n=12)
    ang=np.linspace(0.,2*pi,38 if g.d else 16)
    P=O+np.stack((.018+.037*np.sin(ang),.098*np.cos(ang),.041*np.sin(ang)),-1)@rr
    g.pipe(P,np.full(len(P),.013),[[.768,.274,.083],[.906,.392,.111],[.671,.178,.038]],3,forward,1,11)

def fish(t,detail=True):
    c,r,h,hr,_,_,_=skeleton(t,False)
    g=Skin(detail)
    bodyfish(g,t,c,r)
    fishface(g,t,h,hr)
    wings(g,t,False,c,r)
    return g.done()

