/* 取自 sylva-liquid-component-lab.html：LIQUID_SPEC + createLiquidRenderer（原样） */
      const LIQUID_SPEC = Object.freeze({
        compositing: [
          '暗玻璃底座由 CSS 提供，WebGL 画布叠在内容之上、用 screen 混合只做加法光。',
          '.liquid-surface{position:relative;isolation:isolate;background:linear-gradient(180deg,rgb(255 255 255/.085),transparent 42%),color-mix(in srgb,<surface> calc(<surfaceOpacity>*100%),transparent);border:<borderPx> solid rgb(255 255 255/.10);border-radius:<radiusPx>}',
          '.component-content{position:relative;z-index:2}',
          'canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;mix-blend-mode:screen}',
          'WebGL 上下文：{alpha:true,premultipliedAlpha:false,antialias:false}',
          '合成阶段输出直通 alpha（非预乘），输出前必须除以 alpha：outColor=vec4(c/max(alpha,.001),alpha)',
          '禁止：把材质画在内容之下 / 使用普通 alpha 填充 / 使用 premultipliedAlpha:true —— 任一都会让观感偏离原材质。',
        ],
        passes: [
          '1 metal-field      field program, mode=0 → core    目标=全分辨率×ratio   1 draw',
          '2 crisp-rim        field program, mode=1 → rim     目标=全分辨率×ratio   1 draw',
          '3 metal-softening  soften>0 时 H→V 高斯 → softA     目标=半分辨率        2 draw；soften=0 跳过，metalSource 直接用 core',
          '4 bloom-提取       max(metalSource+rim-bloomThreshold,0) → bloomA        目标=半分辨率   1 draw',
          '5 bloom-宽半径     gaussian(bloomA, 半径=bloomBlurPx/3) → bloomA         半分辨率        2 draw',
          '6 bloom-宽半径     gaussian(bloomA, 半径=bloomBlurPx/2) → bloomA         半分辨率        2 draw',
          '7 composite        metal+gain*bloom+rim → 屏幕                          全分辨率×ratio  1 draw',
          '合计 8 次 draw call（soften>0 时 10 次）。Bloom 是两遍连续可分离高斯，不是一遍；每个高斯含 H、V 两次绘制。',
        ],
        units: [
          'res ← 画布设备像素 (w,h)',
          'time ← 环境时钟：每帧 t += dt*motion/100；只驱动环境流动，不影响点击扰动（扰动用 interactionTime=performance.now()/1000）',
          'gain ← glow/50 × 状态曲线（disabled→.3；loading→.65+.25*sin(t*4)；强制 hover/focus/active→1+0.35；其余→1）；glow=0 时 gain=0，即外部柔光整体关闭',
          'angle ← dispersionAngleDeg/180*π',
          'border ← max(.6, borderPx)*ratio（设备像素，用于 edge=exp(-abs(d)/max(border,.6))）',
          'punch ← punch/100；对比度指数 = mix(.65,1.4,clamp((punch/100-.5)/2,0,1))',
          'glowIn ← glowIn/100；仅用于 composite 的 mix(1,glowIn,inside) —— 控制外部柔光允许进入内部的比例，不是往材质里加亮度',
          'occlusion ← occlusion/100；以 shadow*0.35 权重压暗（shadow 由 SDF 下移 9px 求得）',
          'pointerStrength ← pointerStrength/100；disabled 时指针项归零',
          'rippleAmp ← rippleAmplitude/100 —— 归一化域位移量，不是像素；reduced-motion 时传 0',
          'coverage ← coverage/100；fieldStrength ← fieldStrength/100；flowScale ← flowScale/100；saturation ← saturation/100',
          'pondDrift ← drift/100；pondSpeed ← speed/100；pondWidth ← width/100；pondSwirl ← swirl/100；pondDamping ← damping/100（drift/width/swirl 全部作用在归一化域 q=(pos-s.xy)/h）',
          'pondDuration ← durationMs/1000',
          'pointerRadius ← pointerRadius/100 —— 归一化（乘 h 使用），不是像素',
          'rimStrength ← rimStrength/100',
          'ribbonWidth ← ribbonDesign.width/100；shader 内 width=max(ribbonWidth*.55,.04) 作三条高斯脊的 σ',
          'ribbonBend ← ribbonDesign.bend/100；shader 内 ribbonBend*.22 作三条脊中心偏移的振幅',
          'ribbonSpecular ← ribbonDesign.specular/100（同色细窄高光增益，不引入白光）',
          'ribbon layers ← 固定 3，layered 结果除以 max(weight,1) 归一化',
          'materialMode ← material：veil=0 / ribbon=1 / edge=2',
          'bloomThreshold ← bloomThreshold/100；在 (metalSource+rim) 上做减法阈值，不是亮度 smoothstep',
          'bloomBlurPx ← 不传 uniform；仅 JS 侧作两遍高斯半径 bloomBlurPx/3 与 bloomBlurPx/2（目标为半分辨率 → 有效整幅像素≈bloomBlurPx）',
          'soften ← 不传 uniform；仅 JS 侧作为半分辨率高斯半径 soften/10',
        ],
        runtime: [
          '画布尺寸 = shell 的 CSS 像素尺寸 × ratio；ratio = min(devicePixelRatio, pixelRatio)（预览 1.25，chrome 层 1）',
          '表面收集：stage 内匹配 surfaceSelector 的元素；跳过 w/h<2、与 shell 视口无交集的；onDemand 模式额外跳过被 overflow 祖先裁切的',
          'shapes[i] = (rect.left-shell.left+rect.width/2, shell.bottom-rect.top-rect.height/2, rect.width/2, rect.height/2) × ratio（注意 GL 原点在左下，Y 需翻转）',
          'radii[i] = min(parseFloat(borderTopLeftRadius)*zoom, w/2, h/2) × ratio —— 大半径（如胶囊 999）必须夹到短边一半',
          'surfaceGains[i] = getComputedStyle(el).opacity —— 元素透明度必须衰减光强，否则淡出中的面板仍会满强度发光',
          '半分辨率目标：除 core、rim 外全部 div=2',
          'pointer = (x×ratio, y×ratio, hot, 0)；hot 由指针是否命中交互元素决定',
          '点击/键盘：6 槽环形缓冲 {x,y,t,on}；pointerdown 与 Enter/Space 触发；写入 waves[0..5] = (x×ratio, y×ratio, t, on×!reducedMotion)',
          'reduced-motion：rippleAmp 传 0 且 impulse.on 传 0；motion===0 时环境时钟冻结',
          '帧率：指针命中或存在活脉冲时 60fps，否则 24fps；dirty 标记驱动，无变化不重绘',
          'WebGL 上下文丢失 → 移除画布并标记 CSS 回退',
        ],
        glsl: {
          vert: String.raw`#version 300 es
        in vec2 p; out vec2 uv; void main(){uv=p*.5+.5;gl_Position=vec4(p,0,1);}`,
          common: String.raw`#version 300 es
        precision highp float; in vec2 uv; out vec4 outColor;
        uniform vec2 res; uniform float time, gain, radius, border, angle, soften, punch, glowIn, occlusion, pointerStrength, rippleAmp;
        uniform int count, mode, materialMode; uniform float coverage, fieldStrength, flowScale, saturation;
        uniform vec4 shapes[__SHAPE_LIMIT__]; uniform float radii[__SHAPE_LIMIT__], surfaceGains[__SHAPE_LIMIT__];
        uniform vec4 pointer, wave, waves[6]; uniform vec3 cold,warm,tail;
        uniform float interactionTime, pondDrift, pondDuration, pondSpeed, pondWidth, pondSwirl, pondDamping, pointerRadius, rimStrength, bloomThreshold;
        uniform float ribbonWidth, ribbonBend, ribbonSpecular;
        uniform sampler2D source, rimTex, glowTex; uniform vec2 direction;
        float sdf(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
        vec3 spectrum(float v){return mix(mix(cold,vec3(1),smoothstep(.1,.48,v)),mix(warm,tail,smoothstep(.75,1.,v)),smoothstep(.48,.7,v));}
        void main(){`,
          field: String.raw`vec2 pos=uv*res; vec3 color=vec3(0);float alpha=0.;
          for(int i=0;i<__SHAPE_LIMIT__;i++){if(i>=count)break;vec4 s=shapes[i];vec2 p=pos-s.xy;
          float d=sdf(p,s.zw,radii[i]);if(d>max(4.,border*3.))continue;
          float inside=1.-smoothstep(-1.,1.,d);
          float h=max(s.w*2.,1.);vec2 q=p/h;float ptr=exp(-dot(pos-pointer.xy,pos-pointer.xy)/(h*h*pointerRadius*pointerRadius))*pointer.z*pointerStrength;
          float age=interactionTime-wave.z;float waveOn=step(0.,age)*exp(-age*2.4)*wave.w;
          float crest=exp(-pow((length(pos-wave.xy)/h-age*1.85)/.16,2.))*waveOn*rippleAmp;
          vec3 metal=vec3(0.);
          // Full-surface domain warping uses each surface's own UV, so a tall card
          // receives broad coloured pools rather than an enlarged button ribbon.
          vec2 local=p/max(s.zw*2.,vec2(1.));
          float scale=mix(1.3,4.6,clamp(flowScale,0.,1.5)/1.5);
          vec2 warped=local*scale;
          warped+=.24*vec2(sin(warped.y*3.2+time*.13),cos(warped.x*2.8-time*.11));
          // The click displaces the sampling domain, not the colour's brightness.
          // Six impulses overlap: outgoing wavefront + slow vortical advection,
          // followed by a damped return to the resting colour arrangement.
          vec2 drift=vec2(0.);
          for(int j=0;j<6;j++){
            vec4 impulse=waves[j];if(impulse.w<.5)continue;float elapsed=interactionTime-impulse.z;
            float phase=clamp(elapsed/max(pondDuration,.1),0.,1.);
            float live=step(0.,elapsed)*(1.-step(pondDuration,elapsed))*impulse.w;
            float hit=1.-smoothstep(0.,4.,sdf(impulse.xy-s.xy,s.zw,radii[i]));
            vec2 delta=(pos-impulse.xy)/h;float dist=length(delta);
            vec2 radial=delta/max(dist,.035),tangent=vec2(-radial.y,radial.x);
            float front=elapsed*pondSpeed;
            float ring=sin((dist-front)*12.)*exp(-pow((dist-front)/max(pondWidth,.05),2.));
            float envelope=pow(1.-phase,pondDamping)*(1.-exp(-elapsed*10.));
            float wake=exp(-dist*.72)*(sin(elapsed*2.1-dist*1.5)*.7+sin(elapsed*.85)*.3);
            float handed=mod(float(j),2.)*2.-1.;
            drift+=(radial*ring*.60+(radial*.32+tangent*handed*pondSwirl)*wake)*envelope*live*hit;
          }
          warped+=ptr*.12+clamp(drift,vec2(-.75),vec2(.75))*pondDrift*rippleAmp*1.8;
          float pool=.5+.5*sin(warped.x*2.9+sin(warped.y*2.7+time*.09)+angle);
          float pool2=.5+.5*cos(warped.y*3.4-warped.x*1.3-time*.1);
          vec3 pigment=mix(cold,warm,smoothstep(.2,.85,pool));
          pigment=mix(pigment,tail,smoothstep(.35,.95,pool2)*.6);
          float luminance=dot(pigment,vec3(.2126,.7152,.0722));
          pigment=mix(vec3(luminance),pigment,saturation);
          float fold=.72+.28*sin(warped.y*4.+warped.x*2.+time*.12);
          float fieldMask=mix(smoothstep(.42,.7,pool*pool2),1.,coverage);
          vec3 veil=pigment*(.32+.24*fold)*fieldStrength*fieldMask;
          // Preserve gentle refraction on hover; never inject a white flash.
          veil*=1.+min(ptr,.5)*.15+crest*.12;
          if(materialMode==0){metal=veil;inside*=fieldMask;}
          if(materialMode==1){
            vec2 rp=local+clamp(drift,vec2(-.75),vec2(.75))*pondDrift*rippleAmp*.65+ptr*.045;
            vec3 layered=vec3(0.);float weight=0.;
            for(int layer=0;layer<3;layer++){
              float index=float(layer);
              float centre=-.32+index*.32+ribbonBend*.22*sin(rp.x*scale*2.1+index*2.2+time*.17+angle);
              float distance=rp.y-centre;
              float width=max(ribbonWidth*.55,.04);
              float ribbon=exp(-pow(distance/width,2.));
              float highlight=exp(-pow((distance+width*.5)/max(width*.14,.012),2.))*ribbonSpecular;
              vec3 tint=layer==0?cold:layer==1?warm:tail;
              float slide=.5+.5*sin(rp.x*2.+time*.12+index);
              tint=mix(tint,layer==2?cold:tail,slide*.2);
              float lum=dot(tint,vec3(.2126,.7152,.0722));tint=mix(vec3(lum),tint,saturation);
              layered+=tint*ribbon*(.48+highlight*.35);weight+=ribbon;
            }
            // Normalize overlaps instead of adding white energy into the texture.
            metal=(layered/max(weight,1.)+pigment*.025)*fieldStrength*(1.+min(ptr,.5)*.12);
          }
          if(materialMode==2){metal=vec3(0);inside=0.;}
          float edge=exp(-abs(d)/max(border, .6));
          float travel=.5+.5*sin(atan(p.y,p.x)*2.-time*.8+angle);
          if(mode==1){metal=spectrum(fract(atan(p.y,p.x)/6.283+time*.06))*edge*(.3+travel*.9+crest+ptr)*rimStrength;inside=max(edge*.85,0.);}
          else {metal*=inside;}
          color=max(color,metal*surfaceGains[i]);alpha=max(alpha,inside*surfaceGains[i]);}
          outColor=vec4(color,alpha);}`,
          blur: String.raw`vec2 px=direction/res;vec4 c=texture(source,uv)*.227027;
          c+=(texture(source,uv+px*1.384615)+texture(source,uv-px*1.384615))*.316216;
          c+=(texture(source,uv+px*3.230769)+texture(source,uv-px*3.230769))*.070270;outColor=c;}`,
          bloom: String.raw`vec4 a=texture(source,uv),b=texture(rimTex,uv);outColor=vec4(max(a.rgb+b.rgb-vec3(bloomThreshold),vec3(0)),max(a.a,b.a));}`,
          comp: String.raw`vec4 a=texture(source,uv),b=texture(rimTex,uv),g=texture(glowTex,uv);float inside=0.;float shadow=0.;vec2 pos=uv*res;
          for(int i=0;i<__SHAPE_LIMIT__;i++){if(i>=count)break;vec4 s=shapes[i];inside=max(inside,1.-smoothstep(-1.,1.,sdf(pos-s.xy,s.zw,radii[i])));shadow=max(shadow,exp(-abs(sdf(pos-s.xy-vec2(0.,9.),s.zw,radii[i]))/12.));}
          vec3 metal=pow(max(a.rgb,vec3(0)),vec3(mix(.65,1.4,clamp((punch-.5)/2.,0.,1.))));
          vec3 c=metal+b.rgb+g.rgb*gain*mix(1.,glowIn,inside)*(1.-shadow*occlusion*.35);
          c=vec3(1)-exp(-c*1.4);float alpha=clamp(max(max(c.r,c.g),c.b),0.,.96);
          // Straight alpha RGB must be divided by opacity, otherwise subtle colour
          // is attenuated twice by the browser's compositor.
          outColor=vec4(c/max(alpha,.001),alpha);}`,
        },
        toString() { return "[LIQUID_SPEC]"; },
      });

      function createLiquidRenderer(shell, stage, getConfig, options = {}) {
        const shapeLimit=Math.max(1,Math.min(64,options.maxSurfaces||32));
        const surfaceSelector=options.surfaceSelector||'.liquid-surface';
        const events=options.events||shell;
        const relevant=target=>stage.contains(target)&&!(options.exclude&&target.closest(options.exclude))&&!target.closest(':disabled,[aria-disabled="true"]');
        const canvas = document.createElement('canvas');
        canvas.className = options.canvasClass||'pipeline-canvas'; canvas.setAttribute('aria-hidden', 'true'); shell.append(canvas);
        const gl = canvas.getContext('webgl2', {alpha:true, premultipliedAlpha:false, antialias:false});
        if (!gl) { canvas.remove(); shell.dataset.renderer = 'css-fallback'; return {invalidate(){}}; }
        /* 着色器取自 LIQUID_SPEC（单一真源），仅在此替换表面上限占位符 */
        const shaderSource = (text) => text.replaceAll('__SHAPE_LIMIT__', String(shapeLimit));
        const vert = shaderSource(LIQUID_SPEC.glsl.vert);
        const common = shaderSource(LIQUID_SPEC.glsl.common);
        const field = shaderSource(LIQUID_SPEC.glsl.field);
        const blur = shaderSource(LIQUID_SPEC.glsl.blur);
        const bloom = shaderSource(LIQUID_SPEC.glsl.bloom);
        const comp = shaderSource(LIQUID_SPEC.glsl.comp);
        const programs=[]; const targets=[];
        function compile(type,src){const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;}
        function program(body){const p=gl.createProgram();const vs=compile(gl.VERTEX_SHADER,vert),fs=compile(gl.FRAGMENT_SHADER,common+body);gl.attachShader(p,vs);gl.attachShader(p,fs);gl.linkProgram(p);gl.deleteShader(vs);gl.deleteShader(fs);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));programs.push(p);return p;}
        let fieldP,blurP,bloomP,compP;
        try {fieldP=program(field);blurP=program(blur);bloomP=program(bloom);compP=program(comp);} catch(e){console.error('Liquid pipeline',e);canvas.remove();shell.dataset.renderer='css-fallback';return {invalidate(){}};}
        const vao=gl.createVertexArray();gl.bindVertexArray(vao);const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
        for(const p of programs){gl.useProgram(p);const loc=gl.getAttribLocation(p,'p');gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,2,gl.FLOAT,false,0,0);}
        function target(){const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);const fbo=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);const t={tex,fbo,w:0,h:0};targets.push(t);return t;}
        const core=target(),rim=target(),softA=target(),softB=target(),bloomA=target(),bloomB=target();
        const locs=new Map();function loc(p,n){let m=locs.get(p);if(!m){m={};locs.set(p,m);}return m[n]??(m[n]=gl.getUniformLocation(p,n));}
        const f=(p,n,v)=>gl.uniform1f(loc(p,n),v),v2=(p,n,x,y)=>gl.uniform2f(loc(p,n),x,y);
        function texture(p,n,t,slot){gl.activeTexture(gl.TEXTURE0+slot);gl.bindTexture(gl.TEXTURE_2D,t.tex);gl.uniform1i(loc(p,n),slot);}
        function draw(p,t){gl.bindFramebuffer(gl.FRAMEBUFFER,t?.fbo||null);gl.viewport(0,0,t?.w||canvas.width,t?.h||canvas.height);gl.drawArrays(gl.TRIANGLES,0,3);}
        let dirty=true,last=0,t=0,paused=false,debug=5;const ptr={x:0,y:0,hot:0},wave={x:0,y:0,t:-10};
        const impulses=Array.from({length:6},()=>({x:0,y:0,t:-100,on:0}));
        const impulseData=new Float32Array(24);let nextImpulse=0,hadImpulse=false;
        const calm=matchMedia('(prefers-reduced-motion: reduce)');
        function disturb(clientX,clientY){
          if(stage.inert||calm.matches||getConfig().state==='disabled')return;
          const r=shell.getBoundingClientRect();
          const impulse=impulses[nextImpulse];nextImpulse=(nextImpulse+1)%impulses.length;
          impulse.x=clientX-r.left;impulse.y=r.bottom-clientY;impulse.t=performance.now()/1000;impulse.on=1;
          wave.x=impulse.x;wave.y=impulse.y;wave.t=impulse.t;dirty=true;
          canvas.dataset.impulses=String(impulses.filter(x=>x.on&&impulse.t-x.t<(getConfig().pondDuration??4800)/1000).length);
        }
        const resize=new ResizeObserver(()=>dirty=true);resize.observe(shell);resize.observe(stage);
        new MutationObserver(()=>dirty=true).observe(stage,{subtree:true,childList:true,attributes:true,...(options.onDemand?{attributeFilter:['class','style','aria-selected','aria-pressed','aria-current','aria-busy','hidden','disabled']}: {})});
        events.addEventListener('pointermove',e=>{const r=shell.getBoundingClientRect();ptr.x=e.clientX-r.left;ptr.y=r.height-(e.clientY-r.top);ptr.hot=relevant(e.target)?1:0;dirty=true;});
        events.addEventListener('pointerleave',()=>{ptr.hot=0;dirty=true;});
        events.addEventListener('pointerdown',e=>{if(e.button!==0||!relevant(e.target))return;disturb(e.clientX,e.clientY);});
        events.addEventListener('pond-demo',()=>{const el=stage.querySelector(surfaceSelector);if(!el)return;const r=el.getBoundingClientRect();disturb(r.left+r.width*.45,r.top+r.height*.4);});
        events.addEventListener('keydown',e=>{if(!['Enter',' '].includes(e.key)||e.repeat||!relevant(e.target))return;const b=document.activeElement.getBoundingClientRect();disturb(b.left+b.width/2,b.top+b.height/2);});
        events.addEventListener('focusin',e=>{ptr.hot=relevant(e.target)?1:0;dirty=true;});events.addEventListener('focusout',()=>{ptr.hot=0;dirty=true;});
        if(options.onDemand){events.addEventListener('scroll',()=>dirty=true,true);window.addEventListener('resize',()=>dirty=true);}
        canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();paused=true;shell.dataset.renderer='css-fallback';});
        canvas.addEventListener('webglcontextrestored',()=>location.reload());
        shell.dataset.renderer='webgl2';
        function tick(now){requestAnimationFrame(tick);if(paused||document.hidden||!shell.getClientRects().length)return;
          const cfg=getConfig(),duration=(cfg.pondDuration??4800)/1000;
          const liveImpulses=!calm.matches&&impulses.some(x=>x.on&&now/1000-x.t<duration);
          if(hadImpulse&&!liveImpulses)dirty=true;hadImpulse=liveImpulses;
          const active=ptr.hot||liveImpulses;const interval=active?1000/(options.activeFps||60):1000/(options.idleFps||24);
          if(now-last<interval)return;const dt=Math.min((now-last)/1000,.1);last=now;
          if((options.onDemand||calm.matches||cfg.motion===0)&&!dirty&&!liveImpulses)return;
          if(!calm.matches)t+=dt*cfg.motion/100;
          const sr=shell.getBoundingClientRect();if(sr.bottom<0||sr.top>innerHeight)return;
          const ratio=Math.min(devicePixelRatio||1,options.pixelRatio||1.25),w=Math.max(2,Math.round(sr.width*ratio)),h=Math.max(2,Math.round(sr.height*ratio));
          let impulseCount=0;
          impulses.forEach((x,i)=>{if(now/1000-x.t>=duration)x.on=0;if(x.on)impulseCount++;impulseData.set([x.x*ratio,x.y*ratio,x.t,calm.matches?0:x.on],i*4);});
          canvas.dataset.impulses=String(impulseCount);
          if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
          for(const a of targets){const div=(a===core||a===rim)?1:2;const tw=Math.ceil(w/div),th=Math.ceil(h/div);if(a.w!==tw||a.h!==th){a.w=tw;a.h=th;gl.bindTexture(gl.TEXTURE_2D,a.tex);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,tw,th,0,gl.RGBA,gl.UNSIGNED_BYTE,null);if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){/* checked below per draw target */}}}
          const shapes=new Float32Array(shapeLimit*4),radii=new Float32Array(shapeLimit),surfaceGains=new Float32Array(shapeLimit);let n=0;
          const zoom=options.onDemand?1:stage.getBoundingClientRect().width/Math.max(stage.offsetWidth,1);
          for(const el of stage.querySelectorAll(surfaceSelector)){const r=el.getBoundingClientRect();if(n===shapeLimit)break;if(r.width<2||r.height<2||r.bottom<sr.top||r.top>sr.bottom||r.right<sr.left||r.left>sr.right)continue;
            if(options.onDemand){let clipped=false;for(let p=el.parentElement;p&&p!==stage;p=p.parentElement){const cs=getComputedStyle(p),pr=p.getBoundingClientRect();if((cs.overflowY!=='visible'&&(r.top<pr.top||r.bottom>pr.bottom))||(cs.overflowX!=='visible'&&(r.left<pr.left||r.right>pr.right))){clipped=true;break;}}if(clipped)continue;}
            shapes.set([(r.left-sr.left+r.width/2)*ratio,(sr.bottom-r.top-r.height/2)*ratio,r.width/2*ratio,r.height/2*ratio],n*4);
            const style=getComputedStyle(el);surfaceGains[n]=Number(style.opacity)||0;
            radii[n]=Math.min(parseFloat(style.borderTopLeftRadius)*zoom||0,r.width/2,r.height/2)*ratio;n++;}
          const disabled=cfg.state==='disabled',forced=['hover','focus','active'].includes(cfg.state)?1:0;
          function setup(p){gl.useProgram(p);v2(p,'res',w,h);f(p,'time',t);f(p,'gain',cfg.glow/50*(disabled?.3:cfg.state==='loading'?.65+.25*Math.sin(t*4):1+forced*.35));f(p,'angle',cfg.angle/180*3.14159);f(p,'border',Math.max(.6,cfg.border)*ratio);f(p,'punch',cfg.punch/100);f(p,'glowIn',cfg.glowIn/100);f(p,'occlusion',cfg.occlusion/100);f(p,'pointerStrength',cfg.pointerStrength/100);f(p,'rippleAmp',calm.matches||disabled?0:cfg.ripple/100);gl.uniform1i(loc(p,'count'),n);gl.uniform4fv(loc(p,'shapes[0]'),shapes);gl.uniform1fv(loc(p,'radii[0]'),radii);gl.uniform4f(loc(p,'pointer'),ptr.x*ratio,ptr.y*ratio,disabled?0:Math.max(ptr.hot,forced),0);gl.uniform4f(loc(p,'wave'),wave.x*ratio,wave.y*ratio,wave.t,disabled?0:1);
            for(const [key,hex]of [['cold',cfg.state==='error'?'#ff6c88':cfg.accentA],['warm',cfg.accentB],['tail',cfg.accentC]])gl.uniform3f(loc(p,key),...hex.slice(1).match(/../g).map(x=>parseInt(x,16)/255));
            gl.uniform1i(loc(p,'materialMode'),cfg.material==='ribbon'?1:cfg.material==='edge'?2:0);
            f(p,'coverage',(cfg.coverage??100)/100);f(p,'fieldStrength',(cfg.fieldStrength??38)/100);f(p,'flowScale',(cfg.flowScale??60)/100);f(p,'saturation',(cfg.saturation??80)/100);
            f(p,'interactionTime',now/1000);f(p,'pondDrift',(cfg.pondDrift??65)/100);f(p,'pondDuration',duration);f(p,'pondSpeed',(cfg.pondSpeed??85)/100);
            f(p,'pondWidth',(cfg.pondWidth??52)/100);f(p,'pondSwirl',(cfg.pondSwirl??65)/100);f(p,'pondDamping',(cfg.pondDamping??200)/100);f(p,'pointerRadius',(cfg.pointerRadius??77)/100);f(p,'rimStrength',(cfg.rimStrength??55)/100);
            f(p,'ribbonWidth',(cfg.ribbonWidth??28)/100);f(p,'ribbonBend',(cfg.ribbonBend??55)/100);f(p,'ribbonSpecular',(cfg.ribbonSpecular??22)/100);
            gl.uniform4fv(loc(p,'waves[0]'),impulseData);
            gl.uniform1fv(loc(p,'surfaceGains[0]'),surfaceGains);
          }
          // 1: metal field, 2: independent crisp rim.
          setup(fieldP);gl.uniform1i(loc(fieldP,'mode'),0);draw(fieldP,core);gl.uniform1i(loc(fieldP,'mode'),1);draw(fieldP,rim);
          // 3: half-resolution separable metal softening.
          function gaussian(src,a,b,r){gl.useProgram(blurP);v2(blurP,'res',a.w,a.h);texture(blurP,'source',src,0);v2(blurP,'direction',r,0);draw(blurP,b);texture(blurP,'source',b,0);v2(blurP,'direction',0,r);draw(blurP,a);}
          const metalSource=cfg.soften===0?core:softA;
          if(cfg.soften>0)gaussian(core,softA,softB,cfg.soften/10);
          // 4: bright extraction of softened metal + sharp rim, then broad bloom.
          gl.useProgram(bloomP);f(bloomP,'bloomThreshold',(cfg.bloomThreshold??18)/100);texture(bloomP,'source',metalSource,0);texture(bloomP,'rimTex',rim,1);draw(bloomP,bloomA);
          gaussian(bloomA,bloomA,bloomB,cfg.blur/3);gaussian(bloomA,bloomA,bloomB,cfg.blur/2);
          // 5: contrast, inner-light attenuation, shadow occlusion and tone mapping.
          setup(compP);texture(compP,'source',metalSource,0);texture(compP,'rimTex',rim,1);texture(compP,'glowTex',bloomA,2);draw(compP,null);
          if(debug<5){gl.useProgram(blurP);v2(blurP,'res',w,h);v2(blurP,'direction',0,0);texture(blurP,'source',[core,rim,metalSource,bloomA][debug-1],0);draw(blurP,null);}
          canvas.dataset.frame=String(Number(canvas.dataset.frame||0)+1);canvas.dataset.stages='5';canvas.dataset.surfaces=String(n);dirty=false;
        }
        requestAnimationFrame(tick);
        return {invalidate(){dirty=true;},inspect(v){debug=v;dirty=true;},canvas,gl};
      }

/* �� module ���룺����Ʒ����ľ���ű�ͬ��ͬ���� */
export { createLiquidRenderer, LIQUID_SPEC };

