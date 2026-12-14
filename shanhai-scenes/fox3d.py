"""White fox. Posed sweep surfaces over a deforming canine skeleton.
Coordinate system is X towards the muzzle, Y to the fox's left, Z up.
All topology, including the groom, is time-invariant for shape-key baking.
"""
import numpy as np
from functools import lru_cache
from math import sin,cos,pi,exp,sqrt
f=np.float32
tau=2*pi
A=lambda *v: np.array(v,dtype=f)
def unit(v): return v/np.maximum(np.linalg.norm(v,axis=-1,keepdims=True),1e-7)
def lerp(a,b,u):return a+(b-a)*u
def smooth(x):
    u=max(0.,min(1.,x));return u*u*(3.-2.*u)
def step(x,a,b):return smooth((x-a)/(b-a))
def hump(t,a,b):return exp(-((t-a)/b)**2)
def yaw(a):return A((cos(a),-sin(a),0),(sin(a),cos(a),0),(0,0,1))
def nod(a):return A((cos(a),0,sin(a)),(0,1,0),(-sin(a),0,cos(a)))
def tilt(a):return A((1,0,0),(0,cos(a),-sin(a)),(0,sin(a),cos(a)))
def blink(t):
    shut=step(t,57.18,58.47)
    for a in (.22,2.5,19.35,23.36,44.18,52.16,54.78,55.78):
        shut+=step(t,a-.088,a)*(1-step(t,a+.03,a+.225))
    return min(1.,shut)
def _pose(t):
    sleep=step(t,55.17,58.32)
    rest=1-step(t,16.34,20.28) if 12<t<27 else sleep
    headup=step(t,15.34,18.62) if 12<t<27 else 1-step(t,56.05,59.05)
    hind=1-step(t,17.72,20.31) if 12<t<27 else step(t,55.,57.02)
    walk=42<t<50 or 19<t<27
    if 42<t<50: phase=(t-45.30)/3.78
    else: phase=(t-21.78)/3.18
    gait=1. if 42<t<50 else (step(t,19.16,20.95) if 19<t<27 else 0.)
    dx=1.58*(phase if t>42. else (phase+.5))*gait
    a=tau*phase
    burn=.025*sin(2.36*t)
    stem=A(.615+.054*sin(a)*gait, .061*gait*cos(a+.81),1.034+burn-.674*rest+.063*gait*sin(2*a+.68))
    hips=A(-.677-.057*sin(a)*gait,-.05*gait*cos(a+.735),1.048+burn-.76*hind+.048*gait*sin(2*a+.13))
    # The pelvis drops toward the folded hindlegs and the thorax rolls aside.
    stem[1]-=.14*sleep
    hips[1]+=.16*sleep
    if t<10:
        pitch=-.008+.375*step(t,.49,3.7)-.19*step(t,3.54,4.3)
        az=.302-.664*step(t,.17,1.82)+.28*step(t,2.75,3.94)
        roll=.164*cos(1.63*t)
        jaw=.23*hump(t,3.41,.493)
    elif t<27:
        pitch=.31-.575*hump(t,19.33,1.34)+.16*step(t,21,24.7)
        az=-.065+.33*sin(1.12*t)-.19*step(t,21.0,23.62)
        roll=.122*sin(t*2.338)
        jaw=.18*hump(t,19.09,.54)+.062*hump(t,23.56,.44)
    elif t<50:
        pitch=.346-.308*cos(a)
        az=-.344+.128*sin(a)
        roll=.11*sin(2.26*t)
        jaw=.126*hump(t,46.1,.92)
    elif t<55:
        pitch=.076+.442*step(t,50.3,53.43)-.286*step(t,54.18,55.0)
        az=.233-.581*step(t,50.33,52.61)+.365*step(t,53.67,54.95)
        roll=-.164*cos(1.61*t)
        jaw=.12*hump(t,52.79,.71)
    else:
        pitch=.218+.236*hump(t,57.7,.72)-.156*sleep
        az=-.09-1.345*step(t,55.82,59.03)
        roll=.326*sleep
        jaw=0.
    H=yaw(az)@nod(pitch)@tilt(roll)
    head=stem+A(.50+.117*sin(pitch),.37*sin(az),.427-.405*sin(pitch)+.013*cos(4.2*t))
    head[2]-=.293*(1-headup)
    head+=A(-.315,-.021,.024)*sleep
    head[2]=max(.348,head[2])
    feet=[]
    for index in range(4):
        side=-1 if index%2==0 else 1
        fore=index<2
        cyc=(phase+(0.,.5,.173,.673)[index])%1
        d=.582
        # Constant speed on stance. Match the ground speed at toe-off and
        # touchdown; toes flex as the carpus folds on the swing.
        u=max(0.,(cyc-d)/(1-d))
        offset=(d*.5-cyc+smooth(u))*1.58
        lift=(sin(pi*u)**1.68)*gait
        stride=(offset if fore else offset-.036)*gait
        foot=A((.711 if fore else -.63)+stride,side*(.18+.044*lift),(.419 if fore else .33)*lift)
        inside=rest if fore else hind
        lie=A((1.192 if fore else -.24)-sleep*(.299 if fore else .10),side*(.207 if fore else .243)+(-.186 if fore else .176)*sleep,0.)
        foot=lerp(foot,lie,inside)
        bend=lift*(1.77*u-1.462)
        feet.append((foot,bend))
    return head,H,stem,hips,feet,rest,sleep,jaw,dx,gait,a

