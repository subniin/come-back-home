"""Come Back Home 벨트. blender -b -P model/build_d.py
앞=+Y, 오른쪽=+X, 위에서 볼 때 시계방향. 실물 도면이 없어 치수는 추정이다.
나일론 웨빙 + 메시 안감 + 가장자리 테이프, 2단 모터 하우징, 스위치 4개짜리 제어부, 사이드 릴리스 버클."""
import bpy, bmesh, math, sys
import numpy as np
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent; mm=.001
SAMPLES=int(sys.argv[sys.argv.index('--')+1]) if '--' in sys.argv else 96
bpy.ops.wm.read_factory_settings(use_empty=True)
MAT={}
def mat(n):
    if n not in MAT: m=bpy.data.materials.new(n); m.use_nodes=True; MAT[n]=m
    return MAT[n]
WH,WT=40,3.4; Z0=(WH/2+3.3)*mm                      # 띠 폭·두께. 제어부(46mm)가 바닥에 닿는 높이
class Curve:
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
o=WT/2

def fillet(z0,z1,i0,r,n=6):
    """옆면(z0)에서 윗면(z1)으로 넘어가는 둥근 모서리. i0: 시작 안쪽 거리, r: 모서리 폭."""
    return [(z0+(z1-z0)*math.sin(math.pi/2*j/n),i0+r*(1-math.cos(math.pi/2*j/n))) for j in range(n+1)]

# ---------- 띠 ----------
G=22*mm; S0,S1=CLOSE+G-L,CLOSE-G                    # 버클 쪽 빈 구간 절반
def puff(s,y,d):                                    # 안감: 모터 사이가 폭신하게 부푼다
    b=np.clip((near(s)-22*mm)/(PITCH/2-22*mm),0,1)
    return -np.where(np.asarray(d)<-.1*mm,1.5*mm*math.sin(b*math.pi/2)**.6*np.cos(np.clip(y/(WH/2*mm),-1,1)*np.pi/2)**.6,0)
sweep('web',mat('band'),strip(WH,1.9,o-1.9,14,.8),S0,S1,step=4*mm)
sweep('lining',mat('lining'),strip(WH-1,WT-1.9,-o,16,.6),S0,S1,puff,step=4*mm)
sweep('lining2',mat('lining'),strip(WH-3,WT*.7,-o-.2,10,.8),S1-2*mm,S0+L+2*mm,step=4*mm)
for sg in (1,-1):                                   # 가장자리를 감싼 테이프
    y=WH/2; P=[(y-5,o+.02),(y-4.7,o+.5),(y-1.2,o+.62),(y+.2,o+.2),(y+.75,0),(y+.2,-o-.2),(y-1.2,-o-.62),(y-4.7,-o-.5),(y-5,-o-.02)]
    sweep(f'edge{sg}',mat('edge'),[(sg*a,b) for a,b in P],S0,S1,step=4*mm,smooth=80)
def rows():
    s=S0+18*mm
    while s<S1-18*mm:
        for y in (WH/2-3.4,-WH/2+3.4): thread((s,y),(s+3.0*mm,y),o+.5,None,.34,1,.3)
        s+=4.2*mm
threads('stitch',mat('thread'),rows)

# ---------- 모터 ----------
POD=[(-.4,.3),(0,0),(2.3,0),(2.5,.45),(2.9,.45),(3.1,0)]+fillet(4.6,6.5,0,2.2)+[(6.62,4.2),(6.66,5.0),(6.36,5.3),(6.36,5.9),(6.7,6.2),(6.95,9),(7.1,13)]
top=lambda r: np.interp(19-r,[i for z,i in POD[6:]],[z for z,i in POD[6:]])
def pod(k,s):
    part('ring',mat('ring'),loft(43*mm,0,0,[(-.6,.6),(0,0),(.9,0),(1.35,.12),(1.6,.45),(1.65,2.4)],True,60),s,0,o)
    part(f'motor_{k}',mat(f'pod_{k}'),loft(38*mm,0,0,POD,True,60),s,0,o+.6,smooth=50)
    part(f'puck_{k}',mat(f'puck_{k}'),loft(34*mm,0,0,[(-.4,.2),(0,0)]+fillet(.8,2.6,0,2)+[(2.65,4),(2.4,4.4),(2.4,5.2),(2.8,5.7),(3.2,9)],True,48),s,0,-o,'i',smooth=60)
    h=.6+float(top(8.6))
    part('ledrim',mat('ring'),loft(4.6*mm,0,0,[(-.5,0),(.1,0),(.22,.15),(.22,.5),(-.1,.62)],True,24,cap=False),s,8.6,o+h)
    part(f'motor_{k}_led',mat(f'led_{k}'),loft(3.5*mm,0,0,[(-.6,0),(.0,.02),(.1,.5)],True,20),s,8.6,o+h)
