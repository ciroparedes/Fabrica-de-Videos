#pragma once

// Miniaturas 3D · geometría y óptica del taller de Esmalte a cuerda.
// Clang C++17. Z vertical, distancias en unidades de la escena. Cada Renderer
// guarda sus propios buffers. No consulta archivos, dispositivos ni relojes.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <initializer_list>
#include <stdexcept>
#include <utility>
#include <vector>

namespace miniaturas {

using V = float __attribute__((ext_vector_type(3)));
inline constexpr float pi = 3.14159265358979323846f, T = 2 * pi;
inline constexpr V X = {1,0,0}, Y = {0,1,0}, Z = {0,0,1}, O = {0,0,0};

inline float sq(float x) { return x * x; }
inline float dot(V a, V b) { return a.x*b.x + a.y*b.y + a.z*b.z; }
inline float length(V v) { return std::sqrt(dot(v,v)); }
inline V unit(V v) { return v / std::sqrt(dot(v,v) + 1e-15f); }
inline V cross(V a, V b) { return a.yzx*b.zxy - a.zxy*b.yzx; }
inline float sat(float x) { return std::clamp(x, 0.f, 1.f); }
inline float smooth(float x) { x = sat(x); return x*x*(3-2*x); }
inline float step(float a, float b, float x) { return a == b ? float(x >= a) : smooth((x-a)/(b-a)); }
inline V mix(V a, V b, float t) { return a + t*(b-a); }
inline V polar(float a) { return std::cos(a)*X + std::sin(a)*Y; }

struct Ref {
    V p=O, i=X, j=Y, k=Z;
    V dir(V a) const { return a.x*i + a.y*j + a.z*k; }
    V point(V a) const { return p + dir(a); }
    Ref sub(V v, V a=X, V b=Y, V c=Z) const { return {point(v),dir(a),dir(b),dir(c)}; }
    Ref rot(V v, float angle) const {
        V x = polar(angle);
        return sub(v,x,cross(Z,x),Z);
    }
    // Origen y eje locales. Los giros de geometría se expresan en radianes.
    Ref rotate(V v, V axis, float angle) const {
        if (!(length(axis)>0)) throw std::invalid_argument("Falta el eje de rotación");
        V n = unit(axis);
        float c = std::cos(angle), s = std::sin(angle);
        auto turn = [&](V u) { return u*c + cross(n,u)*s + n*dot(n,u)*(1-c); };
        return sub(v, turn(X), turn(Y), turn(Z));
    }
};

// Color en RGB lineal. Metal, brillo y desgaste entre cero y uno.
// La emisión añade luz propia a la superficie visible. specular=0 deja el acabado mate.
struct Material {
    V dye={.5f,.5f,.5f};
    float metal=.3f, gloss=.65f, wear=1, emission=0, specular=1;
};

struct Vertex {
    V p=O, n=O;
    V texture = p; // Las marcas del material siguen a la pieza al desplazarse.
};

struct Camera {
    V target = O;
    float azimuth=0, elevation=25, roll=0;  // grados
    float width=4, focal=1.4f;             // ancho visible en el plano del objetivo y focal en anchos
    float shift=0, blur=.2f;               // shift positivo acerca el plano de foco
};

struct Light {
    V direction={-.63f,-.43f,1.05f};
    V color={1,.889f,.726f}, fill={.54f,.81f,1.f}, background={.012f,.028f,.038f};
    float intensity=1, exposure=1, fog=0, bloom=1;
    float shadowSpan=0; // cero ajusta el ancho del mapa al encuadre
    float grain=1;
};

class Model {
    friend class Renderer;
    struct Face { int a,b,c,m; };
    std::vector<Material> materials;
    std::vector<Vertex> vs;
    std::vector<Face> fs;

public:
    int material(Material m) {
        if (materials.size()>=INT32_MAX) throw std::length_error("Se agotaron los índices de material");
        materials.push_back(m);
        return int(materials.size()) - 1;
    }

    // Conserva la paleta y la capacidad de los buffers al cambiar de fotograma.
    void clear() { vs.clear(); fs.clear(); }