def _tailpaths(t,hips,rest,sleep,detail):
    # Motion propagates from base to tip; each brush has a distinct delay,
    # angular sweep and vertical wave. Each spine has a transported frame.
    u=np.linspace(0,1,39 if detail else 24,dtype=f)[None,:]
    k=np.arange(-4,5,dtype=f)[:,None]
    ph=1.71*t-4.78*u-.736*k+.24*np.sin(2.11*t+.65*k)
    arch=.5+.5*np.cos(.91*t-1.53*u+.38*k)
    turn=np.minimum(1.,np.abs(k)*.25)
    # Arrange nine counter-curving spines about an arc. The caudal vertebrae
    # remain close at their base, then the first bend opens up into a fan.
    spacing=.654+.049*np.sin(ph*.55)
    hand=np.sign(k)
    y=k*spacing*u*(1.33-.26*u)+.362*u*np.sin(ph-.06*k)
    y+=.151*np.sin(ph*1.54)*u**2+.071*np.sin(11.*u-2.1*t)*u
    x=-.567*np.sin(pi*u)-u*(.92-1.63*turn**2)
    x+=u*(.445*np.sin(ph*.884+.81*k)-.37*np.sin(.76*t-1.92*u+1.23*k))
    x+=.357*hand*u**3*np.cos(ph+1.1*k)
    z=u*(2.59-1.884*turn**2+.317*np.sin(ph+.5)+.30*arch)
    z+=.481*np.sin(3.69*u+.06*k)*u+.142*np.sin(7.4*u-.85*t+k*.291)*u
    # Raise the four outer tails out of the valley in a travelling wave.
    if 14.<t<25.:
        pulse=np.exp(-((t-18.238-.224*k-.41*u)/.901)**2)
        z+=.743*turn*pulse*u
        y-=.384*pulse*u**1.4
    # Fibres and central filaments trail a curling tip.
    w=np.maximum(0.,(u-.67)/.33)**2
    z+=.252*w*np.sin(ph*1.29+1.33*k+3.1*u)
    y+=.219*w*np.cos(ph*.98+.58*k+3.82*u)
    x+=.212*w*np.sin(2.34*t-.51*k-5.31*u)
    if t>55:
        arc=(u*(2.08+turn*1.47))
        x=lerp(x,.94*(1-np.cos(arc))-.431*np.sin(arc),sleep)
        y=lerp(y,(k*.34)*np.sin(.793*arc),sleep)
        z=lerp(z,(.21+.074*(4.-np.abs(k))+.072*np.sin(ph))*np.sin(arc),sleep)
    pos=np.stack([x,y,z],axis=-1)+hips+A(-.22,0,.024)
    pos[:,:,2]=np.maximum(pos[:,:,2],.188+.098*np.sin(u*3.9))
    return pos
def anchors(t):
    h,H,s,hips,feet,r,b,j,dx,g,a=_pose(float(t))
    tails=_tailpaths(t,hips,r,b,False)[:,-1,:]
    return dict(head=h,eye=h+H@A(.237,-.246,.057),nose=h+H@A(.624,0,-.103),paw=feet[0][0],tail=tails[0],tails=tails,hips=hips,forward=H[:,0],right=-H[:,1],up=H[:,2],dx=dx)


@lru_cache(None)
def _indices(r,s,wrap,b,flip):
    v=np.arange(b*r*s,dtype='i4').reshape(b,r,s)
    w=np.roll(v,-1,-1)
    j=(slice(None),slice(None,-1),slice(None,None if wrap else -1))
    a=v[j];e=w[j];d=a+s;c=e+s
    tri=np.stack([a,e,d,e,c,d],-1).reshape(-1,3)
    return tri[:,::-1].copy() if flip else tri

@lru_cache(None)
def _spline(n,sub):
    u=np.arange((n-1)*sub+1)/sub
    i=np.minimum(n-2,u.astype(int))
    t=(u-i)[:,None]
    eye=np.eye(n)
    m,p,q,r=eye[np.maximum(i-1,0)],eye[i],eye[i+1],eye[np.minimum(i+2,n-1)]
    return (p+(q-m)*(.5*t*(1-t)**2)+(q-p)*(t*t*(3-2*t))-(r-p)*(.5*t*t*(1-t))).astype(f)
@lru_cache(None)
def circle(n):
    u=(np.arange(n)*tau/n).astype(f)[None,None,:,None]
    return np.cos(u),np.sin(u)
def _transport(tangent):
    # Rotate each section about the shortest arc between adjacent tangents
    # using a prefix scan. The tangent may align with the world X axis at
    # the curling tips, so a fixed frame would produce sudden flips there.
    t=unit(tangent)
    a,b=t[:,:-1],t[:,1:]
    x,y,z=np.moveaxis(np.cross(a,b),-1,0)
    zero=np.zeros_like(x)
    K=np.stack([zero,-z,y,z,zero,-x,-y,x,zero],2).reshape(*x.shape,3,3)
    I=np.eye(3,dtype=f)
    R=I+K+K@K/np.maximum(.0001,1.+(a*b).sum(-1))[...,None,None]
    n=1
    while n<R.shape[1]:
        R[:,n:]=R[:,n:]@R[:,:-n]
        n*=2
    side=unit(np.cross(t[:,:1],A(1.,0.,0.)))
    z=unit(np.concatenate([side,(R@side[...,None])[...,0]],1))
    return unit(np.cross(z,t)),z
