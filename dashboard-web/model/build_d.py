"""Come Back Home 벨트(시안 D 계열). blender -b -P model/build_d.py
원본: dashboard-concepts/model/build_def.py. 제어부 위치·두께와 노드 이름만 바꿨다.
좌표와 방향 규칙은 build.py와 같다(앞=+Y, 오른쪽=+X, 위에서 볼 때 시계방향). 치수는 추정이다.
D: 니트 띠 + 원형 렌즈 모터, E: 고무 띠 + 띠를 감싸는 클립, F: 나일론 띠 + 얇은 알루미늄 사각 모터"""
import bpy, bmesh, math, sys
import numpy as np
from pathlib import Path
V='D'; ROOT=Path(__file__).resolve().parent.parent; mm=.001
bpy.ops.wm.read_factory_settings(use_empty=True)
MAT={}
def mat(n,c=(.5,.5,.5)):
    if n not in MAT: m=bpy.data.materials.new(n); m.use_nodes=True; MAT[n]=m
    return MAT[n]
WH,WT={'D':(40,3.4),'E':(34,2.8),'F':(38,2.6)}[V]; Z0=(WH/2+.3)*mm
class Curve:
    cone=0
    def __init__(self):
        t=np.linspace(0,2*np.pi,4001); e=2/2.15; c,s=np.cos(t),np.sin(t)
        x=.172*np.sign(c)*np.abs(c)**e; y=.140*np.sign(s)*np.abs(s)**e
        w=1+.004*np.cos(2*t+.4)+.0035*np.sin(3*t+1.1); x*=w; y*=w; x=x[::-1]; y=y[::-1]
        i0=np.argmin(np.abs(x[:-1])+(y[:-1]<0)*9); x=np.r_[np.roll(x[:-1],-i0),x[i0]]; y=np.r_[np.roll(y[:-1],-i0),y[i0]]
        self.s=np.r_[0,np.cumsum(np.hypot(np.diff(x),np.diff(y)))]; self.L=self.s[-1]; self.x,self.y=x,y
    def P(self,s): s=np.mod(s,self.L); return np.interp(s,self.s,self.x),np.interp(s,self.s,self.y)
    def __call__(self,s,y,d):
        s,y,d=map(np.asarray,(s,y,d)); e=.004; x,q=self.P(s); x1,q1=self.P(s+e); x0,q0=self.P(s-e)
        tx,ty=x1-x0,q1-q0; l=np.hypot(tx,ty); return np.stack([x-ty/l*d,q+tx/l*d,np.broadcast_to(Z0+y,x.shape)],-1)
K=Curve(); L=K.L; PITCH=L/8; CLOSE=4.5*PITCH; BOX=3.5*PITCH   # 제어부: 오른뒤(3)와 뒤(4) 사이. 버클(4.5)과 대칭이라 옆에서 볼 때 모터를 가리지 않는다
exec(compile((ROOT/'model/kit.py').read_text(encoding='utf8'),'kit.py','exec'))
podS=[(k if k<=4 else k-8)*PITCH for k in range(8)]
near=lambda s: min(abs((s-p+L/2)%L-L/2) for p in podS)

def dome(H,side,R,n=9,flat=.0):
    """옆면 side mm 위로 부드럽게 넘어가는 렌즈 단면. R: 가장자리에서 정점까지 안쪽 거리."""
    P=[(-.4,.25),(0,0),(side,0)]
    for i in range(1,n+1):
        a=math.pi/2*i/n; P.append((side+(H-side)*math.sin(a)**.9,R*(1-math.cos(a))*(1-flat)))
    return P
G=24*mm                                            # 버클 쪽 빈 구간 절반
S0,S1=CLOSE+G-L,CLOSE-G
def soft(s,y,d):                                   # 천: 모터 사이가 아주 조금 부푼다
    b=np.clip((near(s)-24*mm)/(PITCH/2-24*mm),0,1); return .5*mm*math.sin(b*math.pi/2)*np.cos(np.clip(y/(WH/2*mm),-1,1)*np.pi/2)
sweep('band',mat('band'),strip(WH,WT,-WT/2,16,1.15),S0,S1,soft if V!='E' else None,step=3*mm)
sweep('band2',mat('band'),strip(WH-3 if V=='D' else WH-2,WT*.62,-WT/2-.2,10,.8),S1-2*mm,S0+L+2*mm,step=3*mm)
o=WT/2
if V in 'DF':                                      # 가장자리 테이프
    for sg in (1,-1):
        y=WH/2; P=[(y-4.2,o+.05),(y-1,o+.55),(y+.55,o*.4),(y+.55,-o*.4),(y-1,-o-.55),(y-4.2,-o-.05)]
        sweep(f'edge{sg}',mat('edge'),[(sg*a,b) for a,b in P],S0,S1,step=3*mm,smooth=60)
    def rows():
        s=S0+3*mm
        while s<S1-3*mm:
            for y in (WH/2-5.6,-WH/2+5.6): thread((s,y),(s+2.2*mm,y),o-.05,soft,.26,1,.35)
            s+=3.3*mm
    threads('stitch',mat('thread'),rows)
