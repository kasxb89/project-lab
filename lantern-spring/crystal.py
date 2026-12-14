"""Crystalline star, gilded filigree and the two waves of the transition."""
from paper import *

def build(cam):
    c=group('星爆 • Christmas crystal')
    rng=random.Random(568)
    def lamp(hexcode,power,pulse=False):
        m=lightink('冰箔 • '+hexcode,hexcode,power)
        if pulse:
            e=next(n for n in m.node_tree.nodes if n.type=='EMISSION')
            curve(e.inputs[1],'default_value',[(t,a*power) for t,a in [
                (7.66,.95),(8,4.8),(8.31,1.02),(8.65,.8),(9.2,1.3),(9.374,.3),(9.50,9),(9.62,2.68),(9.98,.9)]])
        return m
    flame=lamp('FFB332',2.35,True);ivory=lamp('FFF5BE',3.5,True)
    snow=lamp('DCF8FF',2.3,True);blue=lamp('19AEFF',1.42,True)
    sea=lamp('123E91',1.02,True);ice=lamp('7CFFF3',1.74,True)
    jet=lamp('081438',.78);gold=lamp('FFAE35',4.2)
    silver=lamp('ADF4FF',5.9);white=lamp('FFFCDD',9.5)
    def make(name,g,z,t1,t2):
        o=obj(name,g.mesh(name),c,cam,(0,0,-z));o.visible_shadow=False
        for prop in ('hide_render','hide_viewport'):
            curve(o,prop,[(0,True),(t1,False),(t2,True)])
        return o
    def grow(o,times):
        curve(o,'scale',[(t,(s,s,s)) for t,s in times])
    # Six separately cut spearheads, each with a blue reverse and a raised white crease.
    g=Cuts()
    for j in range(6):
        a=j*pi/3+pi/2
        def P(x,y=0,z=0):
            return (x*cos(a)-y*sin(a),x*sin(a)+y*cos(a),z)
        for k in [-1,1]:
            p=[(.036,0),(.091,.066),(.144,.046),(.175,.093),(.239,.104),(.198,.033),
               (.257,.037),(.292,.075),(.341,.078),(.301,.017),(.362,.022),(.424,0)]
            g.face([P(x,y*k,.001) for x,y in p],jet)
            g.face([P(.055,0,.005),P(.134,.052*k,.006),P(.417,0,.008)],sea if k<0 else blue)
            for x,y,u,v in [(.082,.073,.112,.049),(.16,.142,.155,.054),(.237,.111,.092,.038),(.305,.063,.057,.023)]:
                pts=[P(x,0,.012),P(x+.24*u,y*k*.66,.012),P(x+u,y*k,.012),P(x+.60*u,.25*k*y,.012)]
                crest=P(x+u*.51,y*.50*k,.022)
                for l in range(4):
                    g.face([pts[l-1],pts[l],crest],[ice,blue,snow,sea][(l+(k==1))%4])
                g.face([P(x+u*.27,y*k*.68,.017),P(x+u,y*k,.017),P(x+u*.41,y*k*.66,.017)],ivory)
            g.face([P(.115,.002*k,.023),P(.331,.029*k,.019),P(.431,0,.024)],blue if k==-1 else ice)
        g.face([P(0,-.008,.029),P(.425,0,.027),P(0,.008,.029)],snow)
        for u,rr in [(.253,.013),(.33,.007)]:
            x,y,_=P(u,0)
            g.circle(x,y,rr,.029,ivory,6)
        a+=pi/6
        g.face([P(.02,0,.014),P(.131,-.025,.017),P(.269,0,.021),P(.131,.025,.016)],blue)
        g.face([P(.04,0,.018),P(.12,-.015,.018),P(.26,0,.022)],snow)
        g.face([P(.272,0,.012),P(.296,-.011,.015),P(.328,0,.017),P(.296,.011,.012)],flame)
    g.ring(.101,.008,.035,ivory,6)
    g.ring(.118,.003,.035,flame,6)
    dendrite=make('雪魄 • Star of ice',g,1.078,7.92,9.91)
    dendrite.shape_key_add(name='合晶')
    fractured=dendrite.shape_key_add(name='破冰')
    for poly in dendrite.data.polygons:
        center=poly.center
        a=math.atan2(center.y,center.x)
        angle=round(a/(pi/6))*pi/6
        r=rng.uniform(.24,.42)
        dx=r*cos(angle);dy=r*sin(angle)
        delta=rng.uniform(-.26,.26)
        for j in poly.vertices:
            pt=fractured.data[j]
            x,y,z=pt.co
            pt.co=(dx+x*cos(delta)-y*sin(delta),dy+y*cos(delta)+x*sin(delta),z)
    curve(fractured,'value',[(9.49,0.),(9.6,.072),(9.8,.94),(9.89,1.)])
    grow(dendrite,[(7.96,.001),(8.10,.36),(8.4,.72),(8.81,.795),(9.18,.82),(9.37,.33),(9.46,.235),(9.54,1.092),(9.82,4.47),(9.95,7)])
    curve(dendrite,'rotation_euler',[(t,(x,y,a)) for t,x,y,a in [(7.95,0,0,-1.75),(8.38,.14,-.13,-.47),(8.96,-.08,.14,.09),(9.41,0,0,.98),(9.82,0,0,2.48)]])
    g=Cuts()
    def xy(i,z):
        return polar(.109 if i%2==0 else .047,pi/2+i*pi/5,z)
    for i in range(10):
        a=xy(i,.018);b=xy(i+1,.018)
        g.face([a,b,(0,0,.053)],flame if i%2 else ivory)
        g.face([a,b,tuple(v*.893 for v in b[:2])+(.025,),tuple(v*.893 for v in a[:2])+(.025,)],snow)
    star=make('金星 • The guiding light',g,.974,7.56,9.59)
    grow(star,[(7.56,.001),(7.952,.46),(8.01,1.44),(8.24,.768),(8.95,.78),(9.353,.306),(9.474,.21),(9.53,1.59),(9.59,.002)])
    curve(star,'rotation_euler',[(7.59,(0,0,-1.32)),(8.02,(0,0,0)),(8.79,(0,.14,.12)),(9.51,(0,0,1.255))])
    for j in range(2):
        g=Cuts()
        r=.294+j*.117
        g.ring(r,.003,0,ice if j else flame,180)
        g.ring(r+.012,.0012,0,snow,180)
        for i in range(120):
            a=tau*i/120
            g.line(polar(r+.019,a),polar(r+.029+(i%5==0)*.022,a),.0024,0,flame if j else ice)
            if i%10==0:g.circle(*polar(r+.067,a),.008,.002,ivory,4)
        o=make('冰晷 • Halo',g,1.106,8,9.9)
        grow(o,[(8+.05*j,.001),(8.37+.14*j,.99),(9.1,.95),(9.38,.27),(9.5,.47),(9.78,3.9)])
        curve(o,'rotation_euler',[(t,(0,0,(-1)**j*v)) for t,v in [(8,-1.5),(8.55,-.53),(9.1,0),(9.7,2.82)]])
    # Particles first accelerate inward. On the second accent a radial shock wave
    # overtakes them, with ice splinters travelling at five different depths.
    for j in range(9):
        g=Cuts()
        for i in range(59):
            a=rng.random()*tau
            r=rng.uniform(.49,1.42)
            w=rng.uniform(.001,.0038)
            d=rng.uniform(.015,.268)
            l=rng.choice([gold,silver,white,flame] if j%2 else [silver,ice,snow,blue])
            z=rng.uniform(-.12,.06)
            g.face([polar(r-d,a,z-.065),polar(r,a-w,z),polar(r+w*6,a,z),polar(r,a+w,z)],l)
            g.circle(*polar(r+.036,a),w*1.53,z,white,5)
        o=make('光径 • Shards',g,.94,7.31,10.64)
        shift=j*.027
        grow(o,[(7.31+shift,3.9),(7.76+shift,.56),(7.99+shift*.48,.001),
                (8.09+shift*.35,.25),(8.50+shift,3.96),
                (8.67+shift*.54,3.1),(9.27+shift*.68,.34),(9.45,.001),
                (9.48+shift*.6,.011),(9.64+shift*1.4,.68),(10.06+shift*2.4,4.26)])
        curve(o,'rotation_euler',[(7.32,(0,0,-.421)),(8.12,(0,0,.78)),(9.48,(0,0,1.45)),(10.4,(0,0,1.59))])
    for k in range(2):
        t=8 if k==0 else 9.5
        g=Cuts()
        for i in range(3):
            g.ring(.26+i*.014,.004 if not i else .002,.013,white if not i else silver,192)
        wave=make('冲击波 • Ring',g,.85,t-.05,t+.63)
        grow(wave,[(t-.04,.001),(t+.052,.5),(t+.19,2.36),(t+.41,3.46)])
        g=Cuts()
        for i in range(28):
            a=tau*i/28
            length=(.65 if i%14==0 else .41) if i%7==0 else rng.uniform(.094,.317)
            w=.032 if i%7==0 else .058
            g.face([polar(.001,a,0),polar(.09,a-w,0),polar(length,a,0),polar(.09,a+w,0)],white if i%7==0 else gold)
        burst=make('耀斑 • Impact',g,.798,t-.12,t+.27)
        grow(burst,[(t-.12,.001),(t,1.13+k*.56),(t+.122,.48),(t+.258,.001)])