    // Superficie paramétrica. sample(u,v) devuelve posición y normal locales.
    template<class F> void patch(Ref r, int m, int nu, int nv, F sample) {
        if (m<0 || std::size_t(m)>=materials.size())
            throw std::invalid_argument("El material no pertenece a esta escena");
        if (nu<1 || nv<1 || (std::int64_t(nu)+1)*(std::int64_t(nv)+1) > INT32_MAX-std::int64_t(vs.size()))
            throw std::invalid_argument("Resolución de superficie inválida");
        int offset = int(vs.size());
        for (int j=0; j<=nv; ++j) for (int i=0; i<=nu; ++i) {
            Vertex v = sample(float(i)/nu, float(j)/nv);
            vs.push_back({r.point(v.p), r.dir(v.n), v.texture});
            if (i && j) {
                int b = offset + j*(nu+1)+i;
                fs.push_back({b-nu-2,b-1,b,m});
                fs.push_back({b-nu-2,b,b-nu-1,m});
            }
        }
    }

    // Perfil de torno formado por pares de radio y altura.
    void lathe(Ref r, int m, std::initializer_list<std::pair<float,float>> profile, int n=48) {
        if (profile.size()<2 || n<3) throw std::invalid_argument("Perfil de torno incompleto");
        float x=profile.begin()->first, z=profile.begin()->second;
        for (auto it=profile.begin()+1; it!=profile.end(); ++it) {
            float y=it->first, w=it->second;
            patch(r,m,n,1,[&](float u, float v) {
                V p = polar(u*T);
                return Vertex{p*(x+(y-x)*v)+Z*(z+(w-z)*v), unit((w-z)*p+(x-y)*Z)};
            });
            x=y;
            z=w;
        }
    }

    // El disco nace en z=0 y crece hacia +Z. Las otras formas se centran en r.
    void disk(Ref r, int m, float a, float h, float e=0, int n=40) {
        e = std::min({e,a*.49f,h*.48f});
        if (e>0) lathe(r,m,{{0,0},{a-e,0},{a,e},{a,h-e},{a-e,h},{0,h}},n);
        else lathe(r,m,{{0,0},{a,0},{a,h},{0,h}},n);
    }
    void ring(Ref r, int m, float a, float b, int n=40, int sections=10, float start=0, float end=T) {
        patch(r,m,n,sections,[&](float u, float v) {
            V p=polar(start+(end-start)*u), normal=p*std::cos(v*T)+Z*std::sin(v*T);
            return Vertex{a*p+normal*b,normal};
        });
    }
    void ball(Ref r, int m, V size, int n=16) {
        if (!(size.x>0 && size.y>0 && size.z>0) || n<4)
            throw std::invalid_argument("Dimensiones de elipsoide inválidas");
        patch(r,m,n,n/2,[&](float u, float v) {
            V p=polar(u*T)*std::sin(v*pi)+Z*std::cos(v*pi);
            return Vertex{p*size,unit(p/size)};
        });
    }
    void box(Ref r, int m, V dim, float e=0) {
        V half=dim*.5f;
        e=std::max(0.f,std::min(e,std::min({half.x,half.y,half.z})*.99f));
        for (int k=0; k<3; ++k) for (int d : {-1,1}) {
            int q=(k+1)%3, l=(k+2)%3;
            int n=e>0 ? 3 : 1;
            patch(r,m,n,n,[&](float u, float v) {
                V p=O, normal=O;
                p[k]=d*(half[k]-e);
                p[q]=std::copysign(half[q]-e,u-.5f);
                p[l]=std::copysign(half[l]-e,v-.5f);
                normal[k]=d;
                if (e>0) {
                    normal[q]=u==0 ? -1 : u==1 ? 1 : 0;
                    normal[l]=v==0 ? -1 : v==1 ? 1 : 0;
                    normal=unit(normal);
                }
                return Vertex{p+e*normal,normal};
            });
        }
    }
    static Ref along(Ref r, V p, V n) {
        V k=unit(n), i=unit(cross(std::abs(k.z)>.98f ? Y : Z,k));
        return r.sub(p,i,cross(k,i),k);
    }
    void rod(Ref r, int m, V a, V b, float radius, int n=12) {
        if (length(b-a)>0) disk(along(r,a,b-a),m,radius,length(b-a),0,n);
    }
};

class Renderer {
    struct Pixel { V n,texture; float inv; int m; };
    struct Projected { V screen,n,texture; };
    struct Image {
        int w,h;
        std::vector<V> data;
        std::vector<float> nearest;
        Image(int width, int height)
            : w(std::max(1,width)), h(std::max(1,height)), data(w*h), nearest(w*h) {}
        V read(float x, float y, float depth, V fallback) const {
            x=std::clamp(x,0.f,float(w-1));
            y=std::clamp(y,0.f,float(h-1));
            int i=int(x), j=int(y);
            int dx=i+1<w, dy=j+1<h ? w : 0;
            // Evita extender el contorno de una pieza nítida sobre el fondo
            // desenfocado. Cada nivel hereda el color del nivel más fino.
            auto sample=[&](int offset) {
                int index=j*w+i+offset;
                return mix(data[index],fallback,step(.08f,.24f,nearest[index]-depth));
            };
            return mix(mix(sample(0),sample(dx),x-i),mix(sample(dy),sample(dy+dx),x-i),y-j);
        }
    };