else:                                              # 고무 띠: 가운데 얕은 홈 두 줄
    for y in (9.5,-9.5): sweep(f'groove{y}',mat('groove'),[(y-.55,o-.3),(y+.55,o-.3),(y+.55,o+.06),(y-.55,o+.06)],S0,S1,step=3*mm)
for a_,b_ in ((S0-1*mm,S0+9*mm),(S1-9*mm,S1+1*mm)): sweep('tab',mat('edge'),strip(WH+1.2,WT+1.4,-WT/2-.7,12,1.6),a_,b_,step=2*mm)

def pod(k,s):
    m=mat(f'pod_{k}'); a=[]
    if V=='D':
        a.append(part('a',m,loft(38*mm,0,0,dome(7.0,1.8,15,10),True,56),s,0,o+.3,smooth=180))
        part('ring',mat('ring'),loft(42*mm,0,0,[(-.6,.5),(0,0),(1.1,0),(1.6,.5),(1.7,2.2)],True,56),s,0,o)
        part(f'puck_{k}',mat(f'puck_{k}'),loft(34*mm,0,0,dome(3.6,1.0,12,8),True,48),s,0,-o,'i',smooth=180)
        part(f'led_{k}',mat(f'led_{k}'),loft(3.4*mm,0,0,[(-.6,0),(.25,.1),(.4,.7)],True,16),s,9.5,o+6.05)
    elif V=='E':
        # 띠를 감싸는 한 덩어리: 단면(두께 x 높이)을 둘레 방향으로 뽑고 양 끝을 둥글린다
        e=[(15.5,6),(15.3,4.4),(14.6,2.8),(13.2,1.4),(11,.45),(8.5,0)]; prof=[(-z,i) for z,i in e]+[(0,0)]+[(z,i) for z,i in e[::-1]]
        v,f=loft(11*mm,(WH+7)*mm,5*mm,prof,seg=9); p=K(s+v[:,2],v[:,1],v[:,0]+.9*mm)
        a.append(obj('a',p,f,m,v[:,:2]/(24*mm),180))
        part(f'led_{k}',mat(f'led_{k}'),loft(10*mm,2.2*mm,1.05*mm,[(-.8,0),(.15,.05),(.3,.5)]),s,11.5,.9+5.45)
    else:
        a.append(part('a',m,loft(46*mm,28*mm,9*mm,[(-.4,.3),(0,0),(2.5,0),(3.2,.18),(3.7,.6),(4.0,1.3),(4.15,2.4)],seg=8),s,0,o+.2,smooth=40))
        part('ring',mat('frame'),loft(48*mm,30*mm,10*mm,[(-.6,.5),(0,0),(.9,0),(1.1,.7)],seg=8),s,0,o-.1)
        part(f'coin_{k}',mat(f'coin_{k}'),loft(15*mm,0,0,[(-.5,0),(.12,0),(.16,.4),(-.12,.7),(-.12,1.3),(.14,1.6),(.14,6)],True,56),s-9*mm,0,o+4.35)
        part(f'puck_{k}',mat(f'puck_{k}'),loft(40*mm,24*mm,8*mm,dome(3.0,1,8,8),seg=8),s,0,-o,'i',smooth=180)
        part(f'led_{k}',mat(f'led_{k}'),loft(9*mm,1.7*mm,.8*mm,[(-.8,0),(.1,.05),(.2,.4)]),s+10*mm,0,o+4.35)
    if len(a)>1: join(f'pod_{k}',a)
    else: a[0].name=f'pod_{k}'
for k,s in enumerate(podS): pod(k,s)
# 앱이 찾는 이름: motor_k(하우징), motor_k_led(렌즈 위 표시등). 바깥 방향은 glTF 좌표(x, z, -y)로 extras에 남긴다
for k,s in enumerate(podS):
    x,y=K.P(s); x1,y1=K.P(s+.004); x0,y0=K.P(s-.004); tx,ty=x1-x0,y1-y0; l=math.hypot(tx,ty); nx,ny=-ty/l,tx/l
    h=bpy.data.objects[f'pod_{k}']; h.name=f'motor_{k}'; h['outward']=[nx,0.0,-ny]; h['top_offset']=(o+.3+7.0)*mm
    bpy.data.objects[f'led_{k}'].name=f'motor_{k}_led'
rg=[x for x in bpy.data.objects if x.name.split('.')[0]=='ring']
if rg: join('ring',rg)