FROST=A(.96,.978,.971,1)
PEARL=A(.845,.899,.928,1)
BLUE=A(.526,.628,.707,1)
GREY=A(.357,.416,.47,1)
INK=A(.091,.062,.068,0)
RED=A(.74,.129,.078,1)
GOLD=A(.943,.572,.125,3)
HONEY=A(1.,.762,.397,4)
class Skin:
    def __init__(self,detail):
        self.detail=detail
        self.vertices=[]
        self.tris=[]
        self.color=[]
        self.start=0
        self.rand=np.random.default_rng(98251)
    def add(self,v,c,closed=False,flip=False):
        r,n=v.shape[-3:-1];b=v.size//(r*n*3)
        self.vertices.append(v.reshape(-1,3))
        self.tris.append(_indices(r,n,closed,b,flip)+self.start)
        self.color.append(np.broadcast_to(c,v.shape[:-1]+(4,)).reshape(-1,4))
        self.start+=v.size//3
    def build(self):
        return tuple(np.ascontiguousarray(np.concatenate(i),dtype=dtype) for i,dtype in ((self.vertices,f),(self.tris,'i4'),(self.color,f)))
    def tube(self,lines,c,n=12,sub=1,up=(0,1,0),billow=0,fixed=False,transport=False):
        # centreline xyz, cross-section radii along right and up.
        p=np.asarray(lines,dtype=f)
        p=p.reshape(-1,p.shape[-2],p.shape[-1])
        if sub>1: p=_spline(p.shape[1],sub)@p
        path=p[:,:,:3]
        tangent=np.gradient(path,axis=1)
        if transport:
            r,z=_transport(tangent)
        elif fixed:
            r=np.tile(A(0,1,0),(*path.shape[:2],1));z=np.tile(A(0,0,1),(*path.shape[:2],1))
        else:
            z=unit(np.cross(tangent,np.asarray(up,dtype=f)))
            r=unit(np.cross(z,tangent))
        cs,sn=circle(n)
        radius=np.maximum(.0001,p[:,:,3,None,None])
        height=np.maximum(.0001,p[:,:,-1,None,None])
        length=path.shape[1]
        u=np.linspace(0,1,length,dtype=f)[None,:,None,None]
        shape=1+billow*np.sin(11.*cs+4.*sn+5.67*u)*np.sin(21.*sn-9.*u)
        normal=r[:,:,None,:]*cs+z[:,:,None,:]*sn
        v=path[:,:,None,:]+shape*(radius*r[:,:,None,:]*cs+height*z[:,:,None,:]*sn)
        if callable(c): c=c(v,cs,sn,u)
        self.add(v,c,True)
        return v,normal
    def ell(self,p,r,c,n=14,m=9):
        center=np.asarray(p,dtype=f).reshape(-1,1,1,3)
        radius=np.asarray(r,dtype=f).reshape(-1,1,1,3)
        cs,sn=circle(n)
        ang=np.linspace(-pi/2+.0001,pi/2-.0001,m,dtype=f)[None,:,None,None]
        uv=np.concatenate([np.cos(ang)*cs,np.cos(ang)*sn,np.sin(ang)+cs*0],-1)
        self.add(center+radius*uv,c,True)
    def fur(self,v,n,density,width,length,shade=PEARL,sign=1,force=None,selection=None):
        if not self.detail:return
        # Hair clumps are folded ribbon surfaces. Neighboring strands share
        # their roots' motion but diverge at their tips.
        rng=self.rand
        b,h,w,_=v.shape
        count=density*b
        i=np.repeat(np.arange(b),density)
        j=rng.integers(1,h-1,count)
        k=rng.integers(0,w,count)
        jj=rng.uniform(-.47,.47,(count,1)).astype(f)
        kk=rng.uniform(0,1,(count,1)).astype(f)
        a=v[i,j,k]
        n0=n[i,j,k]
        tangent=sign*(v[i,j+1,k]-v[i,j-1,k])
        across=v[i,j,(k+1)%w]-a
        root=a+tangent*jj*.5+across*kk
        if force is not None:tangent=force(root,tangent)
        norm=unit(n0+kk*(n[i,j,(k+1)%w]-n0))
        side=unit(np.cross(norm,tangent))
        jitter=rng.uniform(0,1,(count,6)).astype(f)
        factor=1 if selection is None else selection(root)
        w0=width*(.45+.80*jitter[:,0:1])*factor
        length0=length*(.56+.61*jitter[:,1:2])*factor
        push=(.09+.196*jitter[:,2:3])*length0
        stream=(unit(tangent)+side*(jitter[:,3:4]-.5)*.37)*length0
        root-=norm*(w0*.38)
        mid=root+stream*.46+norm*push*.8
        tip=root+stream+norm*push
        a0=w0*side
        tip+=side*(jitter[:,4:5]-.5)*w0
        v=np.stack([root-a0,root+norm*w0*.42,root+a0,
                    mid-a0*.68,mid+norm*w0*.49,mid+a0*.68,
                    tip-side*.0001,tip,tip+side*.0001],1).reshape(count,3,3,3)
        base=np.broadcast_to(shade,(count,4)).astype(f).copy()
        base[:,:3]*=(.78+.29*jitter[:,5:6])
        c=np.broadcast_to(base[:,None,None,:],(count,3,3,4)).copy()
        c[:,:,:,:3]*=A(.864,.99,1.108)[None,:,None,None]
        c[:,:,1,:3]*=1.049
        # Increasing across is N cross tangent, so across cross tangent points inward.
        self.add(v,c,False,True)

