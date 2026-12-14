"""Animated three-dimensional bestiary. World up +Z, rostral direction +X.
All musculature, markings, antler branches, whiskers and locomotion originate
in model space. Vertex order is fixed so poses can be baked as shape keys.
"""
from math import sin,cos,pi,sqrt,tau,exp
from functools import lru_cache
import numpy as np
V=np.asarray
def vec(x,y,z): return np.array((x,y,z))
def ease(a,b,t):
    x=min(1.,max(0.,(t-a)/(b-a)))
    return x*x*(3.-2.*x)
def pulse(t,a,w): return exp(-((t-a)/w)**2)
def xz(p=0,y=0,r=0):
    a,b=cos(p),sin(p); c,d=cos(y),sin(y); e,f=cos(r),sin(r)
    return np.array(((a*c, -d*e-c*b*f, d*f-c*b*e),
                     (a*d,  c*e-d*b*f,-c*f-d*b*e),
                     (b,    a*f,       a*e)))
def U(a):
    return a/np.sqrt(np.maximum(1.e-14,(a*a).sum(axis=-1,keepdims=True)))
def _pose(t,deer):
    if not deer:
        u=min(1.,max(0.,(t-5.45)/1.90))
        arc=4.*u*(1.-u)
        leap=ease(5.19,5.53,t)*(1.-ease(7.26,7.55,t))
        tense=pulse(t,5.255,.105)
        land=pulse(t,7.474,.122)
        g=(t-(5.45 if t<6.4 else 7.35+.43))/.68
        stride=sin(tau*g)*(1.-leap)
        z=1.+.093*stride+.028*cos(2.*tau*g)*(1.-leap)+1.55*arc-.145*land-.115*tense
        flex=.109*cos(tau*g)*(1.-leap)+.272*leap*(1.-2.*u)+.13*pulse(t,5.415,.15)-.156*pulse(t,7.399,.14)
        extend=1.+.095*stride+.097*leap
        thorax=vec(.615*extend,0,z+.61*flex+.031)
        hip=vec(-.614*extend,0,z-.61*flex+.006)
        snarl=pulse(t,6.285,.331)
        yaw=-.082-.507*snarl+.144*pulse(t,7.087,.158)+.047*stride-.214*ease(7.66,8.56,t)
        pitch=-.139+.145*snarl+.054*stride-.13*land+.071*flex
        axis=xz(pitch,yaw,.039*sin(t*8.1))
        skull=thorax+vec(.422,.098*yaw,.225-.044*stride+.061*snarl+.22*flex)
        eye=skull+axis@vec(.159,-.137,.039)
        nose=skull+axis@vec(.342,0,-.053)
        jaw=.046+.427*snarl+.059*stride+.117*land+.068*ease(7.55,8.51,t)
        return dict(x=(t-4.25)*4.25,chest=thorax,hip=hip,head=skull,eye=eye,nose=nose,
                    stride=stride,gait=g,arc=arc,leap=leap,flight=u,height=1.86+1.55*arc,
                    jaw=max(.018,jaw),axis=axis,flex=flex)
    # Rear around the planted hind hooves, with the poll still able to pivot.
    rearing=ease(10.908,11.816,t)*(1.-ease(12.185,12.942,t))
    bow=ease(12.729,13.982,t)
    settle=pulse(t,13.004,.151)
    raise_head=ease(9.903,10.87,t)
    walk=1.-ease(10.159,10.83,t)
    g=(t-8.75)/1.48
    pitch=.82*rearing-.092*settle-.035*walk*sin(tau*2*g)
    hip=vec(-.683,0,1.405+.101*rearing+.033*walk*sin(tau*2*g)-.024*settle)
    thorax=hip+vec(1.352*cos(pitch),0,1.352*sin(pitch)+.058)
    turn=.14*sin(t*2.6)-.26*bow-.301*pulse(t,10.52,.491)
    tilt=.16+.29*raise_head-.614*bow+.019*cos(t*4.)+.193*rearing
    skull=thorax+vec(.61-.13*raise_head+.318*bow-.586*rearing,.312*turn,
                          .806+.158*raise_head-.543*bow+.03*sin(tau*g*2.)*walk-.037*settle)
    axis=xz(-.477+tilt,turn,-.067*bow+.035*cos(t*3.))
    eye=skull+axis@vec(.12,-.143,.02)
    nose=skull+axis@vec(.454,0,-.152)
    decel=min(.671,max(0.,t-10.159))
    x=1.06*(min(t,10.159)-8.75+decel-decel**3/.671**2+.5*decel**4/.671**3)
    return dict(x=x,chest=thorax,hip=hip,head=skull,eye=eye,nose=nose,walk=walk,
                gait=g,rear=rearing,height=3.235+rearing-.653*bow,axis=axis,flex=pitch,jaw=.023)
def info(t):
    """Locators in rig space and accumulated world X travel for camera matching."""
    return _pose(t,t>=8.75)

@lru_cache(512)
def spline(n,k):
    # Catmull-Rom basis. No SciPy dependency in Blender's embedded Python.
    a=np.linspace(0,n-1,(n-1)*k+1)
    i=np.minimum(n-2,a.astype(int));u=a-i
    p=np.eye(n)
    return (p[i]*(1.-3*u*u+2*u**3)[:,None]+p[i+1]*(3*u*u-2*u**3)[:,None]
            +(p[i+1]-p[np.maximum(0,i-1)])*(.5*u*(1-u)**2)[:,None]
            +(p[np.minimum(n-1,i+2)]-p[i])*(.5*u*u*(u-1))[:,None])
