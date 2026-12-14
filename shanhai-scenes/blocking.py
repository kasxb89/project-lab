"""Camera, lens, sight lines and world space root motion shared with Blender."""
import numpy as np
from math import pi,sin,cos,exp,radians
import fox3d,wings3d,hooves3d,gorge
TAKES=[0,30,102,210,358,405,480,600,705,755,786,840,947,1020,1066,1200,1266,1320,1440]
def model(t):
    if t<4.25:return 'fox'
    if t<8.75:return 'cat'
    if t<358/24:return 'stag'
    if t<25:return 'fox'
    if t<947/24:return 'bird'
    if t<42.5:return 'fish'
    return 'fox'
def scene(t):
    if t<4.25:return 'lake'
    if t<8.75:return 'cat'
    if t<358/24:return 'stag'
    if t<25:return 'lake'
    if t<705/24:return 'flight'
    if t<947/24:return 'bird'
    if t<42.5:return 'fish'
    if t<50:return 'paw'
    if t<52.75:return 'gate'
    if t<55:return 'sleep'
    return 'sleep'
def actor(t,detail=True):
    return {'fox':fox3d.mesh,'cat':hooves3d.cat,'stag':hooves3d.stag,'bird':wings3d.bird,'fish':wings3d.fish}[model(t)](t,detail=detail)
def V(*args):return np.asarray(args,'f')
def ease(u):
    u=max(0.,min(1.,u));return u*u*(3.-2*u)
def mix(a,b,u):return a+(b-a)*u
def unit(a):return a/(np.linalg.norm(a)+1e-10)
def root(t):
    name=model(t);rot=np.eye(3)
    if name=='fox':
        a=fox3d.anchors(t);xyz=V(a['dx'],0,-.016 if scene(t) in ('paw','lake') else 0.)
    elif name in ('cat','stag'):
        a=hooves3d.info(t);xyz=V(a['x'],0,0)
    else:
        a=wings3d.points(t)
        if t<705/24:
            u=(t-25)/4.375
            xyz=V(21*(u-1),.65*sin(pi*u),1.68+4.4*(1.-u)+.891*sin(pi*u))
        elif t<947/24:xyz=V(0,0,0)
        else:
            u=(t-947/24)/(73/24)
            beta=.845-1.409*ease(u)
            rot=np.array([[cos(beta),0,sin(beta)],[0,1,0],[-sin(beta),0,cos(beta)]])
            xyz=V(-2.98+7.9*u,0,-1.26+3.27*(1.-((u-.588)/.52)**2))
    return a,xyz,rot
def pose(t,detail=True):
    v,f,c=actor(t,detail);a,xyz,rot=root(t)
    if model(t)=='fish':v=v@rot
    return np.asarray(v+xyz,'f'),f,c