def _tails(m,t,hips,rest,sleep):
    p=_tailpaths(t,hips,rest,sleep,m.detail)
    u=np.linspace(0,1,p.shape[1],dtype=f)[None,:]
    rad=.092*(1-u)+.261*np.maximum(0.,np.sin(pi*u**1.29))**.89
    rad=rad*(.837+.164*np.cos(np.arange(-4,5,dtype=f)[:,None]*.485))
    rad*=1-.39*sleep
    path=np.concatenate([p,rad[:,:,None]],2)
    def shade(v,cs,sn,u):
        lit=np.clip(.44+.41*cs+.16*np.sin(sn*12.+cs*13.+u*6.)+u*.37,0.,1.)
        paint=lerp(BLUE,FROST,lit)
        vein=u-.021*np.sin(cs*18.+sn*7.-3.*u)-.014*np.sin(cs*7.+sn*24.-5.*u)
        band=np.clip((vein-.823)/.048,0.,1.)*np.clip((.948-vein)/.043,0.,1.)
        paint[...,:3]=lerp(paint[...,:3],A(.981,.432,.165),band*.79)
        paint[...,:3]+=np.clip((vein-.955)*22.,0,1)*A(.223,.116,.03)
        return paint
    V,N=m.tube(path,shade,20 if m.detail else 11,up=(1,0,0),billow=.031,transport=True)
    m.fur(V,N,272,.016,.165,PEARL)
    # Thin gilt filaments woven down the length of the brushes.
    rows=[]
    for j in (1,6,12):
        strand=V[:,:,j%V.shape[2]]+.004*N[:,:,j%V.shape[2]]
        width=.0038*np.sin(u*pi)**2+.0001
        rows.append(np.concatenate((strand,np.broadcast_to(width[...,None],strand[:,:,:1].shape)),2))
    m.tube(np.concatenate(rows),GOLD,4,up=(1,0,0))

def _legs(m,stem,hips,feet,rest,sleep,gait,a):
    paths=[];toes=[];nails=[];digits=[];pads=[];hindpads=[];flocks=[]
    for i,(paw,bend) in enumerate(feet):
        side=2*(i%2)-1
        fore=i<2
        stance=(stem if fore else hips)+A(.043 if fore else .008,side*.133,.043)
        lower=paw+A(-.113,0,.15)+A(-.08,0,.06)*abs(bend)
        upper=lerp(stance,lower,.495)
        dx=lower[0]-stance[0]
        dz=stance[2]-lower[2]
        norm=max(.002,sqrt(dx*dx+dz*dz))
        ax=A(dz/norm,0,dx/norm)
        upper+=ax*((-1 if fore else 1)*sqrt(max(.02,.244-.228*norm**2)))
        upper[2]=max(.176,upper[2]); upper[1]+=side*.043
        hock=lerp(upper,lower,.67)
        hock+=A(-.229 if not fore else -.008,side*.015,.045)
        hock[2]=max(.103,hock[2])
        if fore:
            p=[(stance+A(0,0,.191),.016),(stance,.162),(lerp(stance,upper,.51),.154),(upper,.105),
               (lerp(upper,hock,.5),.088),(hock,.070),(lower,.068),(paw+A(-.044,0,.088),.088),(paw+A(.046,0,.071),.038)]
        else:
            p=[(stance+A(0,0,.208),.016),(stance,.197),(lerp(stance,upper,.51),.186),(upper,.133),
               (lerp(upper,hock,.43),.107),(hock,.071),(lower,.059),(paw+A(-.044,0,.088),.075),(paw+A(.046,0,.071),.029)]
        paths.append([(*point,width) for point,width in p])
        # Fold the wrist during recovery. The toe pad rolls flat before
        # hitting the water; spread all four digits as weight comes down.
        flex=nod(-bend*.715)
        compression=1-step(paw[2],0.,.075)
        digits.append(paw+flex@A(.004,0,.087-.003*compression))
        hindpads.append(paw+flex@A(-.043,0,.019))
        for j in (-1.5,-.5,.5,1.5):
            offset=.5-abs(j)
            point=paw+flex@A(.101+offset*.032,(.049+.007*compression)*j,.061-.0031*compression-.003*offset)
            toes.append(point)
            pads.append(point+flex@A(.003,0,-.046))
            nails.append([(*(point+flex@p),r) for p,r in [(A(.032,0,.002),.011),(A(.059,.003*j,-.009),.009),(A(.073,.005*j,-.032),.0003)]])
            for k in (-1,0,1):
                start=point+flex@A(-.05,.006*k,.039)
                top=point+flex@A(-.024,.016*k,.056+.002*cos(j*5.96+k))
                end=point+flex@A(.032+.012*sin(j+.8*k),.022*k,.041)
                flocks.append([(*start,.009),(*top,.009),(*end,.0001)])
    v,n=m.tube(paths,lambda v,c,s,u:lerp(PEARL,FROST,np.clip(.41+.5*s+.13*c,0,1)),18 if m.detail else 12,4 if m.detail else 2,billow=.041)
    m.fur(v,n,183,.010,.065,PEARL)
    m.ell(digits,(.128,.11,.077),PEARL,20 if m.detail else 12)
    m.ell(toes,(.067,.035,.056),FROST,14 if m.detail else 9)
    leathery=A(.309,.199,.211,0)
    m.ell(pads,(.043,.025,.012),leathery,10,6)
    m.ell(hindpads,(.069,.073,.019),leathery,12,7)
    m.tube(nails,GREY,7,2,up=(0,0,1))
    if m.detail:m.tube(flocks,PEARL,4,2)