    static constexpr int S=768;  // resolución del mapa de sombras
    static constexpr float nearZ=.027f;
    const int W,H;
    std::vector<Pixel> zbuf;
    std::vector<float> shade;
    std::vector<Projected> proj;
    std::vector<unsigned char> rgb;
    Image pic,down,small,soft,halo;
    Camera cam;
    Light light;
    V eye=O,right=X,up=Z,look=Y,key=Z,sunx=X,suny=Y;
    float f=0,focus=0,ss=0;

    static int checkedWidth(int w, int h) {
        if (w<1 || h<1 || std::int64_t(w)*h>INT32_MAX/3)
            throw std::invalid_argument("Resolución de imagen inválida");
        return w;
    }
    void setup(Camera camera, Light lighting) {
        cam=camera;
        light=lighting;
        float distance=cam.width*cam.focal;
        focus=distance-cam.shift;
        if (!(cam.width>0 && cam.focal>0 && focus>0 && length(light.direction)>0))
            throw std::invalid_argument("Cámara o iluminación inválida");
        float el=cam.elevation*pi/180, roll=cam.roll*pi/180;
        V x=polar(cam.azimuth*pi/180), y=cross(Z,x)*std::sin(el)+Z*std::cos(el);
        right=std::cos(roll)*x+std::sin(roll)*y;
        up=std::cos(roll)*y-std::sin(roll)*x;
        look=cross(up,right);
        f=cam.focal*W;
        eye=cam.target-look*distance;
        key=unit(light.direction);
        sunx=unit(cross(std::abs(key.z)>.98f ? Y : Z,key));
        suny=cross(key,sunx);
        ss=S/(light.shadowSpan>0 ? light.shadowSpan : cam.width*2.8f);
        std::fill(shade.begin(),shade.end(),-INFINITY);
        std::fill(zbuf.begin(),zbuf.end(),Pixel{O,O,0,-1});
    }
    Projected project(Vertex v) const {
        V d=v.p-eye;
        float z=dot(d,look);
        if (z<nearZ) return {O,O,O};
        float inv=1/z;
        return {{(W-1)*.5f+dot(d,right)*inv*f, (H-1)*.5f-dot(d,up)*inv*f, inv},
                v.n*inv, v.texture*inv};
    }

    // La pasada solar guarda la cota más cercana a la luz. La de cámara
    // interpola normales y coordenadas de textura con corrección de perspectiva.
    template<bool solar>
    void triangle(const Projected& A, const Projected& B, const Projected& C, int material) {
        const int w=solar ? S : W, h=solar ? S : H;
        V a=A.screen, b=B.screen, c=C.screen;
        float left=std::max(0.f,std::min({a.x,b.x,c.x}));
        float rightEdge=std::min(float(w-1),std::max({a.x,b.x,c.x}));
        float top=std::max(0.f,std::min({a.y,b.y,c.y}));
        float bottom=std::min(float(h-1),std::max({a.y,b.y,c.y}));
        if (left>rightEdge || top>bottom) return;
        int x0=int(std::ceil(left)), x1=int(rightEdge);
        int y0=int(std::ceil(top)), y1=int(bottom);
        V e=b-a, g=c-a;
        float det=e.x*g.y-g.x*e.y;
        if (std::abs(det)<.0001f) return;
        float dx=g.y/det, dy=-g.x/det, fx=-e.y/det, fy=e.x/det;
        for (int j=y0; j<=y1; ++j) {
            float l=dx*(x0-a.x)+dy*(j-a.y), k=fx*(x0-a.x)+fy*(j-a.y);
            for (int i=x0; i<=x1; ++i,l+=dx,k+=fx) {
                if (l<-.00003f || k<-.00003f || l+k>1.00003f) continue;
                int index=i+j*w;
                float z=a.z+e.z*l+g.z*k;
                if constexpr (solar) {
                    shade[index]=std::max(shade[index],z);
                } else if (z>zbuf[index].inv) {
                    zbuf[index]={A.n*(1-l-k)+B.n*l+C.n*k,
                                 A.texture*(1-l-k)+B.texture*l+C.texture*k,z,material};
                }
            }
        }
    }