for k,s in enumerate(podS):
    pod(k,s)
    # 바깥 방향은 glTF 좌표(x, z, -y)로 extras에 남긴다. 앱이 motor_k의 outward를 읽는다
    x1,y1=K.P(s+.004); x0,y0=K.P(s-.004); tx,ty=x1-x0,y1-y0; l=math.hypot(tx,ty)
    bpy.data.objects[f'motor_{k}']['outward']=[-ty/l,0.0,-tx/l]
for n in ('ring','ledrim'): join(n,[x for x in bpy.data.objects if x.name.split('.')[0]==n])

# ---------- 깎아 만드는 부품(버클) ----------
def prism(x0,x1,y0,y1,r,z0,z1):
    """둥근 사각 기둥(mm)."""
    c=[]
    for cx,cy,a in ((x1-r,y1-r,0),(x0+r,y1-r,90),(x0+r,y0+r,180),(x1-r,y0+r,270)):
        for j in range(7): t=math.radians(a+15*j); c.append((cx+r*math.cos(t),cy+r*math.sin(t)))
    n=len(c); v=[(x*mm,y*mm,z*mm) for z in (z0,z1) for x,y in c]
    f=[tuple(range(n))[::-1],tuple(range(n,2*n))]+[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
    return obj('p',v,f,mat('tmp'),smooth=180)
def use(ob,kind,**kw):
    m=ob.modifiers.new('m',kind)
    for a,b in kw.items(): setattr(m,a,b)
    bpy.context.view_layer.objects.active=ob; bpy.ops.object.modifier_apply(modifier='m')
def carve(name,m,body,cuts=(),adds=(),bev=.8,s0=0,crown=0):
    for q,op in [(c,'DIFFERENCE') for c in cuts]+[(a,'UNION') for a in adds]:
        use(body,'BOOLEAN',object=q,operation=op,solver='EXACT'); bpy.data.objects.remove(q)
    use(body,'BEVEL',width=bev*mm,segments=3,limit_method='ANGLE',angle_limit=math.radians(40))
    b=bmesh.new(); b.from_mesh(body.data)
    for ax,lim in ((0,32),(1,26)):                  # 띠를 따라 휘고 가림값을 담을 만큼 잘게 나눈다
        for q in range(-lim,lim+1,4):
            n=[0,0,0]; n[ax]=1; c=[0,0,0]; c[ax]=(q+.013)*mm
            bmesh.ops.bisect_plane(b,geom=b.verts[:]+b.edges[:]+b.faces[:],plane_co=c,plane_no=n)
    b.to_mesh(body.data); b.free()
    v=np.array([p.co[:] for p in body.data.vertices]); v[:,2]-=np.clip(v[:,2]/(8*mm),0,1)*crown*mm*(v[:,1]/(23*mm))**2
    uv=v[:,:2]/(24*mm); q=K(s0+v[:,0],v[:,1],o*mm+.3*mm+v[:,2])
    ob=obj(name,q,[tuple(p.vertices) for p in body.data.polygons],m,uv,40); bpy.data.objects.remove(body)
    use(ob,'WEIGHTED_NORMAL',keep_sharp=True); return ob
bm_=mat('buckle')
slot=lambda a,b: prism(a,b,-20.7,20.7,.8,-3,20)
# 암컷: 옆 창 두 개와 끈 구멍, 얕은 앞면 홈
carve('bk_f',bm_,prism(-27,6,-23,23,5,0,8.6),[prism(-9,1.5,15,40,2.2,-3,20),prism(-9,1.5,-40,-15,2.2,-3,20),slot(-22.6,-18.4),
    prism(-40,-20.5,-40,40,.5,5,20),prism(-15,2.5,-10.5,10.5,4,7.9,20)],bev=.75,s0=CLOSE,crown=1.3)
# 수컷: 몸통, 끈 구멍, 창에 드러나는 누름 다리
grip=[prism(x,x+.9,sg*21.6-1.2,sg*21.6+1.2,.3,-3,20) for sg in (1,-1) for x in (-6.6,-4.4,-2.2)]
carve('bk_m',bm_,prism(6.9,27,-23,23,5,0,8.2),[slot(18.4,22.6),prism(20.5,40,-40,40,.5,5,20)]+grip,
    [prism(-7.6,9,14.2,21.6,1.6,1.4,6.6),prism(-7.6,9,-21.6,-14.2,1.6,1.4,6.6),prism(-3,9,-11,11,1,2,6)],bev=.5,s0=CLOSE,crown=1.3)
# 끈: 띠 위에 겹쳐 오다가 끝 막대를 넘어 구멍으로 들어간다
for sg in (-1,1):
    def climb(s,y,d,sg=sg):
        x=(s-CLOSE)*sg/mm; return (5.5*np.interp(x,[23.2,28,34],[1,1,0])-7*np.clip((23.2-x)/3,0,1)**1.5)*mm if x<34 else 0
    a,b=sorted((CLOSE+sg*20.4*mm,CLOSE+sg*40*mm))
    sweep('strap',mat('band'),strip(WH-1.2,1.9,o+.1,12,.7),a,b,climb,step=.8*mm,smooth=80)
def bars():
    for sg in (-1,1):
        for x in (35.5,37.6):
            for y in np.arange(-16.5,16.6,4.2): thread((CLOSE+sg*x*mm,y-1.5),(CLOSE+sg*x*mm,y+1.5),o+1.95,None,.34,1,.3)
threads('stitch2',mat('thread'),bars)

# ---------- 제어부 ----------
BH=13                                               # ESP32와 Li-Po가 들어갈 두께(추정)
part('box',mat('box'),loft(50*mm,46*mm,9*mm,[(-1,.6),(0,0),(3.6,0),(3.8,.5),(4.3,.5),(4.5,0)]+fillet(BH-3.2,BH,0,3.2,7)+[(BH+.05,4.6),(BH-.55,5.0),(BH-.55,6.5)],seg=8),BOX,0,o,smooth=50)
part('boxi',mat('box'),loft(46*mm,42*mm,8*mm,[(-.4,.2),(0,0)]+fillet(1,3,0,2.2),seg=8),BOX,0,-o,'i',smooth=60)
cap_=[]; col=[]
for x in (-8,8):
    for y in (8,-8):
        z=o+BH-.55
        col.append(part('bc',mat('box'),loft(12.6*mm,0,0,[(-.3,0),(.45,0),(.8,.3),(.8,.9),(-.2,1.15)],True,40,cap=False),BOX+x*mm,y,z))
        cap_.append(part('bb',mat('button'),loft(9.6*mm,0,0,[(-.4,0),(1.2,0)]+fillet(1.3,1.8,0,.6,4)+[(1.55,2.4),(1.45,3.6)],True,40),BOX+x*mm,y,z,smooth=50))
join('button_collar',col); join('button',cap_)

# ---------- 주변광 가림 ----------
sc=bpy.context.scene; sc.render.engine='CYCLES'; sc.cycles.device='CPU'
w=bpy.data.worlds.new('w'); sc.world=w; w.light_settings.distance=.05
objs=[x for x in bpy.data.objects if x.type=='MESH']
R_G=1.2; bpy.ops.mesh.primitive_plane_add(size=R_G); g=bpy.context.object; g.name='g'
im=bpy.data.images.new('g',1024,1024,float_buffer=True); m=mat('g_tmp'); n=m.node_tree.nodes.new('ShaderNodeTexImage'); n.image=im; m.node_tree.nodes.active=n; g.data.materials.append(m)
bk=sc.render.bake; bk.margin=0; sc.cycles.samples=SAMPLES
skip=lambda n: n.startswith(('stitch','ring','ledrim')) or n.endswith('_led')
for x in objs: x.hide_render=skip(x.name)
for x in objs:
    if skip(x.name): continue
    ca=x.data.color_attributes.new('Col','BYTE_COLOR','POINT'); x.data.color_attributes.active_color=ca
    bpy.ops.object.select_all(action='DESELECT'); x.select_set(True); bpy.context.view_layer.objects.active=x
    bk.target='VERTEX_COLORS'; bpy.ops.object.bake(type='AO')
    c=np.empty(len(ca.data)*4,'f4'); ca.data.foreach_get('color',c); c=c.reshape(-1,4); c[:,:3]=.3+.7*np.clip(c[:,:3]*1.15,0,1); ca.data.foreach_set('color',c.ravel())
# 바닥 접촉 그림자: 알파 이미지. 가장자리는 정확히 0
w.light_settings.distance=.06; sc.cycles.samples=SAMPLES*5
bpy.ops.object.select_all(action='DESELECT'); g.select_set(True); bpy.context.view_layer.objects.active=g
bk.target='IMAGE_TEXTURES'; bk.margin=4; bpy.ops.object.bake(type='AO')
px=np.empty(1024*1024*4,'f4'); im.pixels.foreach_get(px); a=1-px.reshape(1024,1024,4)[...,0]
k=np.exp(-np.linspace(-2.4,2.4,9)**2); k/=k.sum()
for ax in (0,1): a=np.apply_along_axis(lambda r:np.convolve(r,k,'same'),ax,a)
yy,xx=np.mgrid[-1:1:1024j,-1:1:1024j]; a=np.clip(a-np.median(a[8:40,8:-8])-.004,0,1)*np.clip((1-np.hypot(xx,yy))/.25,0,1)
out=np.zeros((1024,1024,4),'f4'); out[...,3]=a
o2=bpy.data.images.new('o',1024,1024,alpha=True); o2.pixels.foreach_set(out.ravel()); o2.filepath_raw=str(ROOT/'tex/shadow.png'); o2.file_format='PNG'; o2.save()
bpy.data.objects.remove(g)
bpy.ops.export_scene.gltf(filepath=str(ROOT/'assets/belt_raw.glb'),export_yup=True,export_extras=True,export_vertex_color='ACTIVE',export_all_vertex_colors=False,export_animations=False)
print('OK',sum(len(x.data.vertices) for x in objs),'L',round(L,3))
