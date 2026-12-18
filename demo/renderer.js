const dot = (a,b) => a.reduce((sum,x,i) => sum+x*b[i],0);
const unit = v => v.map(x => x/Math.hypot(...v));
const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
export const radians = degrees => degrees*Math.PI/180;
export const subtract = (a,b) => a.map((x,i) => x-b[i]);

// UE world axes, positive forward depth, WebGPU clip depth [0,1].
function perspective(eye, target, fov, near=0.5) {
    const forward = unit(subtract(target,eye));
    const right = unit(cross([0,0,1],forward));
    const up = cross(forward,right);
    const focal = 1/Math.tan(radians(fov/2));
    const depth = 2000/(2000-near);
    const row = (v,k) => [...v,-dot(eye,v)].map(x => k*x);
    const rows = [row(right,focal),row(up,focal),row(forward,depth),row(forward,1)];
    rows[2][3] -= near*depth;
    return [0,1,2,3].flatMap(i => rows.map(r => r[i]));
}

export async function getFile(path) {
    const response = await fetch(path);
    if (!response.ok) throw Error(path+' · '+response.status);
    return response;
}

export async function createRenderer(canvas, scene, status) {
    const adapter = await navigator.gpu?.requestAdapter({powerPreference:scene.mobile?'low-power':'high-performance'});
    if (!adapter) throw Error('WebGPU unavailable. Open Spectral reference to view the offline result.');
    const device = await adapter.requestDevice();
    let lost=false;
    device.lost.then(info=>{lost=true;if(info.reason!=='destroyed')status('GPU disconnected. Select another scene or open Spectral reference.');});
    device.addEventListener('uncapturederror', e => status(e.error.message));
    const context = canvas.getContext('webgpu');
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({device,format,alphaMode:'opaque'});
    const source=await (await getFile('scene.wgsl')).text();
    const uniform=device.createBuffer({size:800,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    try{
    function geometry(bytes,usage) {
        const buffer = device.createBuffer({size:bytes.length,usage,mappedAtCreation:true});
        new Uint8Array(buffer.getMappedRange()).set(bytes);
        buffer.unmap();
        return buffer;
    }

    async function loadObject(obj){
        if(obj.constant||obj.name==='b_lightbulb_0')return null;
        const name=['m_brass_vase','b_brass_vase_0'].includes(obj.name)?'assets/brass':scene.folder+obj.name;
        const path=scene.mobile?'assets/mobile/'+name.split('/').pop():name;
        const bytes=new Uint8Array(await unzip(path+'.pt'));
        const side=scene.mobile?256:obj.size, count=side*side;
        if(bytes.length!==20*count)throw Error('Invalid texture size: '+name);
        let offset=0;
        function texture(half){
            const stride=half?8:4;
            const raw=half?new Uint16Array(count*4):new Uint8Array(count*4);
            // Undo byte-plane separation and horizontal deltas, preserving half bits.
            for(let c=0;c<4;c++){
                const lo=offset+c*(stride/4)*count;
                for(let y=0;y<count;y+=side){
                    let value=0;
                    for(let p=y;p<y+side;p++){
                        value+=bytes[lo+p]+(half?bytes[lo+p+count]<<8:0);
                        raw[4*p+c]=value;
                    }
                }
            }
            offset+=count*stride;
            const map=device.createTexture({size:[side,side],format:half?'rgba16float':'rgba8unorm',
                usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
            device.queue.writeTexture({texture:map},raw,{bytesPerRow:side*stride},[side,side]);
            return map.createView();
        }
        return {maps:[texture(true),texture(true),texture(false)]};
    }
    const meshes=[];
    const total=scene.objects.filter(o=>!o.constant&&o.name!=='b_lightbulb_0').length;
    let loaded=0;
    for(const obj of scene.objects){
        if(!obj.constant&&obj.name!=='b_lightbulb_0')status('Loading materials · '+(++loaded)+' / '+total);
        meshes.push(await loadObject(obj));
    }
    status('Preparing path tracer…');
    const lights = scene.lights.map(light => {
        const [pitch,yaw,roll] = light.rotation.map(radians);
        const direction=[Math.cos(pitch)*Math.cos(yaw),Math.cos(pitch)*Math.sin(yaw),Math.sin(pitch)];
        const horizontal=[-Math.sin(yaw),Math.cos(yaw),0];
        const vertical=cross(direction,horizontal);
        const width=light.props.source_width || 0;
        const height=light.props.source_height || 0;
        return {
            direction,
            u:horizontal.map((v,j)=>(v*Math.cos(roll)-vertical[j]*Math.sin(roll))*width/2),
            v:vertical.map((v,j)=>(v*Math.cos(roll)+horizontal[j]*Math.sin(roll))*height/2),
            area:width*height,
            cone:light.type==='PointLight'?-2:Math.cos(radians(light.props.outer_cone_angle || 90))
        };
    });
    function uniforms(state) {
        const preset = scene.presets[state.preset];
        const values = [...perspective(state.eye,state.target,scene.fov),...state.eye,scene.exposure*2**state.ev];
        function six(values6) { values.push(...values6.slice(0,3),0,...values6.slice(3),0); }
        scene.lights.forEach((light,i) => {
            const info = lights[i];
            // Candelas to centimetre units, including the Lambertian 1/pi term.
            const gain = light.gain * 10000 / Math.PI * state.gains[i];
            values.push(...Array(16).fill(0),...light.position,gain,...info.direction,info.cone,
                ...info.u,info.area,...info.v,light.props.attenuation_radius**2,...preset.rgb[i],0);
            six(preset.code[i]);
        });
        scene.albedo.forEach(six);
        scene.display.forEach(six);
        return new Float32Array(values);
    }

    const trace=await tracer({device,source,uniform,format,geometry,meshes,canvas,context,scene});
    function draw(state,sample,changed){
        if(lost)throw Error('GPU disconnected. Select another scene or open Spectral reference.');
        if(!sample)device.queue.writeBuffer(uniform,0,uniforms(state));
        return trace(sample,changed);
    }
    draw.setDenoise=trace.setDenoise;
    draw.dispose=()=>device.destroy();
    return draw;
    }catch(error){device.destroy();throw error;}
}

async function unzip(name){
 const file=await getFile(name+'.gz');
 const data=await file.blob();
 const magic=new Uint8Array(await data.slice(0,2).arrayBuffer());
 if(magic[0]!==31||magic[1]!==139)return data.arrayBuffer();
 return new Response(data.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
async function compile(device,code){
 const module=device.createShaderModule({code});
 const errors=(await module.getCompilationInfo()).messages.filter(m=>m.type==='error');
 if(errors.length)throw Error(errors.map(m=>m.lineNum+' '+m.message).join('\n'));
 return module;
}
export async function tracer({device,source,uniform,format,geometry,meshes,canvas,context,scene}){
 const ids=scene.objects.map((obj,i)=>obj.constant||obj.name==='b_lightbulb_0'?-1:i).filter(i=>i>=0);
 const maps=ids.flatMap(i=>meshes[i].maps);
 const declarations=maps.map((_,i)=>'@group(0) @binding('+(8+i)+') var map'+i+':texture_2d<f32>;').join('\n');
 const cases=meshes.map((_,i)=>{
    const obj=scene.objects[i];
    if(obj.constant){
        const v=obj.constant;
        return 'case '+i+':{return Surface(vec4f('+[...v.slice(0,3),obj.rough]+'),vec4f('+[...v.slice(3),obj.metal]+'),vec4f(0.5,0.5,1,0));}';
    }
    const slot=ids.indexOf(obj.name==='b_lightbulb_0'?i+1:i);
    const t=j=>'textureSampleLevel(map'+(3*slot+j)+',filt,p,0)';
    return (i===ids[0]?'default':'case '+i)+':{return Surface('+t(0)+','+t(1)+','+t(2)+');}';
 }).join('\n');
 const shader=(await (await getFile('path.wgsl?v=filter1')).text()).replace('// MATERIALS',declarations+
    '\nfn sampleMat(id:u32,p:vec2f)->Surface{switch id{'+cases+'}}');
 const module=await compile(device,source+shader.replace('const blender=false;', 'const blender='+(scene.key==='Blender')+';'));
 const compute=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'trace'}});
 const display=await device.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'screen'},fragment:{module,entryPoint:'show',targets:[{format}]}});
 const data=await unzip(scene.folder+'paths');
 let offset=0;
 const buffers=Array.from({length:3},()=>{
    const size=new DataView(data).getUint32(offset,true);offset+=4;
    const buffer=geometry(new Uint8Array(data,offset,size),GPUBufferUsage.STORAGE);offset+=size;
    return {buffer};
 });
 const side=scene.side;
 const pixels={buffer:device.createBuffer({size:side*side*32,usage:GPUBufferUsage.STORAGE})};
 const params={buffer:device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})};
 const filter=device.createSampler({addressModeU:'repeat',addressModeV:'repeat',minFilter:'linear',magFilter:'linear'});
 const resources=[{buffer:uniform},...buffers,pixels,params,filter,pixels,...maps];
 const bindings=(pipeline,ids)=>device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:ids.map(binding=>({binding,resource:resources[binding]}))});
 const cg=bindings(compute,resources.map((_,i)=>i).filter(i=>i!==7));
 // Display parameters are independent of the tile offset used for tracing.
 const displayParams={buffer:device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})};
 const dg=device.createBindGroup({layout:display.getBindGroupLayout(0),entries:[
    {binding:0,resource:resources[0]},{binding:5,resource:displayParams},{binding:7,resource:pixels}
 ]});
 let filtered=false,lastSample=-1;
 function present(){
    if(lastSample<0)return;
    device.queue.writeBuffer(displayParams.buffer,0,new Uint32Array([side,lastSample,canvas.width,Number(filtered)]));
    const encoder=device.createCommandEncoder();
    const pass=encoder.beginRenderPass({colorAttachments:[{view:context.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store'}]});
    pass.setPipeline(display);pass.setBindGroup(0,dg);pass.draw(3);pass.end();
    device.queue.submit([encoder.finish()]);
 }
 trace.setDenoise=value=>{
    filtered=value;
    present();
 };
 let rows=scene.mobile?32:side;
 return trace;
 async function trace(sample,changed){
    const started=performance.now();
    const width=Math.max(2*side,Math.round(side*canvas.clientWidth/canvas.clientHeight));
    if(canvas.width!==width||canvas.height!==side){canvas.width=width;canvas.height=side;}
    lastSample=-1;
    for(let y=0;y<side;y+=rows){
    if(changed())return;
    device.queue.writeBuffer(params.buffer,0,new Uint32Array([side,sample,width,y]));
    const encoder=device.createCommandEncoder();
    const c=encoder.beginComputePass();
    c.setPipeline(compute);c.setBindGroup(0,cg);c.dispatchWorkgroups(side/8,Math.min(rows,side-y)/8);c.end();
    if(y+rows<side){
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
        continue;
    }
    device.queue.submit([encoder.finish()]);
    lastSample=sample;
    present();
    await device.queue.onSubmittedWorkDone();
    }
    if(scene.mobile){
        const elapsed=performance.now()-started;
        if(elapsed>200)rows=Math.max(8,rows/2);
        else if(elapsed<45)rows=Math.min(128,rows*2);
    }
 };
}