def _body(m,t,h,H,stem,hips,gait,a):
    # Pelvis, lumbar narrowing, rib cage, sternum and arch of the neck.
    anchor=h-H[:,0]*.153-.038*H[:,2]
    arch=.052*max(0,sin(2*a+.12))*gait
    collar=lerp(stem,anchor,.53)+A(-.061,0,.047)
    spine=np.array([
        [*(hips+A(-.303,0,.042)),.002,.002],
        [*(hips+A(-.229,0,.014)),.162,.169],
        [*hips,.235,.251],
        [*lerp(hips,stem,.18)+A(0,0,.014+arch*.63),.231,.254],
        [*lerp(hips,stem,.341)+A(0,0,.023+arch),.196,.219],
        [*lerp(hips,stem,.523)+A(0,0,-.006+arch*.70),.214,.273],
        [*lerp(hips,stem,.733)+A(0,0,-.043),.253,.337],
        [*lerp(hips,stem,.939)+A(0,0,-.058),.258,.359],
        [*lerp(stem,collar,.37)+A(.01,0,-.034),.272,.345],
        [*collar,.267,.34],
        [*lerp(collar,anchor,.72),.224,.302],
        [*anchor,.218,.223],
        [*lerp(anchor,h,.87),.143,.178]],dtype=f)
    spine[:,2]=np.maximum(spine[:,2],.036+spine[:,4])
    def shade(v,c,s,u):
        lit=np.clip(.51+.3*s+.126*np.cos(c*14.-7.*s+u*6.8)+.189*np.sin(4.5*u),0,1.)
        return lerp(BLUE,FROST,lit)
    V,N=m.tube(spine,shade,28 if m.detail else 16,4 if m.detail else 2,billow=.028)
    def stream(p,d):
        d=-unit(d)
        d[:,2]-=.72
        return d
    m.fur(V,N,742,.015,.162,PEARL,force=stream)
    # Curved mane blades terminate on staggered arcs about the shoulders.
    rows=[];ink=[]
    for i in range(2):
        for j in range(36 if m.detail else 20):
            v=j*tau/(36 if m.detail else 20)
            z=A(-.517,0,.823)*cos(v)+A(0,1,0)*sin(v)
            loc=lerp(collar,anchor,.29+.182*i)
            base=loc+z*.184
            tip=loc+z*(.39+.04*sin(j*9.37+i)-.053*i)+A(-.22-.078*i,0,-.198)
            mid=lerp(base,tip,.545)+z*.034
            rows.append([(*base,.031,.027),(*mid,.064,.043),(*tip,.001,.002)])
            ink.append(lerp(BLUE,FROST,.67+.192*cos(j*3.948+i)))
    m.tube(rows,np.asarray(ink)[:,None,None,:],7,2,up=(0,1,0))

# Cross-sections of the bony skull, orbital plane and bridge of the muzzle.
_SKULL=A(
 (-.385,0.,.018,.006,.012),(-.324,0.,.035,.145,.186),
 (-.246,0.,.04,.233,.253),(-.098,0.,.02,.305,.311),
 (.031,0.,.014,.33,.294),(.108,0.,.003,.322,.276),
 (.152,0.,.001,.305,.251),(.193,0.,-.005,.285,.232),
 (.235,0.,-.019,.249,.201),(.275,0.,-.039,.206,.171),
 (.319,0.,-.064,.151,.131),(.367,0.,-.083,.115,.099),
 (.426,0.,-.091,.101,.076),(.534,0.,-.095,.077,.067),
 (.589,0.,-.097,.061,.052),(.622,0.,-.111,.013,.023))
@lru_cache(None)
def _head_table():return _spline(len(_SKULL),20)@_SKULL
def _surface(x,z):
    tab=_head_table()
    z0=np.interp(x,tab[:,0],tab[:,2])
    w=np.interp(x,tab[:,0],tab[:,3])
    h=np.interp(x,tab[:,0],tab[:,4])
    return (w*np.sqrt(np.maximum(0,1-((z-z0)/h)**2))).astype(f)
