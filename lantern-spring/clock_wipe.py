"""Midnight escapement. Camera-space enamel, polished brass and two meshing pinions."""
from paper import *

def build(cam):
    c=group('子夜 • Escapement')
    def ink(code,p=1):
        return lightink('珐琅 · '+code,code,p)
    night=ink('081633',.86);blue=ink('163460',.87);jet=ink('080C22',.74)
    rim=ink('FFE3A2',1.8);white=ink('FFF2CC',2.45)
    brass=ink('EDAF54',1.38);warm=ink('A8602F',1.04);dark=ink('593225',.93)
    stone=ink('2973A4',1.04);facet=ink('67DEFF',1.67)
    plate=[ink(h,p) for h,p in [('965224',.95),('B87030',1.06),('D78F38',1.12),('E8A940',1.23),('FAC56C',1.34),('FFDC85',1.39),('FFE9AD',1.51)]]
    def foil(a):
        v=.49+.28*cos(2*a-1.34)+.154*cos(4*a+.06)+.085*sin(8*a+.18)
        return plate[max(0,min(6,round(v*6)))]
    # All three wheel centres converge in the plane; the pinion angles follow their pitch ratio.
    depth=.412
    k=(1.5-depth)/1.5
    movement=[(175,3.3,-1.42),(181,2.1,-.96),(186,1.34,-.568),(190,1.064,-.225),
              (192,1.027,-.124),(193,1,0),(194,1.015,-.011),(195,1.002,.002),
              (197,1.015,.001),(200,1.114,.16),(205,1.91,.61),(212,3.36,1.34)]
    def wheel(g,name,d=0,factor=1,offset=0):
        o=obj(name,g.mesh(name),c,cam)
        o.visible_shadow=False
        for frame,scale,spin in movement:
            t=(frame-1)/24
            key(o,'location',(d*k*scale,0,depth),t)
            key(o,'scale',(k*scale,k*scale,k),t)
            key(o,'rotation_euler',(0,0,spin*factor+offset),t)
    def bevel(g,outer,inner,z,h,lightness=0,n=192):
        for j in range(n):
            a=tau*j/n;b=tau*(j+1)/n
            g.face([polar(outer,a,z),polar(outer,b,z),polar(inner,b,h),polar(inner,a,h)],foil(a+lightness))
    def gear(g,count,pitch,width):
        root=pitch-.015;tip=pitch+.014
        g.ring(root+.001,width+.005,.001,dark,144)
        bevel(g,root,root-width,.005,.005)
        g.ring(root-.003,.002,.007,rim,160)
        g.ring(root-width+.004,.004,.007,dark,160)
        for i in range(count):
            a=i*tau/count
            shape=[(root-.003,-.327),(root+.008,-.234),(tip-.001,-.15),(tip,.123),
                   (tip-.004,.18),(root+.009,.226),(root-.003,.317)]
            p=[polar(r,a+tau*b/count) for r,b in shape]
            g.solid(p,.006,foil(a),dark,.022)
            for j in range(6):
                r,b=shape[j];R,B=shape[j+1]
                g.face([(*p[j],.006),(*p[j+1],.006),polar(R-.0038,a+tau*B*.86/count,.008),
                        polar(r-.0038,a+tau*b*.86/count,.008)],[warm,brass,rim,brass,rim,rim][j])
    # Sapphire hour track with sixty engraved marks and four faceted lozenges.
    dial=Cuts()
    gear(dial,48,.51,.023)
    dial.ring(.476,.071,.003,jet,224)
    dial.ring(.47,.055,.006,night,224)
    dial.ring(.449,.029,.007,blue,224)
    bevel(dial,.476,.466,.011,.017,.21)
    dial.ring(.468,.0027,.019,rim,224)
    bevel(dial,.42,.408,.014,.01,1.7)
    dial.ring(.411,.003,.014,brass,224)
    for i in range(60):
        a=tau*i/60
        if i%5:
            dial.line(polar(.435 if i%2 else .439,a),polar(.458,a),.0034,.016,brass if i%2 else rim)
            continue
        for s in [-1,1]:
            dial.face([polar(.421,a,.018),polar(.451,a+s*.022,.018),polar(.462,a,.018),polar(.445,a,.024)],rim if s==1 else warm)
        if i%15==0:
            for s in [-1,1]:
                dial.face([polar(.399,a,.022),polar(.428,a+s*.025,.021),polar(.445,a,.023),polar(.429,a,.03)],facet if s<0 else stone)
            dial.circle(*polar(.452,a),.005,.024,white,10)
    wheel(dial,'鎏金 • Minute track')
    watch=Cuts()
    gear(watch,14,.14875,.02)
    watch.ring(.115,.008,.011,warm,96)
    watch.ring(.112,.0026,.013,rim,96)
    for j in range(5):
        a=tau*j/5
        p=[polar(r,a+d) for r,d in [(.021,-.53),(.084,-.078),(.114,-.136),(.114,.136),(.086,.095),(.021,.54)]]
        watch.solid(p,.007,foil(a),dark,.019)
        watch.line(polar(.037,a+.128),polar(.107,a+.046),.0023,.009,rim)
    bevel(watch,.044,.033,.006,.019,.91,56)
    watch.circle(0,0,.034,.015,night,48)
    watch.ring(.032,.003,.02,brass,56)
    watch.circle(0,0,.019,.021,stone,20)
    watch.circle(-.003,.004,.011,.023,facet,10)
    watch.circle(-.006,.008,.005,.024,white,9)
    for s in [-1,1]:
        wheel(watch,'擒纵轮',s*(.51+.14875),-48/14,pi/14)
