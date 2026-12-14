"""The moving mountain / 山海行. Pure mesh animation, shared poses with Blender."""
from stage import *
from blocking import *
from tide3d import effects
cv2.setNumThreads(2)

def draw(r,t,fx=True,jitter=0.):
    mode=scene(t)
    den={'lake':.114,'cat':.074,'stag':.095,'flight':.071,'bird':.095,'fish':.094,'paw':.108,'gate':.109,'sleep':.098}[mode]
    sky='skyfire' if mode in ('flight','bird','gate','sleep') else 'skyblue'
    night=float(sky=='skyfire')
    eye,look,roll,tan=lens(t)
    ang=camera(eye,look,roll)
    center=root(t)[1]+V(0,0,1.294 if mode!='flight' else 0)
    Sun=light(t);right=unit(np.cross([0,0,1],Sun))
    radius=3.715
    wave=float(mode in ('lake','fish','paw','flight'))
    waterline=.072 if mode!='flight' else 1.14
    fog=.753
    if mode=='stag':waterline=.603+.94*(1-ease((t-10.04)/2.02));fog=1.22
    if mode=='lake' and 14.9<t<21.3:waterline=1.25;fog=.831*(1-ease((t-19.45)/1.84))
    if mode=='paw':fog=.28
    if mode in ('sleep','gate'):fog=.15
    if mode=='bird':fog=.18
    fv=0.;flash=0.
    if fx:
        n=t*24
        fv=max([ease(1.-abs(n-c)/span) for c,span in ((210,8),(358,9),(480,9),(947,7),(1320,10))])
        flash=sum(gain*exp(-((n-center0)/w0)**2) for center0,gain,w0 in [(30,.21,2.5),(102,.14,2),(600,.289,4),(705,.31,3.1),(840,.215,3.1),(947,.18,3),(1020,.29,3),(1087,.126,2),(1200,.24,2),(1204,.10,2)])
        if n>1421:flash-=ease((n-1421)/18)
    focus=np.linalg.norm(look-eye)
    par=np.r_[ang.flatten(),right,np.cross(Sun,right),Sun,center,tan,r.w/r.h,r.w,r.h,t,den,night,radius,wave,fv,.965+.086*night,flash,max(.06,focus-.816),waterline,fog,.945 if night else -.438,jitter/r.w,-.76*jitter/r.h]
    mesh=[r.layer('world',gorge.panorama(),True),r.layer(mode,gorge.site(mode),True),r.layer('actor'+model(t),pose(t))]
    boat=gorge.boat(t)
    if boat is not None:mesh.append(r.layer('boat',boat))
    mesh.extend(r.layer(label,shape) for label,shape in effects(t))
    return r.run(mesh,par,sky)

def grade(pic,t):
    # Two radii of optical bloom before mobile titles.
    small=cv2.resize(pic,(270,480),interpolation=cv2.INTER_AREA)
    hi=cv2.subtract(small,(182.,169.,157.,0))
    near=cv2.GaussianBlur(hi,(0,0),1.77)
    far=cv2.resize(hi,(90,160),interpolation=cv2.INTER_AREA)
    far=cv2.GaussianBlur(far,(0,0),3.46)
    m=cv2.addWeighted(near,.225,cv2.resize(far,(270,480)),.37,0.)
    return cv2.addWeighted(pic,.976,cv2.resize(m,(pic.shape[1],pic.shape[0])),1.,0.)
def frame(renderer,n,shutter=False):
    t=n/24.
    if shutter and n not in TAKES:
        a=draw(renderer,t-.00584,jitter=-.256)
        b=draw(renderer,t+.00584,jitter=.256)
        pic=cv2.addWeighted(a,.5,b,.5,0.)
    else:pic=draw(renderer,t)
    pic=grade(pic,t)
    return pic

if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser(description='Render a single image with Metal.')
    p.add_argument('frame',type=int,choices=range(1440),metavar='FRAME')
    p.add_argument('output',type=Path)
    p.add_argument('--full',action='store_true')
    args=p.parse_args()
    if args.output.suffix.lower()!='.png':p.error('Choose a new .png path')
    r=Stage() if args.full else Stage(540,960)
    ok,png=cv2.imencode('.png',frame(r,args.frame))
    if not ok:raise RuntimeError('Failed to encode the frame')
    with args.output.open('xb') as f:
        f.write(png.tobytes())
