"""Lacquer doors, star tunnel, refracted snow and the flame of the lantern."""
from paper import *
from math import exp

def make(cam,start,stop):
    c=group('穿景 • '+cam.name)
    rng=random.Random(410)
    def ink(code,p):
        return lightink('流光 • '+code,code,p)
    gold=ink('FFB32E',3.25);hot=ink('FFF4CD',7.8);ruby=ink('FC301A',1.25)
    shadow=ink('60071F',.58);silk=ink('BD111D',.94);amber=ink('FE7108',2.2)
    blue=ink('2584FE',1.34);aqua=ink('4DE6FF',2.11);navy=ink('14318C',.68)
    snow=ink('C6ECFF',4.28);light=ink('FFFDF4',16.3)
    def mount(g,name,t0,t1,dist=1.28):
        ob=obj(name,g.mesh(name),c,cam,(0,0,-dist));ob.visible_shadow=False
        for field in ['hide_render','hide_viewport']:
            for t,v in [(0,True),(max(t0,start),False),(min(t1,stop),True)]:key(ob,field,v,t)
        return ob
    def affine(ob,pairs):
        for t,v,a in pairs:
            key(ob,'scale',(v,v,1),t)
            key(ob,'rotation_euler',(0,0,a),t)
    # A moving fan of individually tapered, fluted brush strokes, following the dragon.
    if start<1:
        for k in range(3):
            g=Cuts()
            for i in range(36):
                phase=rng.uniform(-.55,.76)
                length=rng.uniform(.22,1.84)
                r=rng.uniform(.29,.79)
                w=rng.uniform(.001,.006) if i else .022
                col=rng.choice([hot,amber,ruby,gold]) if i else gold
                def xy(q,z):
                    a=phase+q*length+k*2.094
                    return polar(r+.17*q+.05*sin(a*4)+z*w*sin(q*pi),a,-.18*q)
                for j in range(24):
                    a=j/24;b=(j+1)/24
                    g.face([xy(a,-1),xy(b,-1),xy(b,1),xy(a,1)],col)
                x,y,z=xy(1,0)
                g.circle(x,y,w*1.9,z,hot,6)
            o=mount(g,'龙火 • Silk trails',2.79,3.88,1.43)
            affine(o,[(2.79,4.7,-2.1),(3.08,1.24,-.72),(3.26,.875,.88),(3.47,1.46,2.48),(3.84,5.16,4.7)])
        for k in range(2):
            g=Cuts()
            for i in range(54):
                x=rng.uniform(-.14,.14);y=rng.uniform(-.12,.12)
                r=rng.uniform(.001,.006);a=rng.uniform(-.25,.25)
                g.circle(x,y,r,.0,hot if i%3 else gold,6)
                if i%8==0:
                    for ang in [a,a+pi/2]:g.circle(x,y,r*4,.003,gold,4,r*.42,ang)
            o=mount(g,'灯火飞升 • Comet',5.21+k*.075,5.96+k*.075,.98)
            for t,x,y,s in [(5.18,-.262,-.014,.001),(5.41,-.247,.028,.32),(5.53,-.2,.11,.59),(5.68,-.08,.136,.59),(5.87,.001,.166,.385),(5.962,0,.16,.001)]:
                key(o,'location',(x,y-.023*k,-.98),t+.075*k)
                key(o,'scale',(s,s,s),t+.075*k)
        # A short flaring reflection, leaving the face clear.
        for t,x,y in [(3.25,-.298,-.04),(5.5,-.239,.026)]:
            g=Cuts()
            for i in range(23):
                q=i*tau/23
                g.face([polar(.006,q,0),polar(.04,q-.048,0),polar(rng.uniform(.045,.15),q,0),polar(.04,q+.048,0)],gold)
            for i in range(5):g.circle(0,0,.27/(i+1),.001,hot,4,.003+i*.001)
            g.circle(0,0,.018,.002,light,48)
            o=mount(g,'闪耀 • Reflection',t-.12,t+.28,1.46)
            o.location=(x*1.46,y*1.46,-1.46)
            affine(o,[(t-.12,.001,-.05),(t,1.09,0),(t+.18,.14,.053),(t+.27,.001,.064)])
    # The folding brocade door. At its summit both sides fill the image for a single match cut.
    if start<=14<=stop:
        for k in [-1,1]:
            g=Cuts()
            def rect(x1,y1,x2,y2,z,col):
                g.ink([(x1*k,y1),(x2*k,y1),(x2*k,y2),(x1*k,y2)],z,col)
            rect(-.003,-.85,1.65,.85,0,shadow)
            for i in range(14):
                x=.018+i*.095
                rect(x,-.85,x+.081,.85,.004,silk if i%2 else shadow)
                rect(x,-.85,x+.006,.85,.009,gold)
                rect(x+.018,-.85,x+.027,.85,.008,ruby)
                for j in range(-5,6):
                    y=j*.16+.085*(i%2)
                    for d in [-1,1]:
                        g.line((k*x,y),(k*(x+.095),y+.08*d),.004,.011,amber)
                    g.circle(k*x,y,.013,.012,hot,6)
            for r,w,col in [(.336,.336,shadow),(.331,.01,gold),(.308,.026,amber),(.29,.29,silk),(.279,.009,gold),(.192,.008,hot),(.17,.17,shadow),(.16,.005,gold)]:
                for j in range(52):
                    a=pi*(j/52-.5)+(0 if k>0 else pi);b=a+pi/52
                    z=.019+.02*(.4-r)
                    g.face([polar(r,a,z),polar(r,b,z),polar(r-w,b,z),polar(r-w,a,z)],col)
            for j in range(-7,8):
                a=pi*j/15+(0 if k>0 else pi)
                g.ink([polar(.194,a),polar(.229,a+.084),polar(.274,a),polar(.229,a-.084)],.03,gold)
                g.circle(*polar(.232,a),.012,.033,hot,8)
            rect(-.003,-.85,.008,.85,.032,hot)
            o=mount(g,'朱门 • Embroidered doors',13.63,14.4,1.26)
            for t,v,z,theta in [(13.63,1.76,-1.6,-.42),(13.84,.58,-1.39,-.15),(13.981,.0,-1.27,0),(14,.0,-1.24,0),(14.146,.37,-.97,.66),(14.34,1.64,-.75,1.21)]:
                key(o,'location',(k*v,0,z),t);key(o,'rotation_euler',(0,-k*theta,0),t)
    for ti in [14,17.75,21.25]:
        if not start<=ti<=stop:continue
        winter=ti>20
        palette=[blue,aqua,snow,hot,navy] if winter else [amber,gold,hot,light,ruby]
        if ti>15:
            # Long moving ribbons in perspective followed by a silver prism wipe.
            for layer in range(3):
                g=Cuts()
                n=26+9*layer
                for k in range(n):
                    a=tau*k/n
                    w=(pi/n)*(.92 if winter else .45)
                    r=rng.uniform(.067,.17)
                    q=rng.uniform(.42,1.13)
                    skew=(.43 if winter else .11)*(-1 if layer%2 else 1)
                    for i in range(6):
                        def edge(l,sg):
                            u=l/6
                            return polar(r+(q-r)*u,a+skew*u+w*sg*sin(u*pi),-.22*(1-u))
                        for s,col in [(-1,palette[(k+2)%5]),(1,palette[(k+1)%5])]:
                            g.face([edge(i,0),edge(i+1,0),edge(i+1,s),edge(i,s)],col)
                o=mount(g,'水晶棱镜' if winter else '金辉 • Through the gate',ti-.44,ti+.54,1.47-layer*.135)
                d=layer*.026
                affine(o,[(ti-.44,21.,-.93),(ti-.12-d,3.65,-.25),(ti-.022,1.03,.05),(ti+.04,1.43,.22),(ti+.25+d,7.8,.88),(ti+.53,24.,1.35)])
        for layer in range(2):
            g=Cuts()
            for k in range(172):
                a=tau*rng.random();l=rng.uniform(.26,1.05)
                w=rng.uniform(.0005,.003)
                z=rng.uniform(-.25,.08)
                g.face([polar(l*rng.uniform(.38,.83),a,z-.25),polar(l,a-w,z),polar(l+.03,a,z),polar(l,a+w,z)],rng.choice(palette[1:4]))
                g.circle(*polar(l,a),w*2,z,hot,5)
            o=mount(g,'星隧 • Light trails',ti-.448,ti+.586,.975+.1*layer)
            affine(o,[(ti-.43,9.3,-.45),(ti-.17,.86,-.1),(ti-.011,.006,0),(ti+.165+layer*.082,1.01,.08),(ti+.56,9.,.29)])
        g=Cuts()
        for k in range(48):
            a=tau*k/48
            r=.5 if not k%12 else rng.uniform(.138,.298)
            g.face([polar(.02,a,0),polar(.097,a-.041,0),polar(r,a,0),polar(.097,a+.041,0)],palette[1+k%3])
        g.circle(0,0,.109 if ti>15 else .065,.01,light,80)
        for r in [.163,.177,.21,.212]:g.ring(r,.003,.016,snow if winter else hot,96)
        o=mount(g,'重拍 • Sunburst',ti-.15,ti+.26,.87)
        affine(o,[(ti-.15,.001,-.31),(ti-.044,.77,-.05),(ti,2.02 if ti>15 else 1.36,0),(ti+.06,.81,.1),(ti+.20,.001,.24)])