    // En planos macro una cara puede cruzar el ojo. Recortar antes de dividir
    // por z evita fragmentos falsos en primer plano y conserva el relieve.
    void clipFace(const Model& model, const Model::Face& face) {
        Vertex a[10], b[10];
        int count=3;
        a[0]=model.vs[face.a];
        a[1]=model.vs[face.b];
        a[2]=model.vs[face.c];
        V planes[]={look,W*.5f*look+f*right,W*.5f*look-f*right,
                    H*.5f*look+f*up,H*.5f*look-f*up};
        for (int k=0; k<5; ++k) {
            int n=0;
            auto distance=[&](Vertex v) { return dot(v.p-eye,planes[k])-(k==0 ? nearZ+.0001f : 0.f); };
            Vertex prev=a[count-1];
            float u=distance(prev);
            for (int i=0; i<count; ++i) {
                Vertex cur=a[i];
                float v=distance(cur);
                if ((u>=0)!=(v>=0)) {
                    float t=u/(u-v);
                    b[n++]={mix(prev.p,cur.p,t),mix(prev.n,cur.n,t),mix(prev.texture,cur.texture,t)};
                }
                if (v>=0) b[n++]=cur;
                u=v;
                prev=cur;
            }
            if (n<3) return;
            count=n;
            std::copy_n(b,n,a);
        }
        Projected root=project(a[0]);
        for (int i=2; i<count; ++i) triangle<false>(root,project(a[i-1]),project(a[i]),face.m);
    }

    template<bool solar> void draw(const Model& model) {
        proj.resize(model.vs.size());
        for (std::size_t i=0; i<model.vs.size(); ++i) {
            const Vertex& v=model.vs[i];
            if constexpr (solar) {
                V d=v.p-cam.target;
                proj[i].screen={S*.5f+dot(d,sunx)*ss,S*.5f+dot(d,suny)*ss,dot(d,key)};
            } else proj[i]=project(v);
        }
        for (const auto& face : model.fs) {
            const auto &a=proj[face.a], &b=proj[face.b], &c=proj[face.c];
            if constexpr (!solar) {
                float lo=std::min({a.screen.z,b.screen.z,c.screen.z});
                float hi=std::max({a.screen.z,b.screen.z,c.screen.z});
                if (hi==0) continue;
                if (lo==0 || hi>lo*8.f) {
                    clipFace(model,face);
                    continue;
                }
            }
            triangle<solar>(a,b,c,face.m);
        }
    }

    float shadow(V pos, float offset) const {
        V d=pos-cam.target;
        float u=dot(d,sunx)*ss+S*.5f, v=dot(d,suny)*ss+S*.5f, z=dot(d,key)+offset;
        if (!(u>=1 && v>=1 && u<=S-2 && v<=S-2)) return 1;
        int x=int(u), y=int(v);
        const float *p=&shade[x+y*S];
        float a=u-x, b=v-y;
        return (1-b)*((1-a)*(p[0]<z)+a*(p[1]<z))+b*((1-a)*(p[S]<z)+a*(p[S+1]<z));
    }