def _eyes(m,t):
    # The amber cornea is a continuous curved almond. The eyelid edges
    # trace independent arcs, meeting in front of the iris on a blink.
    close=blink(t)
    gaze=(.81*hump(t,.4,.214)-.54*hump(t,1.38,.32)+.46*sin(1.88*t)+.67*hump(t,52.09,.41))
    pupils=.82+.23*sin(3.164*t)+.34*hump(t,53.5,.53)
    for side in (-1,1):
        def shape(v,w):
            o=np.maximum(.00002,1.-v*v)**.814
            x=.236+.0645*v
            z=.056-.048*v-.009*close*o-.004*(1.-v*v)
            z=z+o*(.031-.0006*v)*(1.-.988*close)*w
            y=_surface(x,z)+.0021+.008*(1-v*v)*(1-w*w)*(1.-.879*close)
            return np.stack(np.broadcast_arrays(x,y*side,z),-1)
        v=np.linspace(-1,1,88 if m.detail else 28,dtype=f)[:,None]
        w=np.linspace(-1,1,52 if m.detail else 16,dtype=f)[None,:]
        pts=shape(v,w)
        # Irregular iris striae, dark limbal ring, tapered vertical pupil.
        dx=((pts[:,:,0]-.236)*.631-(np.abs(pts[:,:,1])-.2425)*.779-.013+.009*gaze*side)/.040
        dy=(pts[:,:,2]-.054)/.047
        r=np.sqrt(dx*dx+dy*dy)
        th=np.arctan2(dy,dx)
        veins=.425+.23*np.sin(34.*th+2.*r)+.16*np.cos(64.*th-1.42*r)+.11*np.cos(19.4*th+.609)
        lit=np.clip(.23+.31*veins+.51*(1.-r)+.26*np.cos(r*8.)-.19*dy,0.,1.)
        iris=lerp(A(.488,.103,.027),A(1.28,.908,.301),lit[...,None])
        rim=1.-np.clip((r-.84)/.17,0.,1.)
        sclera=lerp(A(.089,.052,.052),A(.23,.127,.091),np.clip((r-1.12)*.88,0.,1.)[...,None])
        pupil=np.clip(14.*(np.abs(dx)-pupils*(.173-.277*dy*dy)),0.,1.)
        c=lerp(sclera,lerp(A(.031,.016,.018),iris,pupil[...,None]),rim[...,None])
        reflection=np.exp(-((dy-.42)/.223)**2-(dx/.92)**4)
        c+=reflection[...,None]*A(.132,.16,.194)
        glint=np.exp(-((dy-.314)/.116)**2-((dx+.254*side)/.137)**2)
        c+=glint[...,None]*A(1.12,1.05,.92)
        c=lerp(c,A(.058,.035,.033),np.clip((np.abs(w)-.869)/.09+close**8,0,1)[...,None])
        material=np.full((*r.shape,1),5.,f)
        m.add(pts,np.concatenate([c,material],2),flip=side<0)
        if m.detail:
            # The palpebral region carries a much shorter, denser coat than
            # the ruff. Comb groups of individual fibres away from each lid.
            rng=m.rand
            count=527
            u0=rng.uniform(-1.29,1.18,(count,1,1)).astype(f)
            direction=rng.choice(A(-1,1),size=(count,1,1))
            dist=rng.random((count,1,1)).astype(f)**1.62
            rad=rng.uniform(.00036,.0021,(count,1,1)).astype(f)
            length=rng.uniform(.009,.037,(count,1,1)).astype(f)
            bend=rng.uniform(-.437,.437,(count,1,1)).astype(f)
            theta=np.linspace(0.,1.,3,dtype=f)[None,:,None]
            offset=np.linspace(-1.,1.,3,dtype=f)[None,None,:]
            u=u0-(theta*length+.003*offset*(1.-theta))/.0645
            x=.236+.0645*u
            # Compute the bottom/upper margin at the actual moving x value.
            ext=np.maximum(0.,1.-u*u)**.814
            bottom=.056-.048*u-.004*(1.-u*u)-.009*close*ext
            z=bottom+direction*(.0318*ext*(1.-.987*close)+.0062+.069*dist)
            z+=direction*(theta*length*(.37+.61*bend)+offset*rad*(1.-theta))
            elev=.00073+.00076*theta+.00086*(1.-np.abs(offset))
            y=side*(_surface(x,z)+elev)
            ink=lerp(A(.628,.733,.821,1),FROST,.69*dist+.30*rng.random((count,1,1,1)).astype(f).reshape(count,1,1))
            fur=ink[:,None,:,:] if ink.ndim==3 else ink
            c=np.broadcast_to(fur,(count,3,3,4)).copy()
            c[:,:,:,:3]*=(.88+.19*theta)[:,:,:,None]
            selfown=np.stack([x,y,z],-1)
            selfown[direction[:,0,0]<0]=selfown[direction[:,0,0]<0,:,::-1,:]
            m.add(selfown,c,flip=side>0)
        # Lid rims and vermilion brow flourishes.
        arc=np.linspace(-1.,1.,35 if m.detail else 19,dtype=f)
        lash=[]
        for up in (-1,1):
            line=shape(arc,up)
            widths=(.0006+(.0038 if up==-1 else .0068)*np.maximum(0.,1-arc*arc)**.46)*(1-.337*arc)
            lash.append(np.concatenate([line,widths[:,None]],1))
        m.tube(lash,INK,7,up=(1,0,0))
        top=shape(arc,1)
        top[:,1]+=.002*side
        top[:,2]+=.0114*(1.-arc*arc)
        m.tube(np.concatenate([top,(.0049*(1-arc*arc)+.0004)[:,None]],1),RED,6,up=(1,0,0))
        for j in (0,1,2):
            v=np.linspace(0.,1.,25 if m.detail else 11,dtype=f)
            x=.181-.408*v-.022*j
            z=.112+.116*v-.017*j-.026*j*v-.015*np.sin(2.*pi*v)
            y=side*(_surface(x,z)+.0018)
            r=(.012-.004*j)*np.maximum(0.,np.sin(pi*v))**.87+.00015
            m.tube(np.stack([x,y,z,r],-1),[RED,INK,GOLD][j],6)
        # Sculpted bright arch above the socket.
        v=np.linspace(0.,1.,24,dtype=f)
        x=.316-.469*v
        z=.039+.222*v+.041*np.sin(v*4.81)-.008*np.sin(2*pi*v)
        y=side*(_surface(x,z)-.015)
        r=.028*np.sin(pi*v)+.003
        m.tube(np.stack([x,y,z,r],-1),PEARL,9)