@lru_cache(512)
def grid(m,n):
    ix=np.arange(m*n,dtype='i').reshape(m,n)[:-1]
    jx=np.roll(ix,-1,1)
    return np.stack((ix,jx,jx+n,ix,jx+n,ix+n),-1).reshape(-1,3)
@lru_cache(128)
def ring(n):
    a=np.arange(n)*(tau/n)
    return np.cos(a)[None,:,None],np.sin(a)[None,:,None]
@lru_cache(512)
def interval(n):return np.linspace(0.,1.,n)
def tint(a,b,t):return V(a)+(V(b)-V(a))*t[...,None]
def sat(x):return np.clip(x,0.,1.)
def sp(a,b,x):
    v=sat((x-a)/(b-a));return v*v*(3.-2.*v)
def four(c):return V(c,float)/255.
WHITE=four((246,235,210));UMBER=four((64,32,25));BLACK=four((24,14,19))
GOLD=four((255,182,53));BONE=four((251,225,173));SKIN=four((117,67,58))
BRICK=four((169,44,20));RED=four((213,87,31));RUST=four((178,63,28))
IVORY=four((225,232,230));ASH=four((126,147,161));PINK=four((182,105,91))
def pelage(m,n,s,rows,fade=1.,deer=False,tail=False):
    # UV-stable rosettes with asymmetric, broken rings and a paler underside.
    x=interval(m)[:,None]*rows
    a=np.arange(n)[None,:]*tau/n
    y=a/tau*s
    nod=(np.sin(35.7*x+22.3*a)+np.sin(7.4*x-36.2*a)+np.sin(6.3*x+13.7*a))*.028
    if deer:
        silk=.72+.155*np.sin(a)+.073*np.cos(15*a+1.2*x)+.41*nod
        fur=tint(ASH,WHITE,silk)
        spots=sp(.22,.035,np.hypot((x%1)-.5,(y%1)-.5))*sp(-.12,.58,np.sin(a))*.84
        return tint(fur,WHITE,spots)
    y=y+.092*np.cos(x*4.)+.045*np.sin(3*a)
    x=x+.233*np.sin(1.78*y)+.062*np.cos(3*a)+nod
    d=np.floor(x)*46.32+np.floor(y)*11.04
    u=(x%1)-.5+.145*np.sin(d*6.27)
    v=(y%1)-.5+.122*np.sin(89.*d)+nod
    r=np.hypot(u+.08*v,v*.90)
    light=sp(-.28,-.735,np.sin(a)+.09*nod)
    under=tint(RUST+nod[...,None],WHITE,light)
    pattern=sp(.399,.259,r+.058*np.sin(2.16*d))*(.98-.671*sp(.211,.107,r)*sp(-.44,.24,np.sin(d)))
    if tail:
        stripes=sp(.195,.022,abs(x%1-.5))
        pattern=np.maximum(pattern,stripes*sp(.25,.73,interval(m)[:,None]))
        under=tint(under,WHITE,sp(.871,.996,interval(m)[:,None]))
    return tint(under,BLACK,pattern*fade)
@lru_cache(256)
def furmap(m,n,rows,s,fade,d,tail):
    return pelage(m,n,s,rows,fade,d,tail)