# 제어부: 모터와 같은 어휘의 얇은 알약 모양
bh=WH+8
if V=='D': pr=dome(6.8,2.4,8,9); rr=18
elif V=='E': pr=dome(7.0,2.4,9,9); rr=15
else: pr=[(-.4,.3),(0,0),(4.2,0),(5.0,.2),(5.6,.7),(5.95,1.5),(6.1,2.7)]; rr=10
part('box',mat('box'),loft(46*mm,bh*mm,min(rr,bh/2-1)*mm,pr,seg=8),BOX,0,o,smooth=180 if V!='F' else 40)
part('boxi',mat('box'),loft(42*mm,(bh-3)*mm,min(rr,bh/2-3)*mm,dome(3.2,1,8,7),seg=8),BOX,0,-o,'i',smooth=180)
bt=[part('b',mat('button'),loft(6.6*mm,0,0,[(-1,0),(.7,0),(1.15,.35),(1.2,1.2)],True,24),BOX+x*mm,y,o+{'D':6.6,'E':6.8,'F':6.05}[V]) for x in (-6,6) for y in (6,-6)]
join('button',bt)

# 버클: 얇은 금속판 두 장이 자석으로 붙는 형태
sm=40
for sg in (-1,1): part('bk',mat('steel'),loft(20.4*mm,(WH-4)*mm,4.5*mm,[(-2.4,.8),(-2,0),(1.5,0),(2.1,.15),(2.5,.55),(2.65,1.2)],seg=8),CLOSE+sg*10.6*mm,0,o+.4,smooth=sm)
part('seam',mat('dark'),loft(3*mm,(WH-9)*mm,.5*mm,[(-2,0),(.9,0)]),CLOSE,0,o+.4)

# ---------- 주변광 가림 ----------
sc=bpy.context.scene; sc.render.engine='CYCLES'; sc.cycles.device='CPU'
w=bpy.data.worlds.new('w'); sc.world=w; w.light_settings.distance=.06
objs=[x for x in bpy.data.objects if x.type=='MESH']
R_=1.2; bpy.ops.mesh.primitive_plane_add(size=R_); g=bpy.context.object; g.name='g'
im=bpy.data.images.new('g',1024,1024,float_buffer=True); m=mat('g_tmp'); n=m.node_tree.nodes.new('ShaderNodeTexImage'); n.image=im; m.node_tree.nodes.active=n; g.data.materials.append(m)
SM=('led','coin','button','stitch','groove','ring')
bk=sc.render.bake; bk.margin=0; sc.cycles.samples=96
skip=lambda n: n.startswith(SM) or n.endswith('_led')
for x in objs: x.hide_render=skip(x.name)
for x in objs:
    if skip(x.name): continue
    ca=x.data.color_attributes.new('Col','BYTE_COLOR','POINT'); x.data.color_attributes.active_color=ca
    bpy.ops.object.select_all(action='DESELECT'); x.select_set(True); bpy.context.view_layer.objects.active=x
    bk.target='VERTEX_COLORS'; bpy.ops.object.bake(type='AO')
    c=np.empty(len(ca.data)*4,'f4'); ca.data.foreach_get('color',c); c=c.reshape(-1,4); c[:,:3]=.5+.5*np.clip(c[:,:3]*1.15,0,1); ca.data.foreach_set('color',c.ravel())
# 바닥 접촉 그림자: 알파 이미지로 저장(페이지 배경 위에 그대로 얹힌다). 가장자리는 정확히 0
w.light_settings.distance=.045; sc.cycles.samples=512
bpy.ops.object.select_all(action='DESELECT'); g.select_set(True); bpy.context.view_layer.objects.active=g
bk.target='IMAGE_TEXTURES'; bk.margin=4; bpy.ops.object.bake(type='AO')
px=np.empty(1024*1024*4,'f4'); im.pixels.foreach_get(px); a=1-px.reshape(1024,1024,4)[...,0]
k=np.exp(-np.linspace(-2.4,2.4,9)**2); k/=k.sum()
for ax in (0,1): a=np.apply_along_axis(lambda r:np.convolve(r,k,'same'),ax,a)
yy,xx=np.mgrid[-1:1:1024j,-1:1:1024j]; a=np.clip(a-np.median(a[8:40,8:-8])-.004,0,1)*np.clip((1-np.hypot(xx,yy))/.25,0,1)
out=np.zeros((1024,1024,4),'f4'); out[...,3]=a
o2=bpy.data.images.new('o',1024,1024,alpha=True); o2.pixels.foreach_set(out.ravel()); o2.filepath_raw=str(ROOT/f'tex/shadow.png'); o2.file_format='PNG'; o2.save()
bpy.data.objects.remove(g)
bpy.ops.export_scene.gltf(filepath=str(ROOT/f'assets/belt_raw.glb'),export_yup=True,export_extras=True,export_vertex_color='ACTIVE',export_all_vertex_colors=False,export_animations=False)
print('OK',V,sum(len(x.data.vertices) for x in objs),'L',round(L,3))