def _ears(m,t):
    for side in (-1,1):
        ear=A(-.074,.207*side,.192)
        height=.468
        twitch=.23*hump(t,1.77+side*.118,.142)+.29*hump(t,3.21+side*.016,.19)+.314*hump(t,21.31+side*.085,.143)+.216*hump(t,53.3+side*.123,.115)
        pose=yaw(side*(.41+.14*sin(4.04*t+side)-twitch))@tilt(-side*(.308+.079*sin(1.698*t+side)+twitch+.418*step(t,56.,58.)))@nod(-.24-.172*sin(1.92*t+side))
        rows=19 if m.detail else 13
        n=24 if m.detail else 16
        u=np.linspace(0,1,rows,dtype=f)[:,None]
        th=np.arange(n,dtype=f)[None,:]*tau/n
        v=np.cos(th)
        w=np.sin(th)
        width=(.127+.064*np.sin(pi*u))*(1-u**1.42)**.693+.0002
        rim=np.clip((v-.21)/.5,0.,1.)
        x=width*(.41*v-.459*rim**2)
        y=width*w
        z=u*height+.0*v
        p=np.stack([x,y,z],-1)
        s=lerp(BLUE,FROST,(.32+.67*(1-u)+.037*v)[...,None])
        tissue=lerp(A(.33,.171,.189,1),A(.914,.522,.397,1),(.83*u+.14*rim)[...,None])
        s=lerp(s,tissue,np.clip((rim-.42)*2.5,0,1)[...,None]*(1-u**6)[...,None])
        m.add(ear+p@pose.T,s,True)
        for direction in (-1,1):
            line=np.stack([(.24*width)[:,0],width[:,0]*direction*.961,u[:,0]*height],-1)@pose.T+ear
            radius=.014*(1-u)**.46+.0003
            m.tube(np.concatenate([line,radius],1),FROST,7)
        if m.detail:
            tuft=[]
            for i in range(21):
                length=.056+.039*sin(2.688*i)
                v0=np.array([.034,.108*(-1 if i%2 else 1)*(1-.018*i),.056+.012*i+.018*sin(i*3.84)])
                v1=v0+A(.009,-.278*v0[1],length*.6)
                v2=v0+A(.006,-.397*v0[1]+.02*sin(i*4.32),length)
                tuft.append([(*(ear+pose@point),radius) for point,radius in [(v0,.008),(v1,.005),(v2,.0001)]])
            m.tube(tuft,PEARL,4)


