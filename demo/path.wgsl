struct Node { lo:vec3f, skip:u32, hi:vec3f, tag:u32 }
struct Hit { t:f32, u:f32, v:f32, id:u32 }
struct Pixel { rgb:vec4f, codec:vec4f }
struct Surface { a:vec4f, b:vec4f, n:vec4f }
const blender=false;
@group(0) @binding(1) var<storage,read> verts:array<f32>;
@group(0) @binding(2) var<storage,read> tris:array<vec4u>;
@group(0) @binding(3) var<storage,read> tree:array<Node>;
@group(0) @binding(4) var<storage,read_write> pixels:array<Pixel>;
@group(0) @binding(5) var<uniform> params:vec4u;
@group(0) @binding(6) var filt:sampler;
// MATERIALS
fn pos(i:u32)->vec3f {let j=i*8;return vec3f(verts[j],verts[j+1],verts[j+2]);}
fn norm(i:u32)->vec3f {let j=i*8+3;return vec3f(verts[j],verts[j+1],verts[j+2]);}
fn uv(i:u32)->vec2f {let j=i*8+6;return vec2f(verts[j],verts[j+1]);}
fn castRay(o:vec3f,d:vec3f,limit:f32,shadow:bool)->Hit {
 var hit=Hit(limit,0,0,0xffffffffu);
 let inv=1.0/select(d,vec3f(1e-10),abs(d)<vec3f(1e-10));
 var i=0u;
 while(i<arrayLength(&tree)){
    let node=tree[i];
    let a=(node.lo-o)*inv;let b=(node.hi-o)*inv;
    let l=min(a,b);let h=max(a,b);
    if(max(max(l.x,l.y),max(l.z,0.001))>min(min(h.x,h.y),min(h.z,hit.t))){
        i=node.skip;continue;
    }
    i++;
    let first=node.tag>>3u;
    for(var j=first;j<first+(node.tag&7u);j++){
        let tri=tris[j];if(blender&&shadow&&(tri.w==4u||tri.w==7u)){continue;}let p=pos(tri.x);
        let e=pos(tri.y)-p;let f=pos(tri.z)-p;
        let c=cross(d,f);let det=dot(e,c);
        if(abs(det)<1e-9){continue;}
        let s=o-p;let u=dot(s,c)/det;
        if(u<0||u>1){continue;}
        let q=cross(s,e);let v=dot(d,q)/det;
        if(v<0||u+v>1){continue;}
        let t=dot(f,q)/det;
        if(t>0.001&&t<hit.t){
            hit=Hit(t,u,v,j);
            if(shadow){return hit;}
        }
    }
 }
 return hit;
}
var<private> seed:u32;
fn rand()->f32{
 seed=seed*747796405u+2891336453u;
 let x=((seed>>((seed>>28u)+4u))^seed)*277803737u;
 return f32((x>>22u)^x)*2.3283064e-10;
}
@compute @workgroup_size(8,8)
fn trace(@builtin(global_invocation_id) localId:vec3u){
 let gid=localId+vec3u(0,params.w,0);
 let side=params.x;let index=gid.y*side+gid.x;
 if(any(gid.xy>=vec2u(side))){return;}
 seed=index+params.y*side*side;
 let xy=((vec2f(gid.xy)+vec2f(rand(),rand()))/f32(side)-0.5)*vec2f(2,-2);
 let m=transpose(scene.camera);
 var d=normalize(m[3].xyz+xy.x*m[0].xyz/dot(m[0].xyz,m[0].xyz)+xy.y*m[1].xyz/dot(m[1].xyz,m[1].xyz));
 var o=scene.eyeExposure.xyz;
 var rgb=vec3f(0);var codec=vec3f(0);
 var guide=vec2f(0);
 var onBall=false;
 var r=vec3f(1);var a=r;var b=r;
 for(var bounce=0;bounce<5;bounce++){
    var hit=castRay(o,d,3000,false);
    if(blender){
        for(var layer=0;layer<6;layer++){
            if(hit.id==0xffffffffu){break;}
            let id=tris[hit.id].w;
            // Tag the visible sphere before stochastic transmission.
            if(bounce==0 && layer==0){onBall=id==7u;}
            if(id==7u){
                if(rand()<0.536){break;}
                o+=d*(hit.t+0.005);
            }else if(id==4u){
                // A thin pane has two interfaces. Transmitted rays keep their direction.
                let face=tris[hit.id];
                let weights=vec3f(1-hit.u-hit.v,hit.u,hit.v);
                let sn=normalize(norm(face.x)*weights.x+norm(face.y)*weights.y+norm(face.z)*weights.z);
                let ns=faceForward(sn,d,sn);
                let p=o+d*hit.t;
                let nv=clamp(-dot(ns,d),0.001,1.0);
                let f0=0.04;
                let fr=f0+(1-f0)*pow(1-nv,5);
                let reflectance=2*fr/(1+fr);
                let st=uv(face.x)*weights.x+uv(face.y)*weights.y+uv(face.z)*weights.z;
                let rough=clamp(sampleMat(id,st).a.w,0.09,0.24);
                // Sample the narrow reflection lobe rather than hoping a uniform
                // emitter sample lands on a near-mirror highlight.
                let tangent=normalize(cross(select(vec3f(0,0,1),vec3f(1,0,0),abs(ns.z)>0.95),ns));
                let phi=6.2831853*rand();
                let u=rand();
                let slope=rough*rough*sqrt(u/max(1-u,1e-6));
                let micro=normalize(ns+slope*(cos(phi)*tangent+sin(phi)*cross(ns,tangent)));
                var refl=reflect(d,micro);
                if(dot(refl,ns)<=0){refl=reflect(d,ns);}
                let origin=p+ns*0.008;
                for(var li=0u;li<3u;li++){
                    let light=scene.lights[li];
                    let delta=light.positionGain.xyz-origin;
                    let dir=light.directionCone.xyz;
                    let area=light.halfWidthArea.w;
                    var l=refl;
                    var distance=length(delta);
                    var response=0.0;
                    if(area>0){
                        let denom=dot(dir,refl);
                        if(denom>=-1e-6){continue;}
                        distance=dot(delta,dir)/denom;
                        if(distance<=0){continue;}
                        let offset=distance*refl-delta;
                        let x=light.halfWidthArea.xyz;
                        let y=light.halfHeightRange2.xyz;
                        if(abs(dot(offset,x))>dot(x,x)||abs(dot(offset,y))>dot(y,y)){continue;}
                        response=reflectance*6.2831853/area;
                    }else{
                        l=delta/distance;
                        let nl=dot(ns,l);
                        if(nl<=0){continue;}
                        let nh=clamp(dot(normalize(l-d),ns),0,1);
                        let a2=pow(rough,4);
                        let den=1+nh*nh*(a2-1);
                        let vis=nl*sqrt(a2+(1-a2)*nv*nv)+nv*sqrt(a2+(1-a2)*nl*nl);
                        response=reflectance*a2*nl/(den*den*2*vis*(distance*distance+1));
                    }
                    if(castRay(origin,l,distance,true).id!=0xffffffffu){continue;}
                    let fall=max(0.0,1-pow(distance*distance/light.halfHeightRange2.w,2));
                    let gain=light.positionGain.w*fall*fall*response;
                    rgb+=r*light.rgb.xyz*gain;
                    codec+=decode(scene.display,a*light.codeA.xyz,b*light.codeB.xyz)*gain;
                }
                // Reflected scene geometry and direct emitter hits are disjoint.
                if(rand()<reflectance){
                    o=origin;d=refl;
                }else{
                    o=p-ns*0.008;
                }
            }else{break;}
            hit=castRay(o,d,3000,false);
        }
    }
    if(hit.id==0xffffffffu){break;}
    let tri=tris[hit.id];let i=tri.x;let j=tri.y;let k=tri.z;
    let w=1-hit.u-hit.v;
    let tex=uv(i)*w+uv(j)*hit.u+uv(k)*hit.v;
    let mat=sampleMat(tri.w,tex);
    let e=pos(j)-pos(i);let f=pos(k)-pos(i);
    let g=faceForward(normalize(cross(e,f)),d,cross(e,f));
    let smoothN=normalize(norm(i)*w+norm(j)*hit.u+norm(k)*hit.v);
    let n=faceForward(smoothN,d,smoothN);
    let du=uv(j)-uv(i);let dv=uv(k)-uv(i);
    let signUV=sign(du.x*dv.y-du.y*dv.x);
    let t=e*dv.y-f*du.y;let h=f*du.x-e*dv.x;
    if(blender&&tri.w==5u){
        let emission=10*mat.n.w;
        rgb+=r*emission;
        codec+=decode(scene.albedo,a,b)*emission;
    }
    let mapped=mat.n.xyz*2-1;
    var normal=normalize(n*max(mapped.z,0.01)+signUV*(t/max(length(t),1e-8)*mapped.x-h/max(length(h),1e-8)*mapped.y));
    if(dot(normal,g)<0.05||dot(normal,d)>0){normal=g;}
    o+=d*hit.t+g*0.004;
    let base=clamp(decode(scene.albedo,mat.a.xyz,mat.b.xyz),vec3f(0),vec3f(1));
    if(bounce==0){
        guide=vec2f(length(o-scene.eyeExposure.xyz),dot(base,vec3f(0.2126,0.7152,0.0722)));
    }
    let metal=clamp(mat.b.w,0,1);let rough=clamp(mat.a.w,0.12,1);
    let alpha2=pow(rough,4);
    let nv=max(0.001,dot(normal,-d));
    let gv=sqrt(alpha2+(1-alpha2)*nv*nv);
    let dielectric=0.04;
    for(var lamp=0u;lamp<3;lamp++){
        let light=scene.lights[lamp];
        let delta=light.positionGain.xyz-o+light.halfWidthArea.xyz*(rand()*2-1)+light.halfHeightRange2.xyz*(rand()*2-1);
        let dist=length(delta);let l=delta/dist;
        let nl=dot(normal,l);let cosine=select(dot(-l,light.directionCone.xyz),1.0,light.directionCone.w < -1.5);
        if(nl<=0||cosine<=0||dot(g,l)<=0){continue;}
        let cone=clamp((cosine-light.directionCone.w)/(1-light.directionCone.w),0,1);
        let emit=select(2*cosine,cone*cone,light.halfWidthArea.w==0.0);
        if(emit<=0||castRay(o,l,dist,true).id!=0xffffffffu){continue;}
        let halfway=normalize(l-d);
        let nh=clamp(dot(normal,halfway),0,1);
        let den=nh*nh*(alpha2-1)+1;
        let gl=sqrt(alpha2+(1-alpha2)*nl*nl);
        let ggx=alpha2/(den*den*2*(nl*gv+nv*gl));
        let grazing=pow(clamp(1-dot(l,halfway),0,1),5);
        // Neutral Fresnel reflection carries the lamp spectrum, without base tint.
        let neutral=ggx*(grazing+(1-grazing)*(1-metal)*dielectric);
        let tint=(1-metal)*(1-dielectric)+metal*ggx*(1-grazing);
        let fall=max(0.0,1-pow(dist*dist/light.halfHeightRange2.w,2));
        let factor=light.positionGain.w*fall*fall*emit*nl/(dist*dist+1);
        rgb+=r*(base*tint+neutral)*light.rgb.xyz*factor;
        codec+=decode(scene.display,a*(mat.a.xyz*tint+neutral)*light.codeA.xyz,b*(mat.b.xyz*tint+neutral)*light.codeB.xyz)*factor;
    }
    let axis=select(vec3f(0,0,1),vec3f(1,0,0),abs(normal.z)>0.9);
    let x=normalize(cross(axis,normal));let y=cross(normal,x);
    let phi=6.2831853*rand();let u=rand();
    let az=x*cos(phi)+y*sin(phi);
    let probability=mix(0.12,1.0,metal);
    var tint=0.0;
    var neutral=0.0;
    if(rand()<probability){
        let z=sqrt((1-u)/(1+(pow(rough,4)-1)*u));
        let halfV=normalize(normal*z+az*sqrt(max(0.0,1-z*z)));
        let vh=dot(-d,halfV);let nv=max(0.001,dot(normal,-d));
        d=reflect(d,halfV);
        let nl=dot(normal,d);if(nl<=0||vh<=0){break;}
        let gl=sqrt(alpha2+(1-alpha2)*nl*nl);
        let weight=2*vh*nl/(max(z,0.001)*(nl*gv+nv*gl)*probability);
        let grazing=pow(clamp(1-vh,0,1),5);
        tint=weight*metal*(1-grazing);
        neutral=weight*(grazing+(1-grazing)*(1-metal)*dielectric);
    }else{
        d=normal*sqrt(1-u)+az*sqrt(u);
        tint=(1-metal)*(1-dielectric)/max(1-probability,1e-6);
    }
    r*=base*tint+neutral;
    a*=mat.a.xyz*tint+neutral;
    b*=mat.b.xyz*tint+neutral;
    if(dot(d,g)<=0){break;}
 }
 let old=pixels[index];let rate=1/f32(params.y+1);
 // Keep the object flag in the sign bit of the depth guide only.
 var accumulated=mix(old.rgb,vec4f(rgb,guide.x),rate);
 let depth=mix(abs(old.rgb.w),guide.x,rate);
 accumulated.w=select(depth,-max(depth,1e-7),onBall);
 pixels[index]=Pixel(accumulated,mix(old.codec,vec4f(codec,guide.y),rate));
}
@group(0) @binding(7) var<storage,read> image:array<Pixel>;
@vertex fn screen(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
 return vec4f(select(-1.0,3.0,i==1),select(-1.0,3.0,i==2),0,1);
}
fn jointLuma(v:Pixel)->f32{
 let y=vec3f(0.2126,0.7152,0.0722);
 return max(dot(v.rgb.xyz,y),dot(v.codec.xyz,y));
}
@fragment fn show(@builtin(position) p:vec4f)->@location(0) vec4f{
 let right=u32(p.x)>=params.z-params.x;
 if(!right&&u32(p.x)>=params.x){return vec4f(0.047,0.055,0.071,1);}
 let x=u32(p.x)-select(0u,params.z-params.x,right);
 let index=u32(p.y)*params.x+x;
 let px=image[index];
 var color=select(px.rgb.xyz,px.codec.xyz,right);
 // Filter the displayed frame, never the path accumulation.
 // Both views share depth, diffuse albedo and joint radiance edge weights.
 if(params.w!=0u){
    let center=vec2i(i32(x),i32(p.y));
    let sigma=0.075+0.32*inverseSqrt(f32(params.y+1));
    let scale=0.12/max(scene.eyeExposure.w,0.0001);
    var total=1.0;
    let ball=blender && px.rgb.w<0.0;
    var adjacent=0;
    var brightest=0.0;
    let radius=select(2,1,params.x<=512u);
    for(var j=-radius;j<=radius;j++){
        for(var i=-radius;i<=radius;i++){
            let q=center+vec2i(i,j);
            if((i==0&&j==0)||any(q<vec2i(0))||any(q>=vec2i(i32(params.x)))){continue;}
            let tap=image[u32(q.y)*params.x+u32(q.x)];
            if(ball && tap.rgb.w<0.0 && abs(i)<=1 && abs(j)<=1){
                brightest=max(brightest,jointLuma(tap));
                adjacent++;
            }
            let dz=(abs(tap.rgb.w)-abs(px.rgb.w))/max(0.001,abs(px.rgb.w)*0.012);
            let da=(tap.codec.w-px.codec.w)/0.085;
            let dr=(tap.rgb.xyz-px.rgb.xyz)/(scale+abs(tap.rgb.xyz)+abs(px.rgb.xyz));
            let dc=(tap.codec.xyz-px.codec.xyz)/(scale+abs(tap.codec.xyz)+abs(px.codec.xyz));
            let edge=max(dot(dr,dr),dot(dc,dc))/(3*sigma*sigma);
            let weight=exp2(-0.48*f32(i*i+j*j)-dz*dz-da*da-edge);
            color+=weight*select(tap.rgb.xyz,tap.codec.xyz,right);
            total+=weight;
        }
    }
    color/=total;
    // A contiguous highlight has bright neighbors. Leave silhouettes alone.
    if(ball && adjacent==8){
        let peak=jointLuma(px);
        let threshold=1.6*brightest+scale;
        if(peak>threshold){
            // Shared multiplier keeps RGB/codec ratios and chromaticity.
            let targetLuma=1.15*brightest+scale;
            color*=mix(1.0,targetLuma/peak,smoothstep(threshold,1.5*threshold,peak));
        }
    }
 }
 return vec4f(srgb(color*scene.eyeExposure.w),1);
}