    // El patrón de esmalte es fijo. Solo cambia el grano de la óptica.
    static float dither(std::uint32_t x) {
        x^=x>>16; x*=0x7feb352d; x^=x>>15; x*=0x846ca68b; x^=x>>16;
        return float(x&65535)*(1.f/65535);
    }
    static float noise(float x, float y) {
        static const auto lattice=[] {
            std::vector<float> field(512*512);
            for (unsigned i=0; i<field.size(); ++i) field[i]=dither(i+8351);
            return field;
        }();
        if (!(std::abs(x)<1e9f && std::abs(y)<1e9f)) return .5f;
        int i=int(std::floor(x)), j=int(std::floor(y));
        float u=smooth(x-i), v=smooth(y-j);
        int a=i&511, b=(i+1)&511, c=(j&511)<<9, d=((j+1)&511)<<9;
        return (1-v)*((1-u)*lattice[c+a]+u*lattice[c+b])+v*((1-u)*lattice[d+a]+u*lattice[d+b]);
    }
    static float window(float t, float a, float b) { return sat((b-std::abs(t))/(b-a)); }

    V enamel(Material mat, V p, V q, V n, V v, float occ) const {
        V albedo=mat.dye;
        float metal=sat(mat.metal), gloss=sat(mat.gloss);
        if (mat.wear>0) {
            float u=q.x+q.z*.472f, vv=q.y+q.z*.894f;
            float grain=noise(u*122,vv*122), old=noise(u*21,vv*21), scratches=noise(u*11,vv*255);
            float wear=step(.68f,.87f,.36f*old+.28f*scratches+.36f*grain)*sat(mat.wear);
            n=unit(n+sat(mat.wear)*(.016f+.055f*metal)*V{grain-.5f,old-.5f,scratches-.5f});
            albedo=mix(albedo,V{.60f,.405f,.215f},wear*.74f);
            albedo*=1+sat(mat.wear)*(-.13f+.11f*old+.15f*grain);
        }
        float ndv=dot(n,v);
        if (ndv<0) { ndv=-ndv; n=-n; }
        V refl=n*(2*ndv)-v;
        float lit=sat(dot(n,key)), rim=sat(dot(n,V{.55f,.71f,.45f}));
        float vis=lit>0 ? .14f+.86f*shadow(p,(.61f+1.38f*(1-lit))/ss) : .1f;
        float fres=sq(sq(1-ndv));
        V amb=V{.135f,.212f,.29f}*(.89f+.52f*n.z)+V{.112f,.064f,.03f}*(1-sat(n.z));
        V diff=(amb+light.color*(lit*vis*1.18f*light.intensity)+light.fill*(rim*rim*.63f))
               *albedo*(1-.56f*metal);

        // Ventanas del taller reflejadas en el barniz. El brillo estrecha las bandas.
        float w=.07f+.19f*(1-gloss);
        float strip=window(refl.x+.74f,.038f,w+.055f)*sat(.64f+refl.z)*vis;
        float sky=window(refl.z-.41f,w*.5f,w*1.57f);
        float streak=window(refl.y-.73f,w*.24f,w*1.2f)*sat(.54f+refl.z);
        float lampdot=sat(dot(refl,key));
        float a=sq(sq(sq(lampdot)));
        float spot=4*sq(sq(sq(a)))*vis;
        V envi=light.fill*(.04f+.25f*sat(refl.z)+.81f*sky+streak*.95f+fres*.33f)
             +light.color*light.intensity*(2.24f*strip+spot+.11f*sat(-refl.z));
        V spec=envi*mix(V{.152f,.162f,.175f},albedo,metal)*(.56f+gloss*.65f+.41f*fres);
        return (diff+spec*mat.specular)*occ+mat.dye*mat.emission;
    }