class Mesh:
    def __init__(self,detail):
        self.d=detail;self.v=[];self.c=[];self.f=[];self.count=0
        self.rot=np.eye(3);self.o=np.zeros(3);self.rand=np.random.default_rng(81273)
    def push(self,p,c,mat=1):
        m,n=p.shape[:2]; l=m*n
        self.v.append((p.reshape(l,3)@self.rot.T)+self.o)
        self.f.append(grid(m,n)+self.count)
        cols=np.empty((m,n,4),np.float32)
        cols[:,:,:3]=c;cols[:,:,3]=mat
        self.c.append(cols.reshape(l,4));self.count+=l
    def fleece(self,v,axis,off,colors,traits):
        # Sparse tapered tufts sit straight on the deforming skin. Each uses
        # the rest UV throughout, including leg flexion and jaw articulation.
        m,n=v.shape[:2]
        amount,length,span,direction=traits
        g=self.rand
        x=g.integers(2,m-2,amount); y=g.integers(0,n,amount)
        f=g.random((amount,1)); w=g.random((amount,1))
        b=(y+1)%n
        base=(1.-w)*(v[x,y]*(1.-f)+v[x+1,y]*f)+w*(v[x,b]*(1.-f)+v[x+1,b]*f)
        N=U(off[x,y]*(1.-w)+off[x,b]*w)
        T=U(axis[x]*(1.-f)+axis[x+1]*f)*direction
        J=U(np.cross(T,N))
        size=span*g.uniform(.55,1.45,(amount,1))
        reach=length*g.uniform(.54,1.42,(amount,1))
        root=base-N*size*.33
        tip=base+(T+.29*N+g.uniform(-.206,.206,(amount,1))*J)*reach
        hair=np.stack((root+J*size,root-J*size,tip),1)
        self.v.append(hair.reshape(-1,3)@self.rot.T+self.o)
        self.f.append(np.arange(self.count,self.count+amount*3,dtype='i').reshape(-1,3))
        shade=(1.-w)*(colors[x,y]*(1.-f)+colors[x+1,y]*f)+w*(colors[x,b]*(1.-f)+colors[x+1,b]*f)
        c=np.ones((amount,3,4),dtype=np.float32)
        c[:,:,:3]=shade[:,None,:]*(np.array([.933,.965,1.053])[None,:,None]*g.uniform(.905,1.077,(amount,1,1)))
        self.c.append(c.reshape(-1,4));self.count+=amount*3
    def line(self,points,r,c,n=10,k=2,mat=1,guide=(0,1,0),spot=None,grain=0.,fleece=None):
        n=n if self.d else max(4,n*51//100)
        k=k if self.d else max(1,k//2)
        P=spline(len(points),k)
        v=P@V(points)
        axis=np.empty_like(v)
        axis[1:-1]=v[2:]-v[:-2];axis[0]=v[1]-v[0];axis[-1]=v[-1]-v[-2]
        axis=U(axis)
        side=U(guide-(axis*guide).sum(1)[:,None]*axis)
        top=np.cross(axis,side)
        rad=V(r)
        if rad.ndim==1:rad=np.stack((rad,rad),1)
        rad=np.maximum(.00018,P@rad)
        cy,sz=ring(n)
        off=(side*rad[:,0:1])[:,None,:]*cy+(top*rad[:,1:])[:,None,:]*sz
        if spot is not None:c=furmap(len(v),n,*spot)
        elif V(c).ndim>1:c=(P@c)[:,None,:]
        if grain:
            g=np.sin(5*tau*np.arange(n)[None,:]/n+7.*interval(len(v))[:,None])
            h=np.cos(7*tau*np.arange(n)[None,:]/n-19.*interval(len(v))[:,None])
            off*=1.+grain*(g+.55*h)[:,:,None]
            c=c*(1.+grain*3.*(g+.5*h)[:,:,None])
        pos=v[:,None,:]+off
        self.push(pos,c,mat)
        if fleece and self.d:self.fleece(pos,axis,off,np.broadcast_to(c,pos.shape),fleece)
    def bead(self,center,r,c,mat=1,n=12,R=None):
        n=n if self.d else max(5,n//2)
        E=sphere(n)
        coords=E*V(r)
        if R is not None:coords=coords@R.T
        self.push(coords+V(center),c,mat)
    def done(self):
        return (np.ascontiguousarray(np.concatenate(self.v),dtype=np.float32),
                np.ascontiguousarray(np.concatenate(self.f),dtype=np.int32),
                np.clip(np.concatenate(self.c),0.,[1.,1.,1.,5.]).astype(np.float32))
@lru_cache(32)
def sphere(n):
    a=(interval(max(5,n*2//3))-.5)*(pi-.002)
    u,v=ring(n)
    cosA=np.cos(a)[:,None,None]
    return np.concatenate((np.broadcast_to(np.sin(a)[:,None,None],(len(a),n,1)),cosA*u,cosA*v),2)

def torso(g,t,p,d):
    rear=p['hip']; chest=p['chest']; head=p['head'];axis=p['axis']
    length=np.linalg.norm(chest-rear)
    f=(chest-rear)/length; up=vec(-f[2],0,f[0])
    if d:
        curve=[(-.255,.015,.002,.002),(-.208,.008,.157,.201),(-.091,.005,.227,.291),
            (.03,-.006,.258,.303),(.224,-.029,.243,.268),(.46,-.066,.227,.235),
            (.755,-.078,.267,.285),(.985,-.071,.296,.343),(1.18,-.039,.289,.39),
            (1.36,-.007,.252,.374),(1.502,.006,.181,.279),(1.599,.036,.072,.152),(1.636,.041,.004,.005)]
    else:
        s=p['stride']
        curve=[(-.251,.029,.003,.008),(-.186,.01,.174,.182),(-.133,-.007,.22,.243),
            (.015,.018,.243,.272),(.198,.006,.24,.262),(.385,.009-.096*s,.201,.209),(.568,-.011-.106*s,.212,.221),
            (.763,-.043-.074*s,.251,.274),(.972,-.047-.019*s,.285,.333),
            (1.16,-.016,.298,.326),(1.31,.002,.247,.308),(1.44,.012,.174,.239),
            (1.51,-.006,.072,.114),(1.552,.001,.003,.005)]
    xyz=[rear+f*(x*length/(1.352 if d else 1.23))+up*z for x,z,_,_ in curve]
    g.line(xyz,[(a,b) for _,_,a,b in curve],WHITE,n=102 if g.d else 61,k=12 if g.d else 7,spot=(12,12,.98,d,False),grain=.0065,fleece=(1580,.052 if d else .038,.007,-1))
    if d:
        # Long S-shaped neck sweeps to the occiput, dragon-like as in early
        # Chinese depictions. The mane starts between the scapulae.
        R=head-chest
        yy=vec(0,1,0)
        a=chest-f*.275+up*.129
        b=chest+.201*R-f*.061
        c=chest+.434*R+vec(-.068,0.,.016)
        e=chest+.666*R+vec(-.066,0.,.028)
        j=head-axis[:,0]*.111-axis[:,2]*.064
        path=[a,b,c,e,j,head,head+axis[:,0]*.068]
        g.line(path,[(.164,.152),(.259,.328),(.213,.256),(.175,.196),(.149,.172),(.134,.128),(.06,.062)],IVORY,
               n=48,k=5,guide=yy,spot=(7,11,.53,True,False),grain=.014,fleece=(1490,.108,.009,-1))
        upper=[a+up*.143,b+vec(-.175,0,.175),c+vec(-.177,0,.119),e+vec(-.142,0,.08),
                 j+vec(-.093,0,.072),head-axis[:,0]*.066+axis[:,2]*.076]
        g.line(upper,[.035,.106,.141,.106,.097,.046],IVORY,n=16,k=4,grain=.043)
        # Long independent locks respond to the upward impulse with a lag.
        flow=spline(len(upper),22)@V(upper)
        count=124 if g.d else 18
        for i in range(count):
            r=i/count
            q=flow[int(r*(len(flow)-1))]
            phase=6.4*t+2.31*i
            w=.017+.012*cos(i*1.6) if g.d else .043+.015*cos(i*1.6)
            s=sin(2.387*i)
            q=q+vec(.046,.097*s,-.02)
            hint=.078*cos(t*3.8-.101*i)-.083*sin(i*2.67)
            length=.27+.21*(.5+.5*sin(i*1.69))+.117*r
            P=[q,q+vec(-.08,.026*s,.058+.016*cos(5*i)),q+vec(-.26*length-.04,.073*s,.062+hint*.47),
               q+vec(-length*.64,.136*s+.034*cos(phase),.039+hint*.67),
               q+vec(-length*.86,.177*s+.054*cos(phase-.45),-.021+hint),
               q+vec(-length,.17*s+.089*cos(phase-1.2),-.131+hint-.055*sin(phase-.79))]
            color=[ASH,IVORY,WHITE,IVORY,IVORY,WHITE]
            g.line(P,[w*.56,w,w*.69,.014,.006,.0003],color,n=7,k=2)
            if g.d:
                q2=V(P)+vec(.031,.048*sin(4.61*i),-.047)
                g.line(q2,[w*.39,w*.42,w*.36,.007,.003,.0003],color,n=4,k=2)
        for side in (-1,1):
            trail=[head-vec(.061,-side*.106,.06),j+yy*.145*side,e+yy*.177*side,
                   c+yy*.213*side,b+yy*.245*side]
            g.line(trail,[.001,.008,.013,.009,.0004],[WHITE,BRICK,BRICK,RED,WHITE],n=7,k=5)
    else:
        neck=[chest-.216*f+.08*up,chest-.062*f+.108*up,chest+.113*f+.136*up,
              head-.183*axis[:,0]-.02*axis[:,2],head-.061*axis[:,0]-.049*axis[:,2],head+.05*axis[:,0]]
        g.line(neck,[(.106,.132),(.259,.237),(.256,.236),(.216,.221),(.175,.201),(.123,.136)],RED,n=72 if g.d else 46,k=13 if g.d else 7,
               spot=(6,12,.91,False,False),grain=.008,fleece=(640,.067,.006,-1))
        for s in (-1,1):
            for i in range(22 if g.d else 3):
                r=i/(22 if g.d else 3)
                q=head+axis@vec(-.041-.061*r,.166*s,-.118+.212*r)
                g.line([q,q+vec(-.052,(.049+.014*sin(i*3.7))*s,-.022),q+vec(-.092,(.049+.021*sin(i*2.51))*s,-.073),q+vec(-.185,.037*s,-.103+.026*sin(i+8*t))],
                       [.01,.019,.009,.0004],([RUST,BONE,WHITE,RUST] if r<.42 else [RUST,BRICK,RUST,BRICK]),n=7,k=2)
def tail(g,t,p,d):
    base=p['hip']+vec(-.136,0,.11)
    if d:
        g.line([base,base+vec(-.131,0,.041),base+vec(-.234,.045,.081),base+vec(-.256,.064,.15),
                base+vec(-.266+.052*sin(t*7.),.121*sin(t*5.),.2)], [.056,.079,.075,.038,.001],IVORY,n=16,k=3,grain=.048)
        return
    r=p['leap'];ft=p['flight']
    for j in range(5):
        # Five chains diverge in a vertical fan. Phase lag along arc length
        # and variable azimuth make the separation read around the body.
        h=(j-2.)*.5
        roots=base+vec(-.024,.064*sin(j*2.58),.056*h)
        til=.38*h+.155+.058*sin(t*3.2)+.138*r
        rows=15
        pos=[roots];width=[.056]
        for i in range(1,rows):
            u=i/(rows-1)
            phase=t*5.6-7.4*u+1.34*h
            offset=t*3.15+.51*j-5.6*u
            theta=til+.381*sin(phase)+.34*sin(offset)*u+.343*max(0.,(u-.5)*2)*sin(phase-.31)
            lateral=(.49+.12*r)*sin(2.58*j-.75)*(.37+.63*u)+.28*sin(phase*.63+1.74*j)
            dg=vec(-cos(theta)*cos(lateral),cos(theta)*sin(lateral),sin(theta))
            pos.append(pos[-1]+(1.768+.148*cos(j*2.4))/14.*dg)
            width.append(.058+.013*sin(4*u)+.027*pulse(u,.91,.142) if i!=rows-1 else .005)
        g.line(pos,width,RUST,n=29 if g.d else 21,k=5 if g.d else 4,spot=(12,5,.98,False,True),grain=.019,fleece=(410,.032,.0045,1))
def _legpath(t,p,front,side,d):
    b=p['chest'] if front else p['hip']
    offset=side*(.162 if d else .177)
    if d:
        rest=vec(.721 if front else -.798,offset,0)
        rear=p['rear']
        phase=(p['gait']+.24*front+.5*(side>0))%1.-.5
        stride=1.06*1.48
        x=-phase*stride;z=0.
        if abs(phase)>.291:
            u=((phase-.291)%1)/.418
            x+=stride*(u*u*(3-2*u) if phase>0 else u*u*(3-2*u)-1.)
            z=.226*sin(pi*u)**1.42
        foot=rest+p['walk']*vec(x,0,z)
        if front:
            rearfoot=b+vec(.541+.183*sin(9*t+side*1.32),offset*1.55,-.768+.118*cos(10*t+side*1.04))
            foot=foot+(rearfoot-foot)*ease(0.,.88,rear)
        else:
            foot+=vec(-.075*rear,offset*.27*rear,0.)
        return foot
    leap=p['leap'];u=p['flight']
    shift=.084 if side==1 else -.083
    phase=(p['gait']+(.337 if front else .061)+shift+.5)%1.-.5
    stride=.68*4.25
    x=-phase*stride;z=0.
    if abs(phase)>.143:
        v=((phase-.143)%1)/.714
        # The foot lifts sharply, folds under the elbow and opens at touchdown.
        x+=stride*(v*v*(3.-2.*v)-(1. if phase<0 else 0.))
        z=(.418 if front else .373)*sin(pi*v)**1.58
        x+=(.091 if front else .105)*sin(tau*v)*sin(pi*v)
    foot=vec((.708 if front else -.628)+x,offset,z)
    if front:
        extend=.189*sin(u*2*pi+.48*side)+.051*side
        # Catch the landing with staggered paws. Close to impact, each toe
        # has already swung well underneath the shoulder.
        reach=vec(1.634+extend-.548*ease(.73,1.,u),offset*1.33,
                  .768+.157*side+.084*sin(t*4.)-.31*(1-u))
        reach[2]*=1.-ease(.627,1.-.04*(side<0),u)
        reach[2]+=1.55*p['arc']
        lock=ease(7.143,7.334,t)
        reach[0]=reach[0]*(1.-lock)+(1.178-4.25*(t-7.35)+.041*side)*lock
        w=ease(5.187,5.623,t)*(1.-ease(7.374,7.473,t))
    else:
        reach=vec(-1.863+.121*sin(u*4.+side*1.32)+1.375*ease(.63,.984,u),offset*1.34,
                  .521*ease(0.,.443,u)+.103*side*sin(pi*u)+.052*ease(.88,1.,u))
        reach[2]=reach[2]*(1.-.85*ease(.655,.962,u))+1.55*p['arc']
        reach[0]=(-.948+4.25*(5.45-t)-.118*side)*(1.-ease(5.454,5.797,t))+reach[0]*ease(5.454,5.797,t)
        w=ease(5.198,5.321,t)*(1.-ease(7.203,7.494,t))
    return foot+(reach-foot)*w
def legs(g,t,p,d):
    for front in (False,True):
        for side in (-1,1):
            foot=_legpath(t,p,front,side,d)
            top=p['chest' if front else 'hip']+vec(-.016 if front else -.042,.165*side,.05)
            if d:
                toe=foot+vec(-.041,0,.085)
                hock=toe+vec(-.055,.009*side,.139)
                reach=U(top-hock)
                flex=sqrt(max(.000001,.664**2-np.dot(top-hock,top-hock)*.25))
                joint=(top+hock)*.5+vec(-reach[2],0,reach[0])*(.56 if front else 1.)*flex
                calf=.59*joint+.41*hock
                if not front:calf+=vec(-.162,0,.029)
                elbow=.53*top+.47*joint
                elbow[0]+=-.106 if front else .068
                if front:
                    weight=p['rear']
                    elbow=elbow*(1-weight)+(top+vec(.207,.028*side,-.219))*weight
                    knee=top+vec(.715+.112*sin(9*t+side*1.32),.148*side,-.219+.105*cos(10*t+side*1.32))
                    joint=joint*(1.-weight)+knee*weight
                    calf=calf*(1-weight)+(.632*knee+.368*hock)*weight
                    hock[0]+=.119*weight
                pts=[top+vec(-.044,-.119*side,.104),top,elbow,joint,calf,hock,toe]
                rad=[(.004,.004),(.122,.186),(.121,.154),(.066,.066),(.046,.05),(.037,.047),(.026,.036)]
                if not front:rad[1]=(.145,.202);rad[2]=(.132,.21);rad[4]=(.057,.066)
                g.line(pts,rad,[ASH,IVORY,IVORY,IVORY,WHITE,ASH,UMBER],n=23,k=5,grain=.009,fleece=(230,.039,.005,1))
                for sign in (-1,1):
                    q=foot+vec(-.005,.022*sign,.012)
                    g.line([q+vec(-.033,0,.109),q+vec(-.021,0,.069),q+vec(.01,0,.029),q+vec(.026,0,.003)],
                           [(.018,.028),(.025,.053),(.025,.079),(.026,.079)], [ASH,UMBER,BLACK,UMBER],n=12,k=2,mat=3)
            else:
                h0=foot[2]-1.55*p['arc']
                lift=ease(.041,.502,h0)
                paw=foot+vec(-.066,0,.093)
                aim=vec(-.044 if front else -.134,0,.147 if front else .28)
                air=p['leap']*ease(.074,.591,h0)
                if front:
                    aim+=air*vec(-.147,0,-.076)
                else:
                    aim+=air*vec(.412,0,-.189)
                wrist=paw+aim
                if not front:
                    wrist[0]-=.068*lift*(1.-air)
                else:wrist[0]+=.061*lift*(1.-p['leap'])
                diff=top-wrist
                flex=sqrt(max(.004,.497**2-.25*np.dot(diff,diff)))
                forward=U(vec(diff[2],0,-diff[0]))
                joint=.48*top+.52*wrist+forward*flex*(1. if not front else -.772)
                muscle=.47*top+.53*joint+vec(.059 if front else .081,.023*side,.001)
                tendon=.48*joint+.52*wrist
                if not front:tendon[0]-=.068*(1.-air)
                points=[top+vec(-.034,-.116*side,.103),top,muscle,joint,tendon,wrist,paw,foot+vec(0,0,.067)]
                radii=[(.004,.004),(.145,.201),(.124,.177),(.096,.101),(.071,.086),(.057,.058),(.07,.062),(.023,.031)]
                if not front:
                    radii[1]=(.148,.232);radii[2]=(.133,.211);radii[4]=(.082,.085)
                g.line(points,radii,RED,n=46 if g.d else 28,k=10 if g.d else 6,spot=(8,7,.97,False,False),grain=.005,fleece=(258,.041,.006,1))
                R=xz(-.51*lift+.32*air if front else -.838*lift-1.39*air)
                g.bead(foot+vec(-.022,0,.064),(.119,.091,.065),four((163,93,65)),R=R,n=14)
                for j in range(4):
                    s=(j-1.5)*.042
                    q=foot+vec(-.022,0,.064)+R@vec(.093-.018*abs(j-1.5),s,-.017)
                    g.bead(q,(.068,.033,.046),four((195,142,94)),R=R,n=10)
                    g.line([q+R@v for v in (vec(.021,0,.019),vec(.058,0,.016),vec(.083,0,-.006))],
                          [.01,.013,.0003],[UMBER,BONE,WHITE],n=6,k=2)

def _eye(g,t,d,p,side):
    E=g.o.copy();T=g.rot.copy()
    cap=vec(.12,.143*side,.02) if d else vec(.159,.137*side,.039)
    U0=xz(.084,(.654 if not d else .893)*side,.296*side)
    g.o=E+T@cap;g.rot=T@U0
    blink=max(pulse(t,k,.054) for k in (9.814,11.103,13.538,5.142,7.52)) if d else max(pulse(t,k,.046) for k in (4.9,7.397))
    h=1.-.969*blink
    # Convex, almond-shaped cornea and lid rims. Z is local up.
    r=.05 if d else .057
    m=32 if g.d else 16
    cy,sz=ring(m)
    dmin=.023 if d else .028
    radii=np.array([1.34,1.2,1.068,1.01,.936,.842,.658,.44,.261,.119,.006])[:,None,None]
    a=cy*r*radii
    b=sz*dmin*radii*(1.-.367*cy*cy)*h
    gap=np.array([-.022,-.002,.012,.016,.019,.021,.023,.025,.026,.027,.028])
    x=np.broadcast_to(gap[:,None,None],a.shape)-a*a*3.88
    col=np.array([ASH if d else BRICK,BLACK,BLACK,UMBER,BLACK,UMBER,GOLD,GOLD,WHITE,BLACK,BLACK])
    panel=np.concatenate((x,a,b),2)
    g.push(panel,col[:,None,:],5)
    g.bead((.026,.0,.0),(.003,.009 if not d else .017,.011*h if d else .019*h),BLACK,5,n=12)
    g.bead((.03,-.012*side,.008*h),(.003,.005,.005*h),WHITE,4,n=8)
    g.bead((.024,.024*side,-.009*h),(.004,.006,.004*h),GOLD,4,n=7)
    g.line([(.024,-.024*side,.002*h),(.027,-.019*side,-.009*h),(.028,-.009*side,-.014*h),(.029,.008*side,-.015*h),(.026,.019*side,-.009*h),(.026,.025*side,.003*h)],
           [.0015,.003,.004,.005,.003,.001],GOLD,mat=4,n=6,k=2,guide=(1,0,0))
    crease=[(.006,-.053*side,.004),(.018,-.019*side,.02*h),(.019,.019*side,.024*h),
            (.006,.056*side,.001),(-.041,.102*side,.018)]
    g.line(crease,[.001,.006,.008,.009,.0005],BLACK,n=8,k=3,guide=(1,0,0))
    fold=[(-.005,-.063*side,.029),(.004,-.043*side,.034),(.007,.006*side,.047),
          (-.014,.046*side,.044),(-.054,.101*side,.063)]
    g.line(fold,[.004,.017,.016,.01,.001],[RUST if not d else ASH,RED if not d else IVORY,
        BONE if not d else WHITE,IVORY if d else RED,WHITE if d else BRICK],n=10,k=3,guide=(1,0,0))
    g.o=E;g.rot=T
def _ear(g,t,p,d,s):
    tip=.337 if d else .19
    turn=.043*cos(5.8*t+s)+.094*pulse(t,10.133+.21*s,.111)+.066*pulse(t,6.76-.07*s,.151)
    height=.12 if d else .109
    start=vec(-.071,.12*s,height)
    n=20 if g.d else 10
    h=19 if g.d else 10
    frac=interval(h)[:,None]
    y=np.cos(np.arange(n)*tau/n)[None,:]
    x=-np.sin(np.arange(n)*tau/n)[None,:]
    if d:
        direction=U(vec(-.41+turn,.685*s,.512+turn))
    else:direction=U(vec(-.26+turn,.475*s,1.-p['leap']*.68))
    across=U(np.cross(direction,vec(1.,0,.02)))
    normal=np.cross(across,direction)
    contour=(.016+.059*np.sin(frac*pi)**.79)*(1.-.33*frac) if d else .032+.063*np.sin(frac*pi)**.61
    contour*=1.-sp(.907,1.,frac)
    depth=contour*(x*.24+.67*y*y)
    grid=start+(direction*tip)*(frac[...,None])+across*(contour*y)[...,None]+normal*depth[...,None]
    if d:c=tint(ASH,WHITE,sp(.07,.82,frac))
    else:c=tint(BRICK,BLACK,sp(.133,.804,frac))
    c=tint(c,PINK,sp(-.1,.42,x)*sp(.92,.51,abs(y)))
    c=tint(c,WHITE,sp(.948,.999,abs(y))*.72)
    g.push(grid,c,1)
def _horns(g,t,p,d):
    deep=four((64,39,32));pale=four((233,187,136));amber=four((177,112,65));tip=four((255,222,138))
    if not d:
        g.line([(.053,0,.152),(.074,0,.211),(.109,0,.295),(.187,0,.389),(.233,0,.461),(.257,0,.551),
                (.256,0,.602)], [.059,.076,.059,.045,.028,.011,.0002],[RUST,deep,UMBER,deep,amber,pale,tip],n=27,k=6,mat=3,grain=.053)
        if g.d:
            u=[.0,.08,.174,.281,.394,.538,.612,.701,.774]
            path=spline(7,13)@V([(.053,0,.152),(.074,0,.211),(.109,0,.295),(.187,0,.389),(.233,0,.461),(.257,0,.551),(.256,0,.602)])
            for j,a in enumerate(u):
                k=round(13+(len(path)-18)*a)
                q=path[k]; v=U(path[k+1]-path[k-1])
                w=.077-.082*a
                g.line([q-v*.006,q-v*.003,q+v*.002,q+v*.004],[w*.961,w*1.066,w*1.056,w*.962],amber if j%3 else pale,n=23,k=1,mat=3)
        return
    # Paired racks, a second smaller pair swept forward above the ears, and
    # recurved tines springing off the same growth lines. No flat branch planes.
    for s in (-1,1):
        def tr(x,y,z):return vec(x,y*s,z)
        for slot in (0,1):
            if slot==0:
                coords=[tr(-.064,.064,.093),tr(-.104,.104,.234),tr(-.173,.187,.387),tr(-.219,.33,.512),
                    tr(-.318,.557,.583),tr(-.546,.799,.65),tr(-.814,.974,.737),
                    tr(-.954,1.144,.89),tr(-1.012,1.225,.957)]
                rad=np.array([.047,.078,.067,.063,.054,.044,.032,.016,.001])
            else:
                coords=[tr(.016,.049,.131),tr(.042,.081,.249),tr(.072,.167,.369),tr(.107,.303,.429),
                        tr(.034,.484,.454),tr(-.052,.721,.451),tr(-.173,.912,.42),
                        tr(-.189,1.103,.501),tr(-.149,1.197,.545)]
                rad=np.array([.036,.056,.049,.044,.038,.031,.023,.013,.001])
            g.line(coords,rad,[ASH,deep,deep,UMBER,UMBER,deep,UMBER,amber,tip],n=16,k=4,mat=3,guide=(1,0,0),grain=.077)
            for i,dx,dz,dy in ((2,.109,.33,.09),(3,.15,.366,.208),(4,-.25,.38,-.056),(5,.034,.279,.193),(6,-.171,.29,.131),(7,.12,.226,.093)):
                a=coords[i];b=coords[i+1]
                if slot==1:
                    dx-=.009
                    dz=-.73*dz if i in (4,6) else .57*dz
                angle=.033*sin(i*19.6)
                delta=tr(dx,dy,dz)
                vecs=[a,a+.27*delta+.056*(b-a),a+.55*delta+tr(-.043,.021,angle),
                      a+.796*delta+tr(.016,-.024,-angle*.33),a+delta]
                thick=rad[i]*.74
                g.line(vecs,[thick,thick*.81,thick*.492,thick*.268,.0003],
                       [deep,UMBER,UMBER,amber,tip],n=9,k=3,guide=(0,1,0),mat=3,grain=.066)
                count=(2 if i<6 else 1) if g.d else 1
                for k in range(count):
                    base=vecs[k+1]
                    aim=delta*.517+tr(.022,.12*(-1)**(k+1),-.035)
                    end=base+aim
                    g.line([base,base+.4*aim+tr(-.023,.001,.011),end], [thick*.438,thick*.352,.0004],[UMBER,amber,tip],
                           n=6,k=2,mat=3)
            # Irregular ivory streaks along antler ridges.
            if g.d:
                for k in range(4):
                    n=U(tr(cos(k*1.7),-.121,sin(k*1.7)))
                    g.line([q+n*r*.996 for q,r in zip(coords,rad)],.072*rad,
                           [ASH,deep,amber,amber,pale,amber,amber,pale,tip],n=5,k=3,guide=(1,0,0),mat=3)
def head(g,t,p,d):
    g.o=p['head'];g.rot=p['axis']
    if d:
        profile=[(-.221,.017,.004,.006),(-.173,.035,.109,.124),(-.11,.022,.144,.182),
                 (-.03,.015,.175,.194),(.059,.012,.178,.181),(.12,.003,.154,.151),
                 (.181,-.011,.114,.12),(.251,-.053,.089,.092),(.33,-.094,.072,.066),
                 (.402,-.13,.072,.061),(.45,-.147,.058,.056),(.47,-.154,.012,.032)]
    else:
        profile=[(-.234,.009,.003,.004),(-.173,.019,.143,.157),(-.105,.024,.187,.195),
                 (-.031,.011,.219,.218),(.034,.005,.219,.212),(.084,.009,.202,.19),
                 (.161,.001,.149,.154),(.215,-.018,.121,.117),(.261,-.052,.118,.079),
                 (.34,-.069,.09,.051),(.354,-.069,.004,.002)]
    g.line([(x,0,z) for x,z,_,_ in profile],[(a,b) for _,_,a,b in profile],
           WHITE,n=96 if g.d else 64,k=10 if g.d else 7,spot=(7,14,.43 if d else .71,d,False),grain=.005,fleece=(1032,.048 if d else .033,.0048,-1))
    # Floating mandible linked to the jaw pivot. The black oral cavity and
    # tongue are projected between lower and upper teeth, never on the skin.
    D=g.o.copy();T=g.rot.copy()
    if d:
        g.line([(0,0,-.087),(.113,0,-.099),(.224,0,-.114),(.313,0,-.162),(.398,0,-.193),(.462,0,-.18)],
               [(.062,.029),(.13,.081),(.093,.061),(.066,.042),(.058,.03),(.018,.01)],
               [ASH,IVORY,IVORY,WHITE,WHITE,ASH],n=24,k=3)
        g.bead((.449,0,-.154),(.041,.067,.04),four((56,50,54)),5,n=18)
    else:
        pivot=vec(.083,0,-.099)
        g.o=D+T@pivot; g.rot=T@xz(-p['jaw'])
        g.line([(-.122,0,.023),(.011,0,-.013),(.073,0,-.052),(.136,0,-.066),(.2,0,-.058),(.247,0,-.046)],
               [(.062,.031),(.14,.081),(.119,.061),(.099,.05),(.086,.04),(.051,.022)],
               [RUST,WHITE,WHITE,BONE,WHITE,WHITE],n=26,k=4)
        g.line([(.018,0,.018),(.11,0,-.017),(.171,0,-.024),(.23,0,-.026),(.252,0,-.034)],
               [(.085,.041),(.103,.021),(.093,.016),(.078,.012),(.046,.006)],BLACK,n=19,k=3)
        g.bead((.169,0,-.014),(.085,.057,.017),four((144,53,50)),n=20)
        for s in (-1,1):
            g.line([(.219,.064*s,-.031),(.224,.063*s,-.006),(.225,.061*s,.017)],
                   [.008,.009,.0005],BONE,n=10)
        g.o=D;g.rot=T
        g.bead((.165,0,-.113-p['jaw']*.037),(.087,.087,.041+.083*p['jaw']),BLACK,n=16)
        g.line([(.207,0,-.107),(.253,0,-.122),(.31,0,-.129),(.331,0,-.124)],
               [(.107,.012),(.101,.015),(.071,.013),(.027,.007)],UMBER,n=17,k=2)
        g.bead((.338,0,-.05),(.035,.072,.037),UMBER,n=17,mat=5)
    for s in (-1,1):
        _eye(g,t,d,p,s);_ear(g,t,p,d,s)
        if d:
            g.line([(.19,.085*s,.071),(.207,.093*s,.036),(.258,.078*s,-.038),(.354,.068*s,-.109)],
                   [.002,.006,.004,.0004],BRICK,n=7,k=4,guide=(0,1,0))
            g.line([(.201,.035*s,.087),(.133,.017*s,.157),(.088,.039*s,.186),(.055,.017*s,.193),(-.01,.041*s,.201)],
                   [.001,.012,.007,.009,.0004],BRICK,n=7,k=3)
            g.line([(.288,.07*s,-.139),(.337,.069*s,-.159),(.397,.064*s,-.178),(.46,.031*s,-.188)],
                   [.001,.004,.003,.0003],UMBER,n=6,k=4)
            g.bead((.471,.041*s,-.148),(.015,.017,.01),BLACK,5,n=11)
            for i in range(26 if g.d else 5):
                alpha=.028*sin(5.61*i)
                x=.235+.055*cos(i*1.37)
                a=vec(x,(.053+.016*sin(i*1.06))*s,-.119+.011*sin(i*4.39))
                r=sin(i*3.61+t*4.+s)
                P=[a,a+vec(-.031,.026*s,-.048),a+vec(-.084,.045*s,-.095+alpha),
                   a+vec(-.176,.076*s,-.126+alpha),a+vec(-.291-.053*r,.084*s+.043*r,-.233+alpha+.046*r)]
                g.line(P,[.008,.011,.008,.003,.0004],[ASH,IVORY,WHITE,IVORY,WHITE],n=6,k=3)
        else:
            g.bead((.262,.069*s,-.082),(.081,.072,.055),four((207,163,114)),1,n=21)
            g.bead((.358,.042*s,-.048),(.014,.015,.011),BLACK,5,n=10)
            g.line([(.21,.099*s,.058),(.227,.106*s,.003),(.259,.104*s,-.026),(.323,.068*s,-.052)],
                   [.003,.015,.009,.002],BLACK,n=7,k=3)
            g.line([(.182,.113*s,.063),(.167,.118*s,.086),(.125,.131*s,.116),(.066,.144*s,.145)],
                   [.003,.011,.012,.002],[WHITE,BONE,RED,RED],n=8,k=3)
            g.line([(.291,.076*s,-.125),(.29,.071*s,-.162),(.279,.068*s,-.198)],
                   [.012,.013,.0004],[WHITE,BONE,WHITE],n=11,k=3)
            for i in range(10 if g.d else 4):
                r=sin(i*1.63)
                x=.259+.035*cos(i*4.1)
                a=vec(x,(.136-.015*r*r)*s,-.085+.028*r)
                g.bead(a,(.006,.005,.006),BLACK,n=7)
                g.line([a,a+vec(.024,s*.048,.011*r),a+vec(-.021,s*.14,.063*r),
                        a+vec(-.119+.045*cos(i*1.9),s*.25,.091*r+.023*sin(t*9.+i*.77))],
                       [.0018,.0015,.0009,.0003],four((182,166,146)),n=4,k=3,guide=(0,0,1))
    _horns(g,t,p,d)
    g.o=np.zeros(3);g.rot=np.eye(3)
def _build(t,d,detail=True):
    p=_pose(t,d);g=Mesh(detail)
    torso(g,t,p,d);tail(g,t,p,d);legs(g,t,p,d);head(g,t,p,d)
    return g.done()
def cat(t,detail=True):return _build(t,False,detail)
def stag(t,detail=True):return _build(t,True,detail)

