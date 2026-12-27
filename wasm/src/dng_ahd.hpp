// SPDX-License-Identifier: CDDL-1.0
// AirFrames WebAssembly SIMD variant of the AHD algorithm of Hirakawa
// and Parks. Arithmetic and edge handling follow LibRaw 0.23
// src/demosaic/ahd_demosaic.cpp, Copyright 2019–2026 LibRaw LLC,
// based on dcraw.c, Copyright 1997–2018 Dave Coffin.
// For source and license details see THIRD_PARTY.md and licenses/LICENSE.CDDL.
#pragma once
#include <libraw/libraw.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <wasm_simd128.h>

// Restrict the two optimizations to the four conventional Bayer mosaics.
// Before pre_interpolate() LibRaw may call the second green component G2.
inline bool standardBayer(unsigned pattern) {
    if ((pattern&255)*0x01010101u!=pattern) return false;
    const unsigned p=(pattern&255)&~((pattern&0x55)<<1);
    return p==0x94 || p==0x16 || p==0x61 || p==0x49;
}

// Adaptive homogeneity-directed interpolation, with the same two directional
// candidates, CIE Lab comparison and 3x3 vote as LibRaw's quality 3 path.
// Read only samples at their original CFA positions, including across tile
// boundaries. The 3-sample halo has green, Lab and score rings respectively.
class BayerReader : public LibRaw {
    static constexpr int step=186, pitch=step+6+4, capacity=pitch*pitch;
    struct Plane {
        uint16_t rgb[capacity][3];
        int32_t L[capacity],a[capacity],b[capacity];
    };
    struct Work {
        Plane plane[2];
        int32_t vote[capacity];
    };
    struct Lab { v128_t L,a,b; };
    struct Gap { v128_t luminance,chroma; };

