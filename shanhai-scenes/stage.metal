#include <metal_stdlib>
using namespace metal;
struct V { packed_float3 p;packed_float3 n;packed_float4 ink; };
struct Out {float4 pos [[position]]; float3 n; float4 ink; float3 world; float d; float mirror [[flat]];};
struct Pixel {float4 albedo [[color(0)]]; float4 tangent [[color(1)]];};
float3 atr(constant float* a,int i){return float3(a[i],a[i+1],a[i+2]);}
float3 lamp(float3 p,constant float*a){
    float3 q=p-atr(a,21);
    return float3(dot(q,atr(a,12))/a[31],dot(q,atr(a,15))/a[31],.5-dot(q,atr(a,18))/32.);
}
vertex float4 toLight(uint id [[vertex_id]],device const V* v [[buffer(0)]],constant float* a [[buffer(1)]]){
    return float4(lamp(v[id].p,a),1.);
}
vertex Out toFilm(uint id [[vertex_id]],uint idx[[instance_id]],device const V* v [[buffer(0)]],constant float* a [[buffer(1)]]){
    V q=v[id];Out o;o.world=q.p;o.ink=q.ink;o.n=q.n;
    float3 xyz=o.world;
    if(idx==1)xyz.z=-xyz.z;
    float3 P=xyz-atr(a,0);
    float z=dot(P,atr(a,9));
    o.pos=float4(dot(P,atr(a,3))/(a[24]*a[25]),dot(P,atr(a,6))/a[24],z-.012,z);
    o.pos.xy+=float2(-2.*a[40],2.*a[41])*z;
    o.d=z;o.mirror=float(idx);
    return o;
}
fragment Pixel surface(Out i [[stage_in]]){
    if(i.mirror>.5 && i.world.z<0.)discard_fragment();
    Pixel o;
    float3 n=i.n;
    if(dot(n,n)<.1)n=cross(dfdx(i.world),dfdy(i.world));
    if(dot(n,n)<1e-19)n=float3(0,0,1);
    o.albedo=float4(i.ink.rgb,i.ink.a/32.);
    o.tangent=float4(normalize(n),i.d*(1.-2.*i.mirror));
    return o;
}
float hash21(float2 p){float3 r=fract(p.xyx*float3(.1031,.103,.0973));r+=dot(r,r.yzx+33.33);return fract((r.x+r.y)*r.z);}
float value(float2 p){
    float2 q=floor(p),r=fract(p);r=r*r*(3.-2.*r);
    return mix(mix(hash21(q),hash21(q+float2(1.,0)),r.x),mix(hash21(q+float2(0,1)),hash21(q+1.),r.x),r.y);
}
float billow(float2 p){
    float2x2 m=float2x2(1.718,1.25,-1.25,1.718);
    float v=.501*value(p);p=m*p+7.1;
    v+=.256*value(p);p=m*p-21.3;
    v+=.137*value(p);p=m*p+5.76;
    v+=.071*value(p);p=m*p;
    return v+.035*value(p);
}
constexpr sampler sm(coord::normalized,address::clamp_to_edge,filter::linear);
constexpr sampler skySampler(coord::normalized,s_address::mirrored_repeat,t_address::clamp_to_edge,filter::linear);
constexpr sampler testShadow(coord::normalized,address::clamp_to_edge,filter::linear,compare_func::less_equal);
float sq(float x){return x*x;}
float gauss(float x){return exp(-x*x);}
float3 viewray(float2 uv,constant float* a){
    uv+=float2(a[40],a[41]);float2 q=(uv-.5)*float2(2.*a[24]*a[25],-2.*a[24]);return atr(a,9)+atr(a,3)*q.x+atr(a,6)*q.y;
}
float3 skyAt(float3 r,float t,texture2d<float> sky,float night){
    float2 uv=float2(.348+atan2(r.x,r.y)*.31831,.852-asin(clamp(r.z,-1.,1.))*.779);
    uv.x+=.006*t;uv.y+=.004*(value(uv*9.-t*.075)-.5);
    float3 c=sky.sample(skySampler,uv).rgb;
    float3 high=mix(float3(.059,.167,.216),float3(.022,.036,.093),night);
    return mix(c,high,smoothstep(.87,1.,r.z));
}
float shadowAt(depth2d<float> shadow,float3 P,float3 N,constant float* a,float rough){
    float3 c=lamp(P+N*(.0015+.0018*rough),a);
    if(any(abs(c.xy)>.998))return 1.;
    float2 s=c.xy*float2(.5,-.5)+.5;
    float bias=.000037+.00009*rough;
    float d=0.;
    for(int j=0;j<8;j++){
        float theta=float(j)*2.39996;
        d+=shadow.sample_compare(testShadow,s+float2(cos(theta),sin(theta))*sqrt(float(j))*.0004,c.z-bias);
    }
    return .125*d;
}
float3 goldenDust(float2 p,float time,float flow) {
    float3 col=0.;
    for(int j=0;j<4;j++){
        float k=float(j);
        float2 q=p*float2(.5625,1.)*(27.-k*6.)+float2(time*(-.65-.16*k),time*(flow+.13*k));
        q.x+=.45*sin(q.y*.45+.81*time);
        float2 f=fract(q)-.5;
        float n=hash21(floor(q)+42.*k);
        f+=.21*sin(float2(time*2.,time)+n*18.);
        float r=length(f);
        col+=float3(1.,.516,.14)*pow(n,4.)*(.74+.44*cos(32.*n+3.1*time))*(gauss(r/.016)+.21*gauss(r/.069));
    }
    return col;
}
kernel void resolve(texture2d<float> albedo[[texture(0)]],texture2d<float> nd[[texture(1)]],depth2d<float> shadow[[texture(2)]],texture2d<float> sky[[texture(3)]],device uchar4 *dst[[buffer(0)]],constant float* a[[buffer(1)]],uint2 gid[[thread_position_in_grid]]){
    float2 res=float2(a[26],a[27]);
    float t=a[28],night=a[30];
    float2 uv=(float2(gid)+.5)/res;
    float3 cam=atr(a,0),L=atr(a,18);
    float3 dir=viewray(uv,a),r=normalize(dir);
    float waterDist=(dir.z<0.)?-cam.z/dir.z:1e4;
    float4 nd0=nd.read(gid);
    bool water=(a[32]>0. && waterDist<160. && (nd0.w<=0.||nd0.w>waterDist));
    float2 ss=uv;float edge=0.,wave=0.,foam=0.;float3 sampleR=r;
    if(water){
        float3 wp=cam+dir*waterDist;
        float2 p=wp.xy;
        float2 uvw=float2(p.x*.63+p.y,p.x-p.y*.41);
        float speed=t*.67;
        float rough=billow(uvw*float2(2.,9.)+float2(-speed,speed));
        float phase=29.*uvw.y+rough*4.5+4.67*t;
        wave=.44*sin(phase)+.27*sin(phase*.71+uvw.x*9.-8.*t)+.25*sin(67.*uvw.y+11.2*uvw.x+t*4.6+2.8*rough)+.13*sin(147.*uvw.y+5.4*t+8.*rough);
        if(t>39.4&&t<50.){
            float2 source=t<42.5?float2(-2.,0.):float2(1.171,-.18);
            float time=t<42.5?t-39.69:t-45.29;
            float radius=length(p-source);
            float speed0=t<42.5?1.5:.49;
            float rad=radius-time*speed0;
            float strength=smoothstep(0.,.11,time)*gauss((rad+.078)/(.18+.095*max(time,.0)))*exp(-.35*radius);
            wave+=1.186*strength*sin(57.*rad+rough*1.85);
            foam=strength*(.12+.43*pow(abs(cos(39.*rad+rough)),9.))+smoothstep(0.,.06,time)*gauss(radius/.48)*gauss((time-.2)/.41)*rough;
        }
        float bend=.021*wave/(.62+waterDist*.057);
        ss+=float2(.41*bend,bend);
        if(nd.sample(sm,ss).w>0. && nd.sample(sm,ss).w<waterDist)ss=uv;
        dir=viewray(ss,a);sampleR=normalize(float3(dir.xy,-dir.z));
    }
    uint2 pt=uint2(clamp(ss*res,float2(0.),res-1.));
    float4 b=albedo.read(pt),ndv=nd.read(pt);
    float dist=abs(ndv.w);
    float3 N=ndv.xyz;
    float3 bg=skyAt(sampleR,t,sky,night);
    float3 mistColor=mix(float3(.596,.714,.74),float3(.443,.371,.426),night);
    float3 sunColor=mix(float3(1.,.824,.533),float3(1.,.463,.131),night);
    float under=1.-smoothstep(-.076,.027,sampleR.z);
    float2 layerUV=sampleR.xy/(.092+abs(sampleR.z))*.72+cam.xy*.092-float2(.162*t,.036*t);
    float layers=billow(layerUV)+.18*billow(layerUV*3.61);
    float3 seaFog=mistColor*(.623+.479*layers)+.16*sunColor*saturate(layers-.39);
    bg=mix(bg,seaFog,under);
    float3 col=bg;
    float3 world=cam+dir*dist;
    if(ndv.w<0.)world.z=-world.z;
    float mat=floor(b.a*32.+.51);
    float glare=0.;
    if(dist>.00001){
        float3 V=-sampleR;
        if(dot(N,V)<0.)N=-N;
        float3 H=normalize(L+V);
        float nv=saturate(dot(N,V)),nl=dot(N,L),nh=saturate(dot(N,H));
        float fres=pow(1.-nv,2.65);
        float diff=saturate(.48+.52*nl);
        float lit=dist>24.?1.:shadowAt(shadow,world,N,a,1.-abs(nl));
        float3 sun=mix(float3(1.01,.888,.731),float3(1.16,.664,.354),night);
        float3 ambient=mix(float3(.505,.604,.688),float3(.495,.537,.682),night);
        float ao=0.;
        if(dist<22.){
            float pxradius=clamp(.078/(a[24]*dist),.006,.106);
            float spin=hash21(floor(float2(pt)*.5))*6.28318;
            for(int i=0;i<14;i++){
                float ang=float(i)*2.4+spin;
                float2 off=float2(cos(ang)*1.77778,sin(ang))*pxradius*(.041+sq(float(i)/14.));
                float test=abs(nd.sample(sm,ss+off).w);
                float3 h=viewray(ss+off,a)*test-dir*dist;
                if(ndv.w<0.)h.z=-h.z;
                float l=length(h);
                ao+=max(.0,dot(h,N)/(l+.0001)-.13)*(1.-smoothstep(.009,.169,l));
            }
        }
        ao=clamp(1.-.106*ao,.34,1.);
        float gleam=.098*pow(nh,36.);
        float rim=(.23+.63*lit)*fres*(.59+.41*nl);
        float mottling=1.;
        float2 p=world.xy+world.z*float2(.59,-.75);
        if(mat==1.||mat==2.){
            float f=smoothstep(.04,.68,nv);
            float grain=hash21(float2(pt))-.49;
            gleam+=.10*pow(saturate(nh),12.);
            rim*=1.59; 
            mottling=1.+grain*.093*f;
        }else if(mat==3.||mat==5.){
            gleam+=.74*pow(nh,169.)+.14*pow(nh,8.);
            rim+=.21*fres;
            float3 refl=skyAt(reflect(-V,N),t,sky,night);
            gleam+=dot(refl,refl)*(mat==3.?.068:.12);
        }else if(mat==6.||mat==7.){
            float rock=billow((world.xy*.57+float2(.049,.194)*world.z)*11.);
            float field=billow(p*2.3);
            mottling=.51+.61*field+.34*rock;
            b.rgb=mix(b.rgb,float3(.186,.258,.162),.61*smoothstep(.54,.82,rock)*max(0.,N.z));
            rim*=.18;gleam*=.4;
        }
        col=b.rgb*mottling*(ambient*(.81+.33*N.z)+sun*(diff*diff*.79+.111)*(.21+.79*lit))*ao;
        col+=sun*gleam*(.26+.74*lit)+rim*sunColor*(.4+.6*b.rgb)*ao;
        col+=float3(.038,.053,.063)*max(0.,-N.z);
        if(mat==4.)col=b.rgb*(1.187+.094*sin(6.17*t+floor(world.x*19.)));
        if(mat==8.||mat==9.){
            float3 vals=skyAt(reflect(-V,N),t,sky,night);
            float3 caustic=skyAt(refract(-V,N,.744),t,sky,night);
            float h=saturate(dot(N,normalize(-V+normalize(float3(.63,.28,-1.)))));
            col=mix(caustic.rgb*.52+.14,vals,.19+.71*fres);
            col+=float3(.68,.893,1.)*(.71*fres+.61*pow(h,31.)+1.2*pow(nh,90.));
            if(mat==8.)col+=.42*b.rgb;
        }
        float tr=exp(-max(0.,dist-a[36])*a[29]);
        if(t>14.91 && t<20.72 && !water){
            float fogfront=(1.-smoothstep(19.16,20.731,t))*smoothstep(1.47,2.37,dist);
            float fold=billow(world.xy*.71+float2(.61*t,world.z*.91));
            tr*=1.-.46*fogfront*(1.-smoothstep(1.2,2.58,world.z+.71*fold));
        }
        if(mat==6.)tr=max(tr,.127+.157*billow(world.xy*1.28+world.z*.142));

        float2 wind=world.xy*.37+float2(.27*t,.19*t+world.z*.88);
        float fog=gauss((world.z-a[37])/(.51+.016*dist))*billow(wind);
        tr*=1.-fog*a[38]*smoothstep(.0,2.1,dist);
        float3 haze=mix(mistColor,bg,.107+.033*saturate(sampleR.z));
        if(world.z<1.73 && !water){
            float below=(1.-smoothstep(-.39,1.64,world.z+.91*(layers-.5)))*smoothstep(a[36]+.41,a[36]+3.61,dist);
            tr*=1.-below;
            haze=mix(haze,seaFog,below);
        }
        col=mix(haze,col,saturate(tr));
        if(dist>6.2)col=mix(col,bg,.174*smoothstep(8.,48.,dist));
        if(!water&&dist>a[36]+1.33)col=mix(col,seaFog,.36*smoothstep(a[36]+1.33,12.,dist)*gauss((world.z-.6)/1.12));

    }
    if(water){
        float fresnel=.28+.65*pow(1.-abs(r.z),2.);
        col=mix(float3(.063,.146,.194)+.029*wave,col,fresnel);
        col*=.91+.17*wave;
        col+=float3(.97,.858,.645)*pow(saturate(wave),12.)*.36;
        col+=foam*float3(.78,.91,1.);
    }
    float horizon=gauss(r.z/.21)*saturate(1.-dist*.011);
    float2 wind=uv*float2(3.5,10.)+float2(t*.136,-.03*t);
    if(dist==0.)col=mix(col,mistColor,.44*horizon);
    if(dist==0. && r.z<-.02 && !water)col=seaFog;
    if(water)col=mix(col,seaFog,.88*smoothstep(9.,46.,waterDist));
    if(dist>a[36]+1.01||dist==0.){
        float2 mUV=r.xy/(abs(r.z)+.18)*1.54+cam.xy*.17+t*float2(.171,-.1);
        float h=billow(mUV);
        float wisps=.46*gauss((r.z+.025+.101*(h-.5))/.134)*smoothstep(.18,.762,h);
        col=mix(col,mistColor*(.84+.42*h),wisps);
    }
    if(t>14.91 && t<20.77){
        float2 hUV=float2(atan2(r.x,r.y)*2.43+.325*t,.149*t+10.4*r.z);
        float cloud=billow(hUV)+.29*billow(hUV*1.73);
        float baseDepth=water?waterDist:(dist>0.?dist:91.);
        float haze=1.-smoothstep(19.33,20.69,t);
        float wh=1.-smoothstep(-.035,.511,r.z+cloud*.218-.112);
        float density=smoothstep(1.794,3.154,baseDepth)*haze*wh;
        col=mix(col,float3(.664,.765,.798)*(.63+.46*cloud),density*.91);
    }
    float shaft=dot(r,L);
    if(t>42.16 && t<42.88){
        float d=(t-42.5)*4.87+uv.y-.499+.14*(billow(uv*float2(3.2,5.6)+.84*t)-.5);
        float surge=smoothstep(-.864,-.456,d)*(1.-smoothstep(.49,.862,d));
        float bubbles=billow(float2(13.*uv.x,d*24.+t));
        float3 wash=float3(.101,.183,.232)+float3(.76,.86,.916)*gauss((d+.612)/.42)*(.37+bubbles);
        col=mix(col,wash,surge);
    }
    col+=sunColor*(pow(max(shaft,.0),16.)*.15+.012)*(.52+.74*value(float2(dot(r.xy,float2(31.,9.))+t*.2,9.)));
    col+=goldenDust(uv,t,a[39])*(.34+night*.47);
    if(t>34.9 && t<39.46){
        for(int i=0;i<3;i++){
            float v=float(i);
            float2 drop=(uv*float2(.5625,1.)-float2(-uv.y*.156,t*(.93+.47*v)))*float2(54.-10.*v,12.-2.7*v);
            float k=hash21(floor(drop));
            float2 f=fract(drop)-float2(.25+.51*k,.5);
            col+=.27*gauss(f.x/.026)*gauss(f.y/.172)*k*k;
        }
    }
    if(t>55.){
        float bloom=pow(saturate(col.r-1.15*col.g+.13),2.);
        col+=float3(.22,.38,.098)*bloom;
    }
    float2 vign=(uv-.5)*float2(1.,.8);
    col*=a[34]*(1.056-.58*dot(vign,vign));
    col=(col-.39)*1.091+.39;
    col=min(col,.825)+.18*(1.-exp(-max(col-.825,0.)*5.55));
    col+=float3(.003,.016,.026);
    if(a[33]>.0001){
        float v=clamp(1.19*a[33]+.97*(billow(wind)-.46)+.31*(uv.y-.5),0.,1.);
        col=mix(col,mistColor+.25*(v-.5),smoothstep(.096,1.,v));
    }
    col=col*(1.+a[35])+float3(.15,.117,.076)*max(0.,a[35]);
    col+=.006*(hash21(float2(gid)+floor(t*24.)*2.1)-.5);
    dst[gid.x+uint(res.x)*gid.y]=uchar4(uchar3(saturate(col.bgr)*255.+.5),255);
}