def _muzzle(m,jaw):
    # Continuous dark mouth fissure, upper lip, taper to the teeth and tongue.
    pivot=A(.125,0,-.138)
    op=nod(jaw)
    lines=A((.125,0,-.141,.109,.041),(.264,0,-.176,.114,.048),(.335,0,-.173,.092,.032),
        (.426,0,-.159,.075,.024),(.499,0,-.145,.064,.02),(.577,0,-.14,.032,.012))
    m.tube(lines,INK,17,3,fixed=True)
    lower=A((.092,0,-.159,.156,.066),(.251,0,-.183,.121,.065),(.322,0,-.19,.101,.052),
        (.418,0,-.183,.078,.045),(.49,0,-.173,.064,.039),(.553,0,-.156,.041,.025),(.568,0,-.148,.007,.009))
    lower[:,:3]=pivot+(lower[:,:3]-pivot)@op.T
    m.tube(lower,lambda v,c,s,u:lerp(PEARL,INK,np.clip((s-.458)*2.9,0,1)),22,3,fixed=True)
    m.ell(pivot+op@(A(.389,0,-.162)-pivot),(.114,.071,.022),A(.397,.102,.098,0))
    canines=[]
    for i in range(4):
        for side in (-1,1):
            start=A(.476-.039*i,(.048+.007*i)*side,-.137-.007*i)
            length=(.084 if i==0 else .063)*(.294+.706*step(jaw,.062,.214))
            width=.011 if i==0 else .009
            tip=start+A(-.015,.004*side,-length)
            base=lerp(start,tip,.57)+A(.007,0,0)
            canines.append([(*start,width),(*base,width*.56),(*tip,.0002)])
    m.tube(canines,A(.98,.897,.728,0),8,2)
    m.tube(A((.543,0,-.081,.059,.054),(.584,0,-.085,.074,.052),
        (.61,0,-.093,.063,.045),(.625,0,-.097,.033,.035),(.637,0,-.101,.001,.005)),A(.12,.122,.132,5),21,4,fixed=True)
    m.ell([(.613,-.044,-.081),(.613,.044,-.081)],(.009,.019,.016),A(.026,.017,.024,0))
    m.ell((.619,0,-.065),(.002,.018,.004),A(.624,.669,.726,5))
    # Tactile whiskers flare around an actual foreshortened muzzle.
    whiskers=[];dots=[]
    for side in (-1,1):
        for i in range(12 if m.detail else 5):
            x=.382+.018*(i%6)
            z=-.091+.024*(i//6)+.007*sin(3.67*i)
            y=float(_surface(x,z))*side
            start=A(x,y,z)
            mid=start+A(-.026-.019*cos(i*2.71),side*.134,.01+.029*cos(1.86*i))
            tip=start+A(-.198-.088*sin(4.31*i),side*(.22+.102*sin(2.53*i)),.056*cos(1.85*i)-.024)
            whiskers.append([(*start,.00126),(*mid,.00067),(*tip,.00003)])
            dots.append(start)
    m.tube(whiskers,A(.919,.844,.717,1),4,4 if m.detail else 2,up=(0,0,1))
    m.ell(dots,(.003,.002,.003),GREY,6,4)
def _head(m,t,jaw):
    def shade(v,c,s,u):
        tone=np.clip(.767+.07*np.cos(c*8.+s*21.+u*7.)+.095*np.sin(s*12.),0.,1.)
        lum=lerp(BLUE,FROST,tone)
        under=np.exp(-((u-.549)/.105)**2-((s-.32)/.27)**2)
        lum=lerp(lum,A(.341,.221,.203,1),under*.61)
        return lum
    V,N=m.tube(_SKULL,shade,48 if m.detail else 26,4 if m.detail else 2,fixed=True)
    def mask(p):
        return np.clip((.193-p[:,0:1])/.13,0.,1.)
    m.fur(V,N,597,.0115,.068,FROST,sign=-1,selection=mask)
    # Layered cheek tufts splay toward the back and accentuate the eyes.
    lines=[];shades=[]
    for side in (-1,1):
        for j in range(2):
            count=32 if m.detail else 14
            for i in range(count):
                q=i/(count-1)
                angle=(q-.5)*2.274-.205+.033*sin(4.36*i+2.1*j)
                theta=angle+.079*sin(3.118*i+j)
                # The locks have different lengths, with one long train at
                # the cheekbone. Their roots continue forward under the eyes.
                start=A(.154+.024*j,side*.213*cos(angle),.159*sin(angle))
                base=A(.104+.017*j,side*.283*cos(angle),.226*sin(angle))
                point=A(-.086+.085*j,side*(.319+.017*cos(i*7.041))*cos(angle),.299*sin(angle))
                end=.342+.061*sin(i*2.368+j)-.112*j+.087*cos(2.13*angle)
                tip=A(-end,side*(.406-.043*j+.039*sin(2.84*i))*cos(theta),.351*sin(theta)-.033*j+.066*cos(i*2.11))
                trail=lerp(point,tip,.61)+A(0,side*.029,-.019)
                lines.append([(*start,.007,.015),(*base,.024,.031),(*point,.046,.047),(*trail,.034,.028),(*tip,.00015,.001)])
                shades.append(lerp(BLUE,FROST,.67+.135*cos(i*4.239)+.039*j))
    m.tube(lines,np.asarray(shades)[:,None,None,:],7 if m.detail else 6,1,up=(0,1,0))
    # Cinnabar flame marking on the forehead.
    deco=[];paint=[]
    for side in (-1,1):
        for j in range(3):
            u=np.linspace(0.,1.,18 if m.detail else 12,dtype=f)
            slot=.013+j*.019
            x=.308-.176*u-.017*j
            y=side*(.006+slot*np.sin(u*pi)+.031*j*u)
            tab=_head_table()
            z0=np.interp(x,tab[:,0],tab[:,2])
            w=np.interp(x,tab[:,0],tab[:,3])
            rz=np.interp(x,tab[:,0],tab[:,4])
            z=z0+rz*np.sqrt(np.maximum(0,1-(y/w)**2))+.0013
            r0=(.012-j*.003)*np.maximum(0.,np.sin(pi*u))**.74+.0003
            deco.append(np.stack([x,y,z,r0],-1))
            paint.append((RED,GOLD,RED)[j])
    m.tube(deco,np.asarray(paint)[:,None,None,:],6)
    _eyes(m,t)
    _ears(m,t)
    _muzzle(m,jaw)

def mesh(t,detail=True):
    h,H,stem,hips,feet,rest,sleep,jaw,dx,gait,a=_pose(float(t))
    m=Skin(detail)
    _tails(m,t,hips,rest,sleep)
    _legs(m,stem,hips,feet,rest,sleep,gait,a)
    _body(m,t,h,H,stem,hips,gait,a)
    first=len(m.vertices)
    _head(m,t,jaw)
    m.vertices[first:]=[np.concatenate(m.vertices[first:])@H.T+h]
    return m.build()

