"""부품을 만드는 공용 함수. build_def.py가 자기 이름공간에서 실행한다."""
# ---------- 기본 도구 ----------
def obj(name,v,f,m,uv=None,smooth=35,recalc=True):
    me=bpy.data.meshes.new(name); me.from_pydata([tuple(p) for p in v],[],f); me.update()
    if uv is not None:
        l=me.uv_layers.new(name='UVMap'); idx=np.empty(len(me.loops),int); me.loops.foreach_get('vertex_index',idx)
        l.data.foreach_set('uv',np.asarray(uv,float)[idx].ravel())
    if recalc:
        b=bmesh.new(); b.from_mesh(me); bmesh.ops.recalc_face_normals(b,faces=b.faces); b.to_mesh(me); b.free()
    me.shade_smooth()
    if smooth<180: me.set_sharp_from_angle(angle=math.radians(smooth))
    me.materials.append(m); o=bpy.data.objects.new(name,me); bpy.context.collection.objects.link(o); return o
def rrect(w,h,r,seg=5,step=7*mm,e=2.5):
    """둥근 사각형 윤곽. 모서리는 초타원이라 곡률이 부드럽다."""
    r=max(min(r,w/2-1e-5,h/2-1e-5),1e-5); P=[]
    nx=max(1,int((W_-2*R_)/step)); ny=max(1,int((H_-2*R_)/step))
    cs=[(w/2-r,h/2-r,0),(-(w/2-r),h/2-r,1),(-(w/2-r),-(h/2-r),2),(w/2-r,-(h/2-r),3)]
    for k,(cx,cy,q) in enumerate(cs):
        for i in range(seg+1):
            t=math.pi/2*i/seg; c,s=math.cos(t)**(2/e),math.sin(t)**(2/e)
            x,y=[(c,s),(-s,c),(-c,-s),(s,-c)][q]; P.append((cx+r*x,cy+r*y))
        nxt=cs[(k+1)%4]; n=nx if k%2==0 else ny; a=P[-1]
        q2=nxt[2]; bx,by=[(1,0),(0,1),(-1,0),(0,-1)][q2]; b_=(nxt[0]+r*bx,nxt[1]+r*by)
        for i in range(1,n): P.append((a[0]+(b_[0]-a[0])*i/n,a[1]+(b_[1]-a[1])*i/n))
    return np.array(P)
W_=H_=R_=0
def loft(w,h,r,prof,round_=False,n=40,seg=6,cap=True,start_cap=True):
    """prof=[(높이 z, 안쪽으로 들어간 양)]. 끝은 안쪽 고리로 막아 곡면에 감아도 매끈하다."""
    global W_,H_,R_; W_,H_,R_=w,h,r
    prof=[(z*mm,i*mm) for z,i in prof]
    if cap:
        z,i=prof[-1]; rest=(w/2 if round_ else min(w,h)/2)-i
        for q in (.25,.5,.75,.97): prof.append((z,i+rest*q))
    rings=[]
    for z,i in prof:
        if round_: t=np.linspace(0,2*np.pi,n,endpoint=False); rr=w/2-i; p=np.c_[rr*np.cos(t),rr*np.sin(t)]
        else: p=rrect(w-2*i,h-2*i,max(r-i,.15*mm),seg)
        rings.append(np.c_[p,np.full(len(p),z)])
    m=len(rings[0]); v=np.vstack(rings); f=[]
    for j in range(len(rings)-1):
        for i in range(m): a,b=j*m+i,j*m+(i+1)%m; f.append((a,b,b+m,a+m))
    if cap: f.append(tuple(range((len(rings)-1)*m,len(rings)*m)))
    if start_cap: f.append(tuple(range(m)))
    return v,f
