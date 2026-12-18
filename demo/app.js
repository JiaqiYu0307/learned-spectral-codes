import {createRenderer,getFile,subtract} from './renderer.js?v=filter1';

const $ = id => document.getElementById(id);
const view = $('view');
const popup = $('reference');
const clamp = (v,lo,hi) => Math.max(lo,Math.min(hi,v));
const state = {preset:0,gains:[1,1,1],ev:0};
// iPadOS can report a Mac desktop identity. A touchscreen alone does not
// identify a phone, and resizing a desktop window must not change its tier.
const mobile=navigator.userAgentData?.mobile===true||
    /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|Silk\//i.test(navigator.userAgent)||
    (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const low=mobile&&(navigator.deviceMemory<=4||navigator.hardwareConcurrency<=4);
const defaultLimit=low?128:256;
let limit=defaultLimit;
const quality=$('quality');
const levels=mobile?[defaultLimit/2,defaultLimit,defaultLimit*2]:[256,512,1024,2048];
levels.forEach((n,i)=>{
    const label=mobile?['Low','Medium','High'][i]+' · '+n:n+' spp';
    quality.add(new Option(label,String(n),n===limit,n===limit));
});
quality.onchange=()=>{
    limit=Number(quality.value);
    $('sampleLimit').textContent=limit;
    if(!render)return;
    updateProgress();
    if(sample<limit)schedule();
};
function updateProgress(){
    const count=sample>limit?sample:sample+' / '+limit;
    $('live').textContent='PT · '+count+' spp';
}
const denoise=$('denoise');
let filtered=mobile;
denoise.setAttribute('aria-pressed',filtered);
denoise.onclick=()=>{
    filtered=!filtered;
    denoise.setAttribute('aria-pressed',filtered);
    render?.setDenoise(filtered);
};
const keys = new Set();
const sliders = [];
let scene, render, yaw, pitch, distance, drag, frame, lastTime;
function status(message) {
    $('loading').hidden=false;
    $('loading').textContent=message;
    $('live').classList.remove('ready');
}

let sample=0, busy=false, generation=0;
function requestDraw() {
    generation++;
    sample=0;
    schedule();
}
function schedule() {
    if(busy||document.hidden)return;
    if (!frame && render) frame=requestAnimationFrame(draw);
}
function draw(time) {
    frame=0;
    if(!render||sample>=limit)return;
    const dt=Math.min((time-(lastTime??time))/1000,0.04);
    lastTime=time;
    const forward=Number(keys.has('w'))-Number(keys.has('s'));
    const right=Number(keys.has('d'))-Number(keys.has('a'));
    const speed=dt*65*scene.scale/Math.max(1,Math.hypot(forward,right));
    state.target[0]+=speed*(forward*Math.cos(yaw)-right*Math.sin(yaw));
    state.target[1]+=speed*(forward*Math.sin(yaw)+right*Math.cos(yaw));
    const direction=[Math.cos(pitch)*Math.cos(yaw),Math.cos(pitch)*Math.sin(yaw),Math.sin(pitch)];
    state.eye=state.target.map((x,i)=>x-distance*direction[i]);
    busy=true;
    const version=generation;
    const active=render;
    render(state,sample,()=>version!==generation||document.hidden).then(()=>{
        busy=false;
        if(document.hidden)return;
        if(version!==generation||keys.size){requestDraw();return;}
        sample++;
        updateProgress();
        if(sample<limit)schedule();
    }).catch(error=>{busy=false;if(active===render)status(error.message);else schedule();});
}
function resetCamera() {
    state.target=[...scene.target];
    const d=subtract(scene.target,scene.eye);
    distance=Math.hypot(...d);
    yaw=Math.atan2(d[1],d[0]);
    pitch=Math.asin(d[2]/distance);
    requestDraw();
}
function setupCamera() {
    resetCamera();
    view.onpointerdown=e=>{
        view.setPointerCapture(e.pointerId);
        drag={x:e.clientX,y:e.clientY,yaw,pitch};
    };
    view.onlostpointercapture=()=>drag=null;
    view.onpointermove=e=>{
        if (!drag) return;
        yaw=drag.yaw-(e.clientX-drag.x)*0.005;
        const lowerLimit=Math.asin(Math.min(1,18*scene.scale/distance));
        pitch=clamp(drag.pitch+(e.clientY-drag.y)*0.004,-1.18,lowerLimit);
        requestDraw();
    };
    view.onwheel=e=>{
        e.preventDefault();
        distance=clamp(distance*Math.exp(clamp(e.deltaY,-160,160)*0.0015),45*scene.scale,Math.max(310*scene.scale,scene.initial*1.6));
        pitch=Math.min(pitch,Math.asin(18*scene.scale/distance));
        requestDraw();
    };
    $('reset').onclick=resetCamera;
    window.onkeydown=e=>{
        if (e.target===quality && /^[wasdlrk]$/i.test(e.key) && !e.ctrlKey && !e.metaKey) e.preventDefault();
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const key=e.key.toLowerCase();
        if (['w','a','s','d'].includes(key)) {
            keys.add(key);
            requestDraw();
        }
        if(e.repeat) return;
        if(key==='f8'){e.preventDefault();sceneButtons[(current+1)%3].click();}

        if(key==='l') selectPreset((state.preset+1)%scene.presets.length);
        if(key==='r') resetCamera();
        if(key==='k' || (key==='escape' && !popup.hidden)) toggleReference();
    };
    window.onkeyup=e=>keys.delete(e.key.toLowerCase());
    window.onblur=()=>keys.clear();
}

function plot(canvas, samples, gain) {
    const ctx=canvas.getContext('2d');
    const w=canvas.width=Math.round(canvas.clientWidth*devicePixelRatio);
    const h=canvas.height=Math.round(canvas.clientHeight*devicePixelRatio);
    const gradient=ctx.createLinearGradient(0,0,w,0);
    ['#a076ff','#668bff','#51d2f5','#64e2a6','#c5e385','#ffd36a','#ff9a6a','#f47586','#be607c']
        .forEach((c,i)=>gradient.addColorStop(i/8,c));
    ctx.strokeStyle='#323741';
    ctx.lineWidth=1;
    for (let i=1;i<=3;i++) {
        ctx.beginPath();
        ctx.moveTo(0,h*i/3-1);
        ctx.lineTo(w,h*i/3-1);
        ctx.stroke();
    }
    function line(scale,color,width,fill) {
        ctx.beginPath();
        samples.forEach((p,i)=>ctx.lineTo(w*i/(samples.length-1),h-2-p*scale*(h-5)/3));
        ctx.strokeStyle=color;
        ctx.lineWidth=width*devicePixelRatio;
        ctx.stroke();
        if(fill) {
            ctx.lineTo(w,h);
            ctx.lineTo(0,h);
            ctx.fillStyle=gradient;
            ctx.globalAlpha=0.16;
            ctx.fill();
            ctx.globalAlpha=1;
        }
    }
    line(1,'#797e89',1,false);
    line(gain,gradient,1.7,true);
}

function refreshControls(redraw=true) {
    const preset=scene.presets[state.preset];
    sliders.forEach(({input,output,chart,id},i)=>{
        const value=i===3?state.ev:state.gains[i];
        input.value=value;
        input.style.setProperty('--level',100*(value-Number(input.min))/(input.max-input.min)+'%');
        if (chart) {
            id.textContent='#'+preset.ids[i];
            output.textContent=value.toFixed(2)+'×';
            plot(chart,preset.spd[i],value);
        } else output.textContent=(value>0?'+':'')+value.toFixed(2)+' EV';
    });
    if(redraw)requestDraw();
}
function selectPreset(index) {
    state.preset=index;
    [...$('presets').children].forEach((button,i)=>button.setAttribute('aria-pressed',i===index));
    if(!popup.hidden) updateReference();
    refreshControls();
}
function setupControls() {
    scene.presets.forEach((preset,i)=>{
        const button=document.createElement('button');
        button.textContent=preset.name;
        button.onclick=()=>selectPreset(i);
        $('presets').append(button);
    });
    for (let i=0;i<4;i++) {
        const lamp=i<3;
        const name=lamp?'Light '+(i+1):'Exposure';
        const control=document.createElement('div');
        control.className='control';
        control.innerHTML='<div class="control-title">'+name+' <small></small><output></output></div>'+
            (lamp?'<canvas class="plot" title="Spectral power · grey at 1× · range 0–3"></canvas>':
            '<button id="neutral">Reset lighting</button>')+
            '<div class="axis">'+(lamp?'<span>'+scene.wavelengths[0]+'</span><span>'+scene.wavelengths[1]+' nm</span>':'<span>−3</span><span>0</span><span>+3</span>')+
            '</div><input type="range" step="0.01" max="3" aria-label="'+name+'">';
        const input=control.querySelector('input');
        input.min=lamp?0:-3;
        input.oninput=()=>{
            if(lamp) state.gains[i]=Number(input.value);
            else state.ev=Number(input.value);
            refreshControls();
        };
        sliders.push({input,output:control.querySelector('output'),chart:control.querySelector('canvas'),id:control.querySelector('small')});
        $('controls').append(control);
    }
    $('neutral').onclick=()=>{
        state.gains.fill(1);
        state.ev=0;
        refreshControls();
    };
    selectPreset(0);
}
let ticket=0;
async function updateReference() {
    const id=++ticket, image=$('refImage'), label=$('refName');
    const name='UE5 PT'+' · '+scene.presets[state.preset].name+' · Defaults';
    label.textContent='Loading · '+name;
    image.style.visibility='hidden';
    try{
        const url=scene.folder+'gt'+state.preset+'.png';
        if(ticket!==id)return;
        image.src=url;
        await image.decode();
        if(ticket===id){label.textContent=name;image.style.visibility='visible';}
    }catch(e){if(ticket===id)label.textContent=e.message;}
}
function positionPopup(x,y) {
    popup.style.left=clamp(x,0,innerWidth-popup.offsetWidth)+'px';
    popup.style.top=clamp(y,0,innerHeight-popup.offsetHeight)+'px';
}
function centerPopup() {
    popup.style.width=Math.min(innerWidth-16,innerHeight-160,Math.max(320,view.clientHeight*0.8))+'px';
    positionPopup((innerWidth-popup.offsetWidth)/2,(innerHeight-popup.offsetHeight)/2);
}
function toggleReference() {
    if(!scene||$('gt').disabled)return;
    popup.hidden=!popup.hidden;
    $('gt').setAttribute('aria-pressed',!popup.hidden);
    if (!popup.hidden) {
        updateReference();
        centerPopup();
    }
}
function resize() {
    view.style.height=(view.clientWidth-16)/2+'px';
    if(!popup.hidden) centerPopup();
    refreshControls(false);
}
const sceneButtons=[...$('scenes').children];
let current=-1;
const observer=new ResizeObserver(resize);
sceneButtons.forEach((button,i)=>button.onclick=()=>{if(i!==current)start(i).catch(failed);});
function failed(error){
    status(error.message);
    $('live').textContent='Offline reference';
    current=-1;
    sceneButtons.forEach(b=>b.disabled=false);
}
async function start(index) {
    const show=!popup.hidden;
    ticket++;
    popup.hidden=true;
    $('gt').setAttribute('aria-pressed',false);
    $('refImage').removeAttribute('src');
    sceneButtons.forEach((b,i)=>{b.disabled=true;b.setAttribute('aria-pressed',i===index);});
    current=index;
    status('Loading '+sceneButtons[index].textContent+'…');
    $('gt').disabled=true;

    $('live').textContent='WebGPU';
    generation++;
    cancelAnimationFrame(frame);frame=0;
    observer.disconnect();
    keys.clear();drag=null;
    state.ev=0;state.gains.fill(1);
    const prev=render;
    render=null;
    prev?.dispose();
    sliders.length=0;
    $('controls').replaceChildren();$('presets').replaceChildren();
    const folder=['assets/Blender/','assets/','assets/Maya/'][index];
    scene=await (await getFile(folder+'scene.json?v=filter1')).json();
    scene.folder=folder;
    scene.mobile=mobile;
    scene.side=mobile?(low?256:512):1024;
    $('sampleLimit').textContent=limit;
    scene.scale=[3.6,1,0.22][index];
    if(index!==1)scene.target=scene.eye.map((x,i)=>x+[720,200,44][index]*(scene.target[i]-x)/300);
    scene.initial=Math.hypot(...subtract(scene.target,scene.eye));
    setupControls();
    setupCamera();
    $('gt').onclick=$('close').onclick=toggleReference;
    $('handle').onpointerdown=e=>{
        if(e.target===$('close')) return;
        const x=e.clientX-popup.offsetLeft,y=e.clientY-popup.offsetTop;
        $('handle').setPointerCapture(e.pointerId);
        $('handle').onpointermove=move=>positionPopup(move.clientX-x,move.clientY-y);
        $('handle').onlostpointercapture=()=>$('handle').onpointermove=null;
    };
    $('full').onclick=()=>document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen();
    resize();
    observer.observe(document.querySelector('main'));
    window.addEventListener('resize',resize);
    $('gt').disabled=false;
    render=await createRenderer(view,scene,status);
    render.setDenoise(filtered);
    $('live').textContent='PT · 0 / '+limit+' spp';
    sceneButtons.forEach(b=>b.disabled=false);
    $('loading').hidden=true;

    if(show)toggleReference();
    $('live').classList.add('ready');
    requestDraw();
}
document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&busy){generation++;sample=0;}
    if(!document.hidden&&sample<limit)schedule();
});
start(0).catch(failed);