def lens(t):
    i=max(k for k in range(len(TAKES)-1) if t*24>=TAKES[k]-.0001)
    t0,t1=TAKES[i]/24,TAKES[i+1]/24
    u=(t-t0)/(t1-t0);s=ease(u);f=.46*u+.54*s
    name=scene(t)
    a,o,R=root(t)
    def at(key):return a[key]@R+o
    def orbit(point,yaw,dist,alt,roll=0,lens=.545):
        q=radians(yaw)
        return point+V(dist*cos(q),-dist*sin(q),alt),point,roll,lens
    if i==0:
        target=at('eye')
        d=.249+.122*u-.194*s
        return target+(.85*a['forward']+.56*a['right']+V(0,0,.08-.09*f))*d,target,.115*(1-f),.472
    if i==1:
        k=1.-(1-u)**2.1
        target=mix(at('head'),o+V(.58,0,1.394),.821*k)
        return orbit(target,39.-45.*f,1.65+3.34*k,.35-.802*k,-.031+.059*f)
    if i==2:
        goal=.63*at('chest')+.37*at('hip')+V(.08,0,-.061)
        return orbit(goal,119.-100.*f,5.13+1.73*sin(pi*f)-1.41*f,.434+.41*cos(u*6.1)-.891*sin(pi*u),-.057+.138*sin(u*pi*2),.595)
    if i==3:
        goal=mix(o+V(.42,0,1.47),at('head')+V(0,0,.148),.86*ease((u-.58)/.43))
        goal[2]+=1.086*exp(-((t-11.985)/.837)**2)
        return orbit(goal,102.-85.*f,5.61+.77*sin(4.8*u)-2.24*ease((u-.647)/.36),-.19-.836*sin(pi*u)+.45*f,.036*sin(5*u))
    if i==4:
        ship=gorge.ship(t)[0];look=ship+V(-.12,.013,.139+.097*s)
        return orbit(look,87.-48.*f,.69+.909*f,.042+.031*sin(u*3.2),-.045*(1-f),.633)
    if i==5:
        ff=1.-(1-u)**2.38
        goal=mix(V(-.372,-2.17,1.69),V(-.462,-1.38,2.29),ff)
        return orbit(goal,69.-38.*f,2.824+1.54*f,.41+.47*f-goal[2],.099*sin(f*pi),.594)
    if i==6:
        goal=mix(o+V(.34,-.25,1.695),at('head')+V(0,0,-.014),.79*ease((u-.37)/.63))
        return orbit(goal,37.-63.*f,6.19-4.351*ease((u-.238)/.763),-1.092+.966*f,.04*sin(u*6),.607)
    if i==7:
        goal=at('body')+V(.22,0,-.16)
        return orbit(goal,144.-110.*f,4.432+2.39*sin(pi*u),2.89-3.49*f,-.245*sin(5.5*f),.637)
    if i==8:
        return orbit(V(0,0,1.524),53.-49.*f,5.86-1.62*f,-.22-.453*f,.041*(1-f),.528)
    if i==9:
        return orbit(at('body')+V(0,-.188,.114),104.-38.*f,1.5-.55*f,.475-.21*f,-.13+.14*f,.5)
    if i==10:
        target=.62*at('head')+.38*at('beak')-V(0,0,.101)
        return orbit(target,65.+38.*f,2.58-.42*f,-.368+.214*f,.041*sin(u*5.6),.576)
    if i==11:
        slide=ease((t-36.34)/2.62)
        focus=mix(at('eye'),at('beak'),slide)
        focus+=V(0,0,-.082-.282*ease((t-38.73)/.72))
        return orbit(focus,113.-58.*f,1.027-.207*sin(pi*u)+.459*s,.04+.198*sin(4.*u),-.117+.241*f,.533)
    if i==12:
        goal=V(o[0]+.43-.6*f,0,.631+1.527*sin(pi*u))
        return orbit(goal,42.+81.*f,4.65+1.38*sin(pi*u)-1.7*f,.162+1.13*f-goal[2],.07*sin(6.*u),.616)
    if i==13:
        pos=gorge.ship(t)[0]
        look=mix(pos+V(0,0,.142),at('paw')+V(.04,0,.23),.752*s)
        return orbit(look,44.+41.*f,.731+1.046*f,.087+.049*u-look[2],.041*cos(4*u),.615)
    if i==14:
        # Transfer visual emphasis from the advancing paw to the wake and boat.
        hit=at('paw')
        goal=mix(hit,V(1.395,-.447,.097),ease((t-45.26)/1.07))
        goal=mix(goal,V(1.998,-.43,.33),ease((t-46.55)/3.46))
        goal+=V(0,0,.034)
        d=.756+.439*ease((t-45.2)/1.16)+1.56*ease((t-46.56)/3.451)
        recoil=.043*exp(-6.*max(.0,t-45.3))*sin(37.*max(.0,t-45.3))
        return orbit(goal,34.+47.*f,d,.155+.313*f+.186*max(.0,t-48.)+recoil-goal[2],-.042*sin(u*6.),.537)
    if i==15:
        look=mix(V(1.914,-.507,.418),at('eye')+V(0,0,-.188),.87*f)
        return V(3.702-.803*f,-.526+.063*f,.099+.879*f),look,-.017,.577
    if i==16:
        goal=at('eye')+V(0,0,-.058*(1.-f))
        direction=unit(.84*a['forward']+.54*a['right'])
        return goal+direction*(1.323-1.131*f)+V(0,0,-.245*(1.-f)),goal,-.072*f,.532
    goal=mix(at('head'),o+V(.0,-.17,.53),f)
    return orbit(goal,54.-64.*f,2.43+1.873*f,.415+2.316*s,.094*(1-f),.592)

def light(t):
    return unit(V(-.406,.734,.607) if 25<t<39.46 else V(.117,.797,.637))