    // Oclusión ambiental de contacto a partir de las profundidades vecinas.
    float contact(int x, int y, float depth, V normal, V ray) const {
        int rr=int(std::clamp(f*.097f/depth,2.f,22.f));
        int a=rr/2;
        if (dot(normal,ray)>0) normal=-normal;
        float nx=dot(normal,right)/f, ny=-dot(normal,up)/f, nz=dot(normal,ray);
        float ao=0;
        auto sample=[&](int dx, int dy) {
            if (x+dx<0 || x+dx>=W || y+dy<0 || y+dy>=H) return;
            float inv=zbuf[(y+dy)*W+x+dx].inv;
            if (inv<=0) return;
            // Medir contra el plano tangente impide ensuciar superficies inclinadas.
            float height=(nx*dx+ny*dy+nz*(1-depth*inv))/inv;
            ao+=sat(height*20-.01f)*sat(1-std::abs(1/inv-depth)*1.8f);
        };
        for (int d : {-rr,rr}) { sample(d,0); sample(0,d); }
        for (int d : {-a,a}) { sample(d,a); sample(d,-a); }
        return 1-ao*.069f;
    }
    void illuminate(const Model& model) {
        for (int j=0; j<H; ++j) for (int i=0; i<W; ++i) {
            int index=j*W+i;
            const auto& pix=zbuf[index];
            V col=light.background;
            if (pix.m>=0) {
                float depth=1/pix.inv;
                V ray=look+(right*(i-(W-1)*.5f)+up*((H-1)*.5f-j))/f;
                V p=eye+ray*depth;
                V normal=unit(pix.n);
                col=enamel(model.materials[pix.m],p,pix.texture*depth,normal,
                           -unit(ray),contact(i,j,depth,normal,ray));
                if (light.fog>0) {
                    float haze=step(0,1.4f,(depth-focus)/cam.width);
                    col=mix(col,V{.39f,.561f,.597f},haze*sat(light.fog));
                }
            }
            pic.data[index]=col;
            pic.nearest[index]=pix.inv*focus;
        }
    }
    static void reduce(const Image& a, Image& b) {
        for (int j=0; j<b.h; ++j) for (int i=0; i<b.w; ++i) {
            const V *p=&a.data[2*i+2*j*a.w];
            const float *z=&a.nearest[2*i+2*j*a.w];
            int dx=a.w>1, dy=a.h>1 ? a.w : 0;
            b.data[j*b.w+i]=.25f*(p[0]+p[dx]+p[dy]+p[dy+dx]);
            b.nearest[j*b.w+i]=std::max({z[0],z[dx],z[dy],z[dy+dx]});
        }
    }
    void develop(std::uint32_t frameIndex) {
        reduce(pic,down);
        reduce(down,small);
        reduce(small,soft);
        reduce(soft,halo);
        for (int j=0; j<H; ++j) for (int i=0; i<W; ++i) {
            int k=i+j*W;
            float x=i+.5f, y=j+.5f;
            float depth=pic.nearest[k];
            float blur=std::min(3.95f,.14f+std::abs(1-depth)*(cam.blur*8.9f));
            V low=down.read(.5f*x-.5f,.5f*y-.5f,depth,pic.data[k]);
            V mid=small.read(.25f*x-.5f,.25f*y-.5f,depth,low);
            V mist=soft.read(.125f*x-.5f,.125f*y-.5f,depth,mid);
            V glow=halo.read(.0625f*x-.5f,.0625f*y-.5f,depth,mist);
            V c=mix(pic.data[k],low,sat(blur));
            c=mix(c,mid,sat(blur-1));
            c=mix(c,mist,sat(blur-2));
            c=mix(c,glow,sat(blur-3));
            c+=(.04f*mid+.041f*mist+.053f*glow)*light.bloom;
            float falloff=1-.29f*(sq(x/W-.5f)*2.3f+sq(y/H-.5f)*2.73f);
            c*=falloff*.86f*light.exposure;
            float grain=(dither(k+frameIndex*19171u)-.5f)*3.6f*light.grain;
            for (int n=0; n<3; ++n) {
                float z=std::min(1e6f,std::max(0.f,c[n]-.006f));
                float value=std::sqrt(sat(z*(1.95f*z+.139f)/(z*(1.91f*z+.94f)+.17f)));
                rgb[k*3+n]=static_cast<unsigned char>(std::min(255.f,std::max(0.f,value*255+grain)));
            }
        }
    }

public:
    Renderer(int width, int height)
        : W(checkedWidth(width,height)), H(height), zbuf(W*H), shade(S*S), rgb(W*H*3),
          pic(W,H), down(W/2,H/2), small(W/4,H/4), soft(W/8,H/8), halo(W/16,H/16) {}

    // RGB24 por filas desde la esquina superior izquierda. El siguiente render
    // reutiliza este buffer. El guion, las trayectorias y el reloj viven fuera.
    const std::vector<unsigned char>& render(const Model& scene, Camera camera={},
                                             Light lighting={}, std::uint32_t frameIndex=0) {
        setup(camera,lighting);
        draw<true>(scene);
        draw<false>(scene);
        illuminate(scene);
        develop(frameIndex);
        return rgb;
    }
};

} // namespace miniaturas
