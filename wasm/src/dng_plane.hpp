// SPDX-License-Identifier: CDDL-1.0
// Specialized single-plane scale and 2x2 preview for linear Bayer DNGs.
// Match the pinned LibRaw copy_bayer, scale_colors and pre_interpolate
// operations, including the two distinct green levels and truncation.
// libraw/src/preprocessing and postprocessing, Copyright 2019-2026 LibRaw LLC.
#pragma once
#include "dng_stream.hpp"

namespace sensor {
struct Scale {
    v128_t black, gain;
    Scale(int a,int b,float x,float y):
        black(wasm_i16x8_make(a,b,a,b,a,b,a,b)), gain(wasm_f32x4_make(x,y,x,y)) {}
    inline v128_t operator()(const uint16_t* pixels) const {
        auto v=wasm_u16x8_sub_sat(wasm_v128_load(pixels),black);
        auto convert=[&](v128_t four){
            auto product=wasm_f32x4_mul(wasm_f32x4_convert_u32x4(four),gain);
            return wasm_i32x4_trunc_sat_f32x4(product);
        };
        return wasm_u16x8_narrow_i32x4(convert(wasm_u32x4_extend_low_u16x8(v)),
                                       convert(wasm_u32x4_extend_high_u16x8(v)));
    }
};

// The camera file has already been unpacked and linearized by LibRaw.
// Never overwrite its data until every eligibility check has passed.
struct Mosaic {
    unsigned width=0,height=0,pattern=0;
    uint16_t *pixels=nullptr;
    float gain[4]{};
    unsigned black[4]{},pos[4]{};
    bool read(FrameReader &reader,unsigned expectedWidth,unsigned expectedHeight) {
        auto &d=reader.imgdata;
        auto &r=d.rawdata;
        if (!d.idata.dng_version || !r.raw_image || r.float_image || r.color3_image ||
            r.color4_image || r.ioparams.zero_is_bad || r.ioparams.fuji_width ||
            d.idata.raw_count!=1 || d.idata.is_foveon) return false;
        reader.raw2image_start();
        reader.adjust_bl();
        const auto &s=d.sizes;
        auto &c=d.color;
        const auto &i=d.idata;
        if (s.width!=expectedWidth || s.height!=expectedHeight ||
            i.colors!=3 || !standardBayer(i.filters) || s.pixel_aspect!=1 ||
            s.width<24 || s.height<24 || ((s.width|s.height)&1) ||
            s.raw_pitch!=2u*s.raw_width || s.left_margin+s.width>s.raw_width ||
            s.top_margin+s.height>s.raw_height || (c.cblack[4]&&c.cblack[5]) ||
            c.maximum>65535 || c.maximum<=c.black+1 || c.as_shot_wb_applied ||
            d.params.green_matching || d.params.med_passes || d.params.four_color_rgb ||
            d.params.threshold || d.params.user_mul[0]) return false;
        for(const auto &row:c.white) for(auto value:row) if(value)return false;
        int seen=0;
        float neutral[4];
        for(int n=0;n<4;n++){
            auto k=reader.FC(n/2,n%2);
            pos[k]=n;seen|=1<<k;
            black[n]=c.cblack[k];
            if(black[n]>65535)return false;
            neutral[n]=c.cam_mul[n];
            if(n==3 && neutral[3]==0)neutral[3]=neutral[1];
            if (!std::isfinite(neutral[n]) || neutral[n]<=.00001f) return false;
        }
        if (seen!=15) return false;
        const auto peak=*std::max_element(neutral,neutral+4);
        for(int n=0;n<4;n++) c.pre_mul[n]=neutral[n]/peak;
        for(int n=0;n<4;n++)
            gain[n]=c.pre_mul[reader.FC(n/2,n%2)]*65535.f/(c.maximum-c.black);
        width=s.width;height=s.height;
        pattern=(i.filters & ~((i.filters&0x55555555u)<<1))&255u;
        // For the packed full plane both source and destination advance
        // monotonically. A store only touches data already loaded.
        pixels=r.raw_image;
        const auto *first=pixels+s.top_margin*size_t(s.raw_width)+s.left_margin;
        const Scale scale[2]={{int(black[0]),int(black[1]),gain[0],gain[1]},
                              {int(black[2]),int(black[3]),gain[2],gain[3]}};
        for (unsigned y=0;y<height;y++) {
            const auto *src=first+y*s.raw_width;
            auto *dst=pixels+y*width;
            unsigned x=0;
            for(;x+8<=width;x+=8)wasm_v128_store(dst+x,scale[y&1](src+x));
            for(;x<width;x++){
                const unsigned k=(y&1)*2+(x&1);
                const unsigned v=src[x];
                dst[x]=uint16_t(std::min(65535.f,(v>black[k]?v-black[k]:0u)*gain[k]));
            }
        }
        return true;
    }
    void bin(uint16_t *out,unsigned left,unsigned top,unsigned w,unsigned h)const {
        unsigned loc[4];
        for(int c=0;c<4;c++)loc[c]=(pos[c]/2)*width+pos[c]%2;
        for(unsigned y=0;y<h;y++){
            auto *line=pixels+(top+y*2)*width+left;
            for(unsigned x=0;x<w;x++) {
                const auto *p=line+x*2;
                out[0]=p[loc[0]];
                out[1]=(p[loc[1]]+p[loc[3]])>>1;
                out[2]=p[loc[2]];
                out[3]=p[loc[3]];
                out+=4;
            }
        }
    }
};
}