    static const auto &labTransfer() {
        static const auto lut=[] {
            std::array<float,65536> map;
            for (unsigned i=0;i<map.size();++i) {
                float r=i/65535.f;
                map[i]=r>.008856f?pow(r,1.f/3.f):7.787f*r+16.f/116.f;
            }
            return map;
        }();
        return lut;
    }
    static void project(Plane &p,int idx,const v128_t *cols,const float *lut) {
        auto *rgb=p.rgb[idx];
        auto xyz=wasm_f32x4_splat(.5f);
        for (int k=0;k<3;k++)
            xyz=wasm_f32x4_add(xyz,wasm_f32x4_mul(cols[k],wasm_f32x4_splat(rgb[k])));
        const auto ix=wasm_u32x4_min(wasm_u32x4_trunc_sat_f32x4(xyz),wasm_i32x4_splat(65535));
        const float x=lut[wasm_u32x4_extract_lane(ix,0)],y=lut[wasm_u32x4_extract_lane(ix,1)],
                    z=lut[wasm_u32x4_extract_lane(ix,2)];
        p.L[idx]=int(64.f*(116.f*y-16.f));
        p.a[idx]=int(32000.f*(x-y));
        p.b[idx]=int(12800.f*(y-z));
    }
    static Lab four(const Plane &p,int j) {
        return {wasm_v128_load(p.L+j),wasm_v128_load(p.a+j),wasm_v128_load(p.b+j)};
    }
    static Gap distance(Lab c, Lab n) {
        const auto da=wasm_i32x4_sub(c.a,n.a),db=wasm_i32x4_sub(c.b,n.b);
        return {wasm_i32x4_abs(wasm_i32x4_sub(c.L,n.L)),
                wasm_i32x4_add(wasm_i32x4_mul(da,da),wasm_i32x4_mul(db,db))};
    }
    static v128_t neighbors(const Gap *d,v128_t l,v128_t ab) {
        auto sum=wasm_i32x4_splat(0);
        for (int k=0;k<4;k++) {
            auto near=wasm_v128_and(wasm_u32x4_le(d[k].luminance,l),wasm_u32x4_le(d[k].chroma,ab));
            sum=wasm_i32x4_sub(sum,near);
        }
        return sum;
    }
    static void vote(Work &work,int j) {
        const auto &h=work.plane[0],&v=work.plane[1];
        const auto hc=four(h,j),vc=four(v,j);
        Gap a[4],b[4];
        constexpr int off[4]={-1,1,-pitch,pitch};
        for(int k=0;k<4;k++){
            a[k]=distance(hc,four(h,j+off[k]));
            b[k]=distance(vc,four(v,j+off[k]));
        }
        const auto l=wasm_u32x4_min(wasm_u32x4_max(a[0].luminance,a[1].luminance),
                                   wasm_u32x4_max(b[2].luminance,b[3].luminance));
        const auto ab=wasm_u32x4_min(wasm_u32x4_max(a[0].chroma,a[1].chroma),
                                    wasm_u32x4_max(b[2].chroma,b[3].chroma));
        wasm_v128_store(work.vote+j,wasm_i32x4_sub(neighbors(a,l,ab),neighbors(b,l,ab)));
    }
    static uint16_t clip(int x) {return std::clamp(x,0,65535);}
    static uint16_t green(int center,int l,int r,int l2,int r2) {
        int value=(2*(l+r+center)-l2-r2)>>2;
        return std::clamp(value,std::min(l,r),std::max(l,r));
    }
    void projection(v128_t *cols) {
        for(int i=0;i<3;i++) {
            float xyz[4]={};
            for(int a=0;a<3;a++)for(int k=0;k<3;k++)
                xyz[a]+=float(LibRaw_constants::xyz_rgb[a][k]*imgdata.color.rgb_cam[k][i]/
                              LibRaw_constants::d65_white[a]);
            cols[i]=wasm_v128_load(xyz);
        }
    }
    void interpolateTiles() {
        const auto &i=imgdata.idata;
        // At this stage both greens must have been merged by LibRaw.
        if (i.colors!=3 || !standardBayer(i.filters) ||
            ((i.filters&0x55u)&(i.filters>>1))) {
            vng_interpolate();
            return;
        }
        if (imgdata.sizes.width<24 || imgdata.sizes.height<24) {
            ahd_interpolate();
            return;
        }
        fastBayer=true;
        border_interpolate(5);
        const int w=imgdata.sizes.width,h=imgdata.sizes.height;
        auto *img=imgdata.image;
        adaptive(w,h,[&](int j,int color){return int(img[j][color]);},
                     [&](int j){return img[j];});
    }
    template<class Read,class Write>
    void adaptive(int w,int h,Read sample,Write output) {
        auto work=std::make_unique<Work>();
        auto &out=*work;
        const auto &lut=labTransfer();
        v128_t cols[3];projection(cols);
        for(int y0=2;y0<h-8;y0+=step)for(int x0=2;x0<w-8;x0+=step) {
            const int ny=std::min(step,h-y0-8),nx=std::min(step,w-x0-8);
            for(int y=0;y<ny+6;y++) {
                const int start=FC(y0+y,x0)&1,c=FC(y0+y,x0+start);
                for(int x=start;x<nx+6;x+=2) {
                    const int p=(y0+y)*w+x0+x;
                    const int j=y*pitch+x;
                    out.plane[0].rgb[j][1]=green(sample(p,c),sample(p-1,1),sample(p+1,1),sample(p-2,c),sample(p+2,c));
                    out.plane[1].rgb[j][1]=green(sample(p,c),sample(p-w,1),sample(p+w,1),sample(p-2*w,c),sample(p+2*w,c));
                }
            }
            for(int y=1;y<ny+5;y++){
                for(int x=1;x<nx+5;x++){
                    const int j=y*pitch+x,c=FC(y0+y,x0+x);
                    const int p=(y0+y)*w+x0+x;
                    for(auto &plane:out.plane){
                        auto *a=plane.rgb;
                        a[j][c]=sample(p,c);
                        if(c==1) {
                            const int u=FC(y+y0,x+x0+1),v=2-u;
                            a[j][u]=clip(sample(p,1)+((sample(p-1,u)+sample(p+1,u)-a[j-1][1]-a[j+1][1])>>1));
                            a[j][v]=clip(sample(p,1)+((sample(p-w,v)+sample(p+w,v)-a[j-pitch][1]-a[j+pitch][1])>>1));
                        }else{
                            const int k=2-c;
                            int diag=sample(p-w-1,k)+sample(p-w+1,k)+sample(p+w-1,k)+sample(p+w+1,k);
                            diag-=a[j-pitch-1][1]+a[j-pitch+1][1]+a[j+pitch-1][1]+a[j+pitch+1][1];
                            a[j][k]=clip(a[j][1]+((diag+1)>>2));
                        }
                        project(plane,j,cols,lut.data());
                    }
                }
            }
            for(int y=2;y<ny+4;y++)for(int x=2;x<nx+4;x+=4)vote(out,y*pitch+x);
            for(int y=3;y<ny+3;y++){
                const auto column=[&](int x) {
                    const int k=y*pitch+x;
                    return out.vote[k-pitch]+out.vote[k]+out.vote[k+pitch];
                };
                int left=column(2),center=column(3);
                for(int x=3;x<nx+3;x++){
                    const int right=column(x+1),score=left+center+right;
                    left=center;center=right;
                    const int j=y*pitch+x;
                    auto *dest=output((y0+y)*w+x0+x);
                    const auto *a=out.plane[0].rgb[j],*b=out.plane[1].rgb[j];
                    for(int k=0;k<3;k++)dest[k]=score>0?a[k]:score<0?b[k]:(a[k]+b[k])/2;
                }
            }
        }
    }
public:
    // Reuse the very same AHD implementation for a software fallback and
    // for a small on-device reference crop before trusting WebGPU.
    void packed(const uint16_t *src,unsigned pattern,
                uint16_t *dst,int w,int h){
        const auto previous=imgdata.idata.filters;
        imgdata.idata.filters=pattern*0x01010101u;
        for(int y=0;y<h;y++)for(int x=0;x<w;x++){
            if(x==5 && y>=5 && y<h-5)x=w-5;
            int sum[3]{},count[3]{};
            for(int v=std::max(0,y-1);v<=std::min(y+1,h-1);v++)
                for(int u=std::max(0,x-1);u<=std::min(x+1,w-1);u++){
                    int k=FC(v,u);
                    sum[k]+=src[v*w+u];count[k]++;
                }
            auto *p=dst+(y*w+x)*4;
            for(int k=0;k<3;k++) p[k]=k==FC(y,x)?src[y*w+x]:sum[k]/count[k];
        }
        adaptive(w,h,[&](int j,int){return int(src[j]);},[&](int j){return dst+j*4;});
        imgdata.idata.filters=previous;
    }
    // Keep the exact intermediate f32 rounding of LibRaw's RGB -> XYZ
    // projection on drivers that contract multiply-adds. The fourth column
    // carries the Lab transfer and luminance code, shared by both directions.
    void tables(float *values) {
        v128_t cols[3];projection(cols);
        const auto &lut=labTransfer();
        for(int k=0;k<3;k++)for(unsigned i=0;i<65536;i++){
            auto a=wasm_f32x4_mul(cols[k],wasm_f32x4_splat(i));
            if(k==0)a=wasm_f32x4_add(a,wasm_f32x4_splat(.5f));
            const float aux=k==0?lut[i]:k==1?float(int(64.f*(116.f*lut[i]-16.f))):0.f;
            wasm_v128_store(values+(k*65536+i)*4,wasm_f32x4_replace_lane(a,3,aux));
        }
    }
    bool fastBayer=false;
    void enableBayer(){
        callbacks.interpolate_bayer_cb=[](void *ctx){
            auto *reader=static_cast<BayerReader*>(static_cast<LibRaw*>(ctx));
            reader->interpolateTiles();
        };
    }
};