def wrap(v,s0,y0=0,d0=0,axis='d'):
    """부품 좌표 -> 띠 좌표. axis: 돌출 방향 (d 바깥, i 안쪽, y 위, -y 아래)."""
    x,y,z=v.T
    if axis=='d': return K(s0+x,y0+y,d0+z)
    if axis=='i': return K(s0+x,y0+y,d0-z)
    if axis=='y': return K(s0+x,y0+z,d0+y)
    return K(s0+x,y0-z,d0+y)
def part(name,m,lf,s0,y0=0,d0=0,axis='d',smooth=35):
    v,f=lf; uv=v[:,:2]/(24*mm); return obj(name,wrap(v,s0,y0*mm,d0*mm,axis),f,m,uv,smooth)
def join(name,objs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active=objs[0]; bpy.ops.object.join(); o=objs[0]; o.name=o.data.name=name; return o
def sweep(name,m,prof,s0,s1,dmod=None,step=4*mm,tile=24*mm,closed=False,smooth=50):
    """단면 prof [(y,d)] 닫힌 고리를 s0..s1로 훑는다."""
    prof=np.array(prof)*mm; n=max(2,int((s1-s0)/step)); S=np.linspace(s0,s1,n+1); k=len(prof)
    per=np.r_[0,np.cumsum(np.hypot(*np.diff(np.vstack([prof,prof[:1]]),axis=0).T))]
    v=[];uv=[]
    for s in S:
        pr=np.vstack([prof,prof[:1]]); dd=pr[:,1]+(dmod(s,pr[:,0],pr[:,1]) if dmod else 0)
        v.append(K(np.full(k+1,s),pr[:,0],dd)); uv.append(np.c_[per/tile,np.full(k+1,(s-s0)/tile)])
    v=np.vstack(v); uv=np.vstack(uv); f=[]
    for j in range(n):
        for i in range(k): a=j*(k+1)+i; f.append((a,a+1,a+k+2,a+k+1))
    if not closed: f+= [tuple(range(k)),tuple(range(n*(k+1),n*(k+1)+k))]
    return obj(name,v,f,m,uv,smooth)
def strip(w,t,d0,n=8,edge=.8):
    """납작한 띠 단면: 폭 w, 두께 t, 안쪽 면 높이 d0 (mm)."""
    ys=np.linspace(-w/2+edge,w/2-edge,n); P=[(y,d0+t) for y in ys]
    P+=[(w/2-edge*.3,d0+t-edge*.3),(w/2,d0+t/2),(w/2-edge*.3,d0+edge*.3)]
    P+=[(y,d0) for y in ys[::-1]]+[(-w/2+edge*.3,d0+edge*.3),(-w/2,d0+t/2),(-w/2+edge*.3,d0+t-edge*.3)]
    return P
TH=[]
def thread(a,b,d=0,dm=None,rad=.42,side=1,hump=.55):
    """실 한 땀: 양 끝이 천 속으로 들어가는 짧은 캡슐. a,b=(s m, y mm)."""
    a=np.array([a[0],a[1]*mm]); b=np.array([b[0],b[1]*mm]); u=b-a; l=np.hypot(*u); u/=l; n=np.array([-u[1],u[0]])
    for q,h,rr in ((0,-.5,.6),(.16,.2,1),(.5,hump,1),(.84,.2,1),(1,-.5,.6)):
        c=a+u*l*q; base=d+(dm(c[0],c[1],0)/mm if dm else 0)
        for t in range(5):
            w=2*np.pi*t/5; p=c+n*math.cos(w)*rad*rr*mm; TH[-1].append((p[0],p[1],(base+side*(h+math.sin(w)*rad*rr))*mm))
def threads(name,m,fn):
    TH.append([]); fn(); p=np.array(TH.pop()); v=K(p[:,0],p[:,1],p[:,2]); f=[]
    for k in range(len(p)//25):
        o=k*25
        for j in range(4):
            for i in range(5): f.append((o+j*5+i,o+j*5+(i+1)%5,o+j*5+5+(i+1)%5,o+j*5+5+i))
    return obj(name,v,f,m,None,180)

